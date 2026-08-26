import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { db, pool } from '../db/client';
import { env } from '../config/env';
import { jobRegistry } from './definitions/index';
import type { JobDefinition } from './types';

interface ClaimedJob {
  id: number;
  type: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
}

/**
 * In-process job runner. Claims queued rows with SELECT ... FOR UPDATE SKIP LOCKED,
 * so it stays correct even with several API processes running.
 *
 * This file is the ONLY thing that knows how jobs are scheduled. Definitions in
 * ./definitions know nothing about it, so replacing this with BullMQ later does
 * not touch job logic.
 */
export class JobRunner {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private inFlight = 0;

  constructor(
    private readonly log: Logger,
    private readonly intervalMs = env.JOB_POLL_INTERVAL_MS,
    private readonly batchSize = env.JOB_BATCH_SIZE,
  ) {}

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.log.info({ intervalMs: this.intervalMs }, 'job runner started');
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.inFlight > 0) await new Promise((r) => setTimeout(r, 25));
    this.log.info('job runner stopped');
  }

  /** Exposed so tests can drive one cycle deterministically instead of waiting. */
  async tick(): Promise<number> {
    if (this.running || this.stopped) return 0;
    this.running = true;
    this.inFlight += 1;
    try {
      let processed = 0;
      for (let i = 0; i < this.batchSize; i += 1) {
        const job = await this.claimOne();
        if (!job) break;
        await this.execute(job);
        processed += 1;
      }
      return processed;
    } catch (err) {
      this.log.error({ err }, 'job runner tick failed');
      return 0;
    } finally {
      this.inFlight -= 1;
      this.running = false;
    }
  }

  /**
   * One connection, one transaction: lock a queued row and flip it to running.
   * SKIP LOCKED means a second runner picks a different row instead of blocking.
   */
  private async claimOne(): Promise<ClaimedJob | null> {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query<any[]>(
        `SELECT id, type, payload, attempts, max_attempts
           FROM jobs
          WHERE status = 'queued' AND run_after <= CURRENT_TIMESTAMP(3)
          ORDER BY priority DESC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
      );
      const row = rows[0];
      if (!row) {
        await conn.commit();
        return null;
      }
      await conn.execute(
        `UPDATE jobs
            SET status = 'running',
                attempts = attempts + 1,
                started_at = CURRENT_TIMESTAMP(3)
          WHERE id = ?`,
        [row.id],
      );
      await conn.commit();
      return { ...row, attempts: row.attempts + 1 } as ClaimedJob;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  private async execute(job: ClaimedJob): Promise<void> {
    const definition: JobDefinition<any> | undefined = jobRegistry.get(job.type);
    const log = this.log.child({ jobId: job.id, jobType: job.type, attempt: job.attempts });

    if (!definition) {
      await this.markFailed(job, `No job definition registered for type "${job.type}"`, true);
      return;
    }

    try {
      const payload = definition.parse(job.payload ?? {});
      await definition.handle(payload, { db, log, jobId: job.id, attempt: job.attempts });
      await db.execute(
        sql`UPDATE jobs SET status = 'done', last_error = NULL, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ${job.id}`,
      );
      log.info('job completed');
    } catch (err) {
      const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      log.error({ err }, 'job failed');
      await this.markFailed(job, message, job.attempts >= job.max_attempts);
    }
  }

  /** Exhausted attempts stay failed; otherwise re-queue with exponential backoff. */
  private async markFailed(job: ClaimedJob, error: string, terminal: boolean): Promise<void> {
    if (terminal) {
      await db.execute(
        sql`UPDATE jobs SET status = 'failed', last_error = ${error}, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ${job.id}`,
      );
      return;
    }
    const backoffSeconds = Math.min(300, 2 ** job.attempts * 5);
    await db.execute(
      sql`UPDATE jobs
             SET status = 'queued',
                 last_error = ${error},
                 run_after = DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL ${backoffSeconds} SECOND)
           WHERE id = ${job.id}`,
    );
  }
}

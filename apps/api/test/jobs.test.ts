import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { db } from '../src/db/client';
import { jobs } from '../src/db/schema/index';
import { enqueue } from '../src/jobs/queue';
import { jobRegistry } from '../src/jobs/definitions/index';
import { JobRunner } from '../src/jobs/runner';
import { closeApp } from './helpers';

const silentLog = pino({ level: 'silent' });

function runner() {
  return new JobRunner(silentLog, 60_000, 10);
}

describe('job runner', () => {
  afterAll(closeApp);

  it('claims and completes a queued job', async () => {
    const id = await enqueue('purge_idempotency_keys');
    expect(id).not.toBeNull();

    const processed = await runner().tick();

    expect(processed).toBe(1);
    const [row] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(row!.status).toBe('done');
    expect(row!.attempts).toBe(1);
    expect(row!.finishedAt).toBeTruthy();
  });

  it('leaves a job scheduled for the future alone', async () => {
    const id = await enqueue('purge_idempotency_keys', {}, {
      runAfter: new Date(Date.now() + 60_000),
    });

    const processed = await runner().tick();

    expect(processed).toBe(0);
    const [row] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(row!.status).toBe('queued');
  });

  it('treats dedupeKey as a uniqueness constraint', async () => {
    const first = await enqueue('purge_idempotency_keys', {}, { dedupeKey: 'nightly-purge' });
    const second = await enqueue('purge_idempotency_keys', {}, { dedupeKey: 'nightly-purge' });

    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });

  it('rejects an unknown job type at enqueue time', async () => {
    await expect(enqueue('does_not_exist')).rejects.toThrow(/Unknown job type/);
  });

  it('retries a failing job with backoff, then marks it failed', async () => {
    jobRegistry.set('always_fails', {
      type: 'always_fails',
      parse: (p) => p,
      handle: async () => {
        throw new Error('boom');
      },
    });

    try {
      const id = await enqueue('always_fails', {}, { maxAttempts: 2 });

      await runner().tick();
      let [row] = await db.select().from(jobs).where(eq(jobs.id, id!));
      expect(row!.status).toBe('queued');
      expect(row!.attempts).toBe(1);
      expect(row!.lastError).toContain('boom');

      // Skip the backoff window rather than sleeping through it.
      await db.update(jobs).set({ runAfter: sqlNow() }).where(eq(jobs.id, id!));

      await runner().tick();
      [row] = await db.select().from(jobs).where(eq(jobs.id, id!));
      expect(row!.status).toBe('failed');
      expect(row!.attempts).toBe(2);
    } finally {
      jobRegistry.delete('always_fails');
    }
  });

  it('two runners racing the same queue never process a job twice', async () => {
    const ids = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        enqueue('purge_idempotency_keys', {}, { dedupeKey: `race-${i}` }),
      ),
    );

    // SKIP LOCKED is the whole point: genuinely parallel claims, no double work.
    const [a, b] = await Promise.all([runner().tick(), runner().tick()]);

    expect(a + b).toBe(6);
    const rows = await db.select().from(jobs);
    expect(rows.filter((r) => r.status === 'done')).toHaveLength(6);
    expect(rows.every((r) => r.attempts === 1)).toBe(true);
    expect(ids.every((id) => id !== null)).toBe(true);
  });
});

function sqlNow(): string {
  return new Date(Date.now() - 1000).toISOString().slice(0, 23).replace('T', ' ');
}

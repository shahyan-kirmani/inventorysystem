import type { Logger } from 'pino';
import type { Database } from '../db/client';

export interface JobContext {
  db: Database;
  log: Logger;
  jobId: number;
  attempt: number;
}

/**
 * A job definition knows nothing about how it is scheduled or claimed. That is
 * the runner's business — which is why swapping the in-process runner for BullMQ
 * later touches only src/jobs/runner.ts.
 */
export interface JobDefinition<TPayload = unknown> {
  type: string;
  maxAttempts?: number;
  parse: (payload: unknown) => TPayload;
  handle: (payload: TPayload, ctx: JobContext) => Promise<void>;
}

export function defineJob<TPayload>(def: JobDefinition<TPayload>): JobDefinition<TPayload> {
  return def;
}

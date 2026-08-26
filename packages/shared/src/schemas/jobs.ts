import { z } from 'zod';
import { paginationQuery } from './common';

export const jobStatus = z.enum(['queued', 'running', 'done', 'failed']);
export type JobStatus = z.infer<typeof jobStatus>;

export const job = z.object({
  id: z.number().int(),
  type: z.string(),
  payload: z.unknown(),
  status: jobStatus,
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  lastError: z.string().nullable(),
  runAfter: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type Job = z.infer<typeof job>;

export const jobQuery = paginationQuery.extend({
  status: jobStatus.optional(),
  type: z.string().optional(),
});
export type JobQuery = z.infer<typeof jobQuery>;

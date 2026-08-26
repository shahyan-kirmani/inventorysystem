import type { z } from 'zod';
import { ValidationError } from './errors';

/**
 * Routers parse with these — a Zod failure becomes a 400 with field details.
 *
 * A single failure surfaces its own message at the top level, so a cross-field
 * `.refine()` ("the scope column matching `scope` must be supplied") is readable
 * without digging into `details`. Multiple failures keep the generic heading and
 * list themselves underneath.
 */
export function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));

    const single = issues.length === 1 ? issues[0]! : null;
    const message = single
      ? single.path
        ? `${single.path}: ${single.message}`
        : single.message
      : 'Request body failed validation';

    throw new ValidationError(message, issues);
  }
  return result.data;
}

export const parseQuery = parseBody;
export const parseParams = parseBody;

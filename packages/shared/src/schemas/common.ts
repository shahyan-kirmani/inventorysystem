import { z } from 'zod';

/** Money crosses the wire as a fixed-scale decimal string, never a JS number. */
export const moneyString = z
  .string()
  .trim()
  .regex(/^-?\d{1,14}(\.\d{1,4})?$/, 'must be a decimal with at most 4 fraction digits');

export const quantity = z.number().int();
export const positiveQuantity = z.number().int().positive();
export const nonNegativeQuantity = z.number().int().nonnegative();

export const id = z.number().int().positive();
export const uuid = z.string().uuid();

export const isoDateTime = z.string().datetime({ offset: true });

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  sort: z.string().optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type PaginationQuery = z.infer<typeof paginationQuery>;

export function paginated<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    data: z.array(item),
    meta: z.object({
      page: z.number().int(),
      pageSize: z.number().int(),
      total: z.number().int(),
      totalPages: z.number().int(),
    }),
  });
}

export interface Paginated<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export const idParam = z.object({ id: z.coerce.number().int().positive() });
export type IdParam = z.infer<typeof idParam>;

/* ---------------------------------------------------------------- exports */

/** Added to every list query whose rows can also be downloaded as CSV. */
export const exportFormat = z.enum(['json', 'csv']).default('json');
export type ExportFormat = z.infer<typeof exportFormat>;

/**
 * A CSV export ignores pagination and returns up to this many rows. Beyond it
 * the caller should narrow the filters rather than receive a truncated file.
 */
export const CSV_EXPORT_MAX_ROWS = 10_000;

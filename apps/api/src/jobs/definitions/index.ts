import type { JobDefinition } from '../types';
import { lowStockCheck } from './low-stock-check';
import { purgeIdempotencyKeys } from './purge-idempotency-keys';
import { reconcileLedger } from './reconcile-ledger';

/** Every job definition in the system. The runner resolves types through here. */
export const JOB_DEFINITIONS: JobDefinition<any>[] = [
  purgeIdempotencyKeys,
  lowStockCheck,
  reconcileLedger,
];

export const jobRegistry = new Map<string, JobDefinition<any>>(
  JOB_DEFINITIONS.map((d) => [d.type, d]),
);

export { purgeIdempotencyKeys, lowStockCheck, reconcileLedger };

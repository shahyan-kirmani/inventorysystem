import { z } from 'zod';
import { defineJob } from '../types';
import { purgeExpired } from '../../lib/idempotency';

export const purgeIdempotencyKeys = defineJob({
  type: 'purge_idempotency_keys',
  parse: (payload) => z.object({}).passthrough().default({}).parse(payload ?? {}),
  handle: async (_payload, ctx) => {
    const removed = await purgeExpired();
    ctx.log.info({ removed }, 'purged expired idempotency keys');
  },
});

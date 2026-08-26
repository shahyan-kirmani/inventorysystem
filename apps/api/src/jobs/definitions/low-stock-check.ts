import { z } from 'zod';
import { defineJob } from '../types';
import { runLowStockCheck } from '../../modules/reporting/service';

/**
 * The low-stock sweep. Registered with the in-process runner from phase 0, so it
 * runs on the same poll loop as every other job and needs no scheduler.
 *
 * Alerts are deduplicated on (variant, warehouse) while unread, so a variant
 * that stays short does not generate a fresh notification every cycle.
 */
export const lowStockCheck = defineJob({
  type: 'low_stock_check',
  parse: (payload) => z.object({}).passthrough().default({}).parse(payload ?? {}),
  handle: async (_payload, ctx) => {
    const result = await runLowStockCheck();
    ctx.log.info(result, 'low stock check complete');
  },
});

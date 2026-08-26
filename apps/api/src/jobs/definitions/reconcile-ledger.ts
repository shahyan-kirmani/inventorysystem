import { z } from 'zod';
import { defineJob } from '../types';
import { findLedgerDrift } from '../../modules/inventory/repo';
import { notify } from '../../modules/reporting/service';

/**
 * The nightly reconciliation.
 *
 * Re-sums stock_ledger per (variant, warehouse) and compares it to stock_items.
 * They must agree: the ledger is append-only and every quantity change goes
 * through applyMovements, so any disagreement means something wrote to
 * stock_items outside the sanctioned path — or the data was corrupted.
 *
 * Drift is never repaired automatically. A silent correction would destroy the
 * evidence of how it happened; the job raises a critical alert instead.
 */
export const reconcileLedger = defineJob({
  type: 'reconcile_ledger',
  maxAttempts: 1,
  parse: (payload) => z.object({}).passthrough().default({}).parse(payload ?? {}),
  handle: async (_payload, ctx) => {
    const drift = await findLedgerDrift();

    if (drift.length === 0) {
      ctx.log.info('ledger reconciliation clean');
      // Any previous alert is stale once the books agree again.
      return;
    }

    ctx.log.error({ drift }, 'LEDGER DRIFT DETECTED');

    for (const row of drift) {
      await notify({
        type: 'ledger_drift',
        severity: 'critical',
        title: `Stock drift on variant ${row.variantId} in warehouse ${row.warehouseId}`,
        body:
          `stock_items says on_hand ${row.onHand}, reserved ${row.reserved}, ` +
          `in_transit ${row.inTransit}. The ledger sums to ${row.ledgerQty}, ` +
          `${row.ledgerReserved}, ${row.ledgerInTransit}. ` +
          'Something changed stock outside applyMovements — investigate before trusting these numbers.',
        entityType: 'stock_item',
        entityId: `${row.variantId}:${row.warehouseId}`,
        dedupeKey: `ledger_drift:${row.variantId}:${row.warehouseId}`,
      });
    }
  },
});

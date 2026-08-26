import { ALLOCATION_LABELS, type LandedCostBreakdown } from '@inventory/shared';

/**
 * The breakdown itself: supplier price, one row per component, then the per-unit
 * total. Shared by the read-only landed-cost panel and by the live preview in the
 * build-up editor, so what you see while editing is rendered by the same code
 * that shows the saved result.
 *
 * The numbers are never recomputed here — every figure comes from the API's
 * `calculateLandedCost`, which is the only place landed-cost arithmetic happens.
 */
export function LandedCostTable({ breakdown }: { breakdown: LandedCostBreakdown }) {
  return (
    <table className="w-full border-collapse text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr className="border-b border-border">
          <th className="py-1.5 text-left font-medium">Component</th>
          <th className="py-1.5 text-left font-medium">Allocation</th>
          <th className="py-1.5 text-right font-medium">Value</th>
          <th className="py-1.5 text-right font-medium">Per unit</th>
        </tr>
      </thead>
      <tbody>
        <tr className="border-b border-border">
          <td className="py-1.5 font-medium">Supplier price</td>
          <td className="py-1.5 text-xs text-muted-foreground">base</td>
          <td className="py-1.5 text-right tabular-nums">{breakdown.supplierUnitPrice}</td>
          <td className="py-1.5 text-right tabular-nums">{breakdown.supplierUnitPrice}</td>
        </tr>

        {breakdown.components.map((component) => (
          <tr key={component.componentTypeId} className="border-b border-border">
            <td className="py-1.5">{component.name}</td>
            <td className="py-1.5 text-xs text-muted-foreground">
              {ALLOCATION_LABELS[component.allocation]}
            </td>
            <td className="py-1.5 text-right tabular-nums text-muted-foreground">
              {component.allocation === 'percent_of_supplier'
                ? `${component.value}%`
                : component.value}
            </td>
            <td className="py-1.5 text-right tabular-nums">{component.perUnit}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="font-semibold">
          <td className="py-2" colSpan={3}>
            Landed cost per unit
          </td>
          <td className="py-2 text-right tabular-nums">{breakdown.landedUnitCost}</td>
        </tr>
        <tr className="text-xs text-muted-foreground">
          <td className="pb-2" colSpan={3}>
            Total for {breakdown.quantity} units
          </td>
          <td className="pb-2 text-right tabular-nums">{breakdown.landedTotalCost}</td>
        </tr>
      </tfoot>
    </table>
  );
}

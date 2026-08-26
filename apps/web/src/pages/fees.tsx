import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  FEE_BASIS_LABELS,
  FEE_METHOD_LABELS,
  FEE_SCOPE_LABELS,
  PERMISSIONS,
  type FeeRule,
  type Paginated,
  type WhatIfResult,
} from '@inventory/shared';
import { api } from '@/lib/api-client';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui/primitives';
import { usePlatforms } from '@/features/listings/api';
import { useFeeRules, useFeeTypes } from '@/features/fees/api';
import { FeeRuleForm, FeeTypeForm } from '@/features/fees/fee-forms';
import { useAuth } from '@/features/auth/auth-context';

/**
 * Fee rules and the what-if calculator.
 *
 * The what-if is the point of this screen: it prices a hypothetical sale on
 * every platform AFTER fees and landed cost, which is the only comparison that
 * tells you where a unit is actually worth selling.
 */
export function FeesPage() {
  return (
    <div className="space-y-8 p-8">
      <header>
        <h1 className="text-2xl font-semibold">Fees</h1>
        <p className="text-sm text-muted-foreground">
          Effective-dated rules per platform. Editing a rule never changes an order whose fees
          were already computed.
        </p>
      </header>

      <WhatIf />
      <FeeRules />
    </div>
  );
}

function WhatIf() {
  const [sku, setSku] = useState('');
  const [variantId, setVariantId] = useState<number | null>(null);
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('1');
  const [result, setResult] = useState<WhatIfResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setError(null);
    try {
      let id = variantId;

      // Resolve the SKU through the same barcode endpoint the palette uses.
      if (id === null && sku.trim()) {
        const match = await api.get<{ variant: { id: number } }>('/api/search/barcode', {
          query: { code: sku.trim() },
        });
        id = match.variant.id;
        setVariantId(id);
      }

      if (id === null) {
        setError('Enter a SKU or barcode first');
        return;
      }

      setResult(
        await api.post<WhatIfResult>('/api/what-if', {
          variantId: id,
          price: price || undefined,
          qty: Number(qty) || 1,
        }),
      );
    } catch {
      setError('No variant matches that code');
      setResult(null);
    }
  }

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-medium">What-if pricing</h2>
        <p className="text-sm text-muted-foreground">
          What a sale would actually net on each platform, after that platform's fees and the
          variant's landed cost.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">SKU or barcode</span>
          <Input
            value={sku}
            onChange={(event) => {
              setSku(event.target.value);
              setVariantId(null);
            }}
            placeholder="SOCKS-NAVY-L"
            className="w-56"
          />
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">Price (blank = listed price)</span>
          <Input
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            placeholder="19.9900"
            className="w-32"
          />
        </label>

        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">Quantity</span>
          <Input
            type="number"
            min={1}
            value={qty}
            onChange={(event) => setQty(event.target.value)}
            className="w-24"
          />
        </label>

        <Button variant="primary" onClick={() => void run()}>
          Calculate
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {result && (
        <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Platform</th>
                <th className="px-4 py-2.5 text-right font-medium">Price</th>
                <th className="px-4 py-2.5 text-right font-medium">Gross</th>
                <th className="px-4 py-2.5 text-right font-medium">Fees</th>
                <th className="px-4 py-2.5 text-right font-medium">Settlement</th>
                <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                <th className="px-4 py-2.5 text-right font-medium">Contribution</th>
                <th className="px-4 py-2.5 text-right font-medium">%</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => (
                <tr key={row.platformId} className="border-b border-border last:border-0">
                  <td className="px-4 py-2.5">
                    {row.platformName}
                    {row.fees.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {row.fees.map((fee) => `${fee.feeName} ${fee.amount}`).join(' · ')}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{row.price}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{row.gross}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-destructive">
                    -{row.totalFees}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {row.estimatedSettlement}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {row.totalCost ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                    {row.contribution ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {row.contributionPercent === null ? '—' : `${row.contributionPercent}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FeeRules() {
  const { data: platforms } = usePlatforms();
  const [platformId, setPlatformId] = useState<number | undefined>();
  const [typeFormOpen, setTypeFormOpen] = useState(false);
  /** null = closed, 'new' = create, a rule = amend it. */
  const [ruleForm, setRuleForm] = useState<FeeRule | 'new' | null>(null);

  const { can } = useAuth();
  const { data: types } = useFeeTypes();
  const { data: rules, isLoading } = useFeeRules(platformId);

  const mayWrite = can(PERMISSIONS.FEE_WRITE);

  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium">Fee rules</h2>
          <p className="text-sm text-muted-foreground">
            The most specific scope wins per fee type: listing beats variant beats product beats
            category beats platform.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Select
            value={platformId ?? ''}
            onChange={(event) =>
              setPlatformId(event.target.value ? Number(event.target.value) : undefined)
            }
          >
            <option value="">All platforms</option>
            {platforms?.map((platform) => (
              <option key={platform.id} value={platform.id}>
                {platform.name}
              </option>
            ))}
          </Select>

          {mayWrite && (
            <>
              <Button onClick={() => setTypeFormOpen(true)}>New fee type</Button>
              <Button
                variant="primary"
                disabled={(types?.length ?? 0) === 0}
                onClick={() => setRuleForm('new')}
              >
                New rule
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
        <table className="w-full min-w-3xl border-collapse text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">Fee</th>
              <th className="px-4 py-2.5 font-medium">Platform</th>
              <th className="px-4 py-2.5 font-medium">Scope</th>
              <th className="px-4 py-2.5 font-medium">Charged on</th>
              <th className="px-4 py-2.5 font-medium">Method</th>
              <th className="px-4 py-2.5 text-right font-medium">Value</th>
              <th className="px-4 py-2.5 text-right font-medium">Priority</th>
              <th className="px-4 py-2.5 font-medium">Effective</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {rules?.data.map((rule) => (
              <tr key={rule.id} className="border-b border-border last:border-0">
                <td className="px-4 py-2.5">
                  {rule.feeName}
                  {!rule.isDeduction && (
                    <Badge tone="muted">
                      <span className="ml-1">not deducted</span>
                    </Badge>
                  )}
                </td>
                <td className="px-4 py-2.5">{rule.platformCode}</td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {FEE_SCOPE_LABELS[rule.scope]}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {FEE_BASIS_LABELS[rule.basis]}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  {FEE_METHOD_LABELS[rule.method]}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {rule.method === 'percentage'
                    ? `${rule.value}%`
                    : rule.method === 'tiered'
                      ? `${rule.tiers.length} bands`
                      : rule.value}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{rule.priority}</td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {rule.effectiveFrom}
                  {rule.effectiveTo ? ` to ${rule.effectiveTo}` : ' onwards'}
                </td>
                <td className="px-4 py-2.5 text-right">
                  {mayWrite && (
                    <Button variant="ghost" onClick={() => setRuleForm(rule)}>
                      Amend
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isLoading && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {!isLoading && rules?.data.length === 0 && (
          <EmptyState
            title="No fee rules"
            hint={
              types && types.length === 0
                ? 'Create a fee type first, then a rule for each platform.'
                : 'Add a rule so orders can be costed.'
            }
          />
        )}
      </div>

      <FeeTypeForm open={typeFormOpen} onClose={() => setTypeFormOpen(false)} />
      <FeeRuleForm
        open={ruleForm !== null}
        rule={ruleForm === 'new' ? null : ruleForm}
        onClose={() => setRuleForm(null)}
      />
    </section>
  );
}

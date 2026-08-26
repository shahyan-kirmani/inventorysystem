import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  FEE_BASES,
  FEE_BASIS_LABELS,
  FEE_METHODS,
  FEE_METHOD_LABELS,
  FEE_SCOPES,
  FEE_SCOPE_LABELS,
  type FeeBasis,
  type FeeMethod,
  type FeeRule,
  type FeeScope,
} from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Button, Drawer, Input, Select } from '@/components/ui/primitives';
import { flattenCategories, useCategories } from '@/features/catalog/api';
import { usePlatforms } from '@/features/listings/api';
import { useCreateFeeRule, useCreateFeeType, useFeeTypes, useUpdateFeeRule } from './api';

/* ------------------------------------------------------------- fee types */

/**
 * A fee type is the *kind* of deduction — commission, affiliate, promotion —
 * not its rate. Rates live on rules, so that a rate change is a new rule with a
 * new effective date rather than an edit that would rewrite history.
 */
export function FeeTypeForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateFeeType();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isDeduction, setIsDeduction] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCode('');
    setName('');
    setDescription('');
    setIsDeduction(true);
    setError(null);
  }, [open]);

  async function submit() {
    setError(null);
    try {
      await create.mutateAsync({
        code: code.trim().toUpperCase(),
        name: name.trim(),
        description: description.trim() || null,
        isDeduction,
        sortOrder: 0,
      });
      toast.success(`${code.toUpperCase()} added`);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add that fee type');
    }
  }

  const valid = /^[A-Z0-9_]{2,40}$/.test(code.trim().toUpperCase()) && name.trim().length > 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="New fee type"
      subtitle="The kind of charge. Its rate belongs to a rule."
    >
      <div className="space-y-4">
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Code</span>
          <Input
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            placeholder="COMMISSION"
          />
          <span className="block text-xs text-muted-foreground">
            Uppercase letters, digits and underscores.
          </span>
        </label>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Name</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Platform commission"
          />
        </label>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Description</span>
          <Input value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={isDeduction}
            onChange={(event) => setIsDeduction(event.target.checked)}
          />
          <span>
            This is money taken off the payout
            <span className="block text-xs text-muted-foreground">
              Almost always yes. Uncheck it only for something the platform adds back.
            </span>
          </span>
        </label>

        {error && <FormError message={error} />}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || create.isPending} onClick={() => void submit()}>
            Add fee type
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

/* ------------------------------------------------------------- fee rules */

const TODAY = new Date().toISOString().slice(0, 10);

/**
 * Create or amend a fee rule.
 *
 * Editing is restricted to the fields that do not change what the rule *is*:
 * value, caps, priority, dates and notes. Scope, basis and method are fixed at
 * creation, because changing them would silently reinterpret a rule that other
 * orders were priced against.
 */
export function FeeRuleForm({
  open,
  rule,
  onClose,
}: {
  open: boolean;
  /** Null to create; a rule to amend it. */
  rule: FeeRule | null;
  onClose: () => void;
}) {
  const isEdit = rule !== null;
  const { data: platforms } = usePlatforms();
  const { data: types } = useFeeTypes();
  const { data: categories } = useCategories();

  const create = useCreateFeeRule();
  const update = useUpdateFeeRule();

  const [feeTypeId, setFeeTypeId] = useState<number | ''>('');
  const [platformId, setPlatformId] = useState<number | ''>('');
  const [scope, setScope] = useState<FeeScope>('platform');
  const [categoryId, setCategoryId] = useState<number | ''>('');
  const [basis, setBasis] = useState<FeeBasis>('order_gross');
  const [method, setMethod] = useState<FeeMethod>('percentage');
  const [value, setValue] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(TODAY);
  const [effectiveTo, setEffectiveTo] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (rule) {
      setFeeTypeId(rule.feeTypeId);
      setPlatformId(rule.platformId);
      setScope(rule.scope);
      setCategoryId(rule.categoryId ?? '');
      setBasis(rule.basis);
      setMethod(rule.method);
      setValue(rule.value);
      setMinAmount(rule.minAmount ?? '');
      setMaxAmount(rule.maxAmount ?? '');
      setEffectiveFrom(rule.effectiveFrom.slice(0, 10));
      setEffectiveTo(rule.effectiveTo?.slice(0, 10) ?? '');
      setNotes(rule.notes ?? '');
      return;
    }

    setFeeTypeId('');
    setPlatformId('');
    setScope('platform');
    setCategoryId('');
    setBasis('order_gross');
    setMethod('percentage');
    setValue('');
    setMinAmount('');
    setMaxAmount('');
    setEffectiveFrom(TODAY);
    setEffectiveTo('');
    setNotes('');
  }, [open, rule]);

  const categoryOptions = flattenCategories(categories ?? []);

  /** The scopes this form can target. The rest need a picker on their screen. */
  const supportedScopes = FEE_SCOPES.filter((s) => s === 'platform' || s === 'category');

  async function submit() {
    setError(null);
    const money = (v: string) => (v.trim() === '' ? null : Number(v).toFixed(4));

    try {
      if (isEdit && rule) {
        await update.mutateAsync({
          id: rule.id,
          body: {
            value: Number(value).toFixed(4),
            minAmount: money(minAmount),
            maxAmount: money(maxAmount),
            effectiveFrom,
            effectiveTo: effectiveTo || null,
            notes: notes.trim() || null,
          },
        });
        toast.success('Rule amended');
      } else {
        await create.mutateAsync({
          feeTypeId: Number(feeTypeId),
          platformId: Number(platformId),
          scope,
          categoryId: scope === 'category' ? Number(categoryId) : null,
          basis,
          method,
          value: Number(value).toFixed(4),
          minAmount: money(minAmount),
          maxAmount: money(maxAmount),
          priority: 0,
          effectiveFrom,
          effectiveTo: effectiveTo || null,
          notes: notes.trim() || null,
          tiers: [],
        });
        toast.success('Rule added');
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that rule');
    }
  }

  const valid =
    feeTypeId !== '' &&
    platformId !== '' &&
    value.trim() !== '' &&
    effectiveFrom !== '' &&
    (scope !== 'category' || categoryId !== '');

  const busy = create.isPending || update.isPending;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={isEdit ? 'Amend fee rule' : 'New fee rule'}
      subtitle={
        isEdit
          ? 'Orders already priced against this rule keep their stored numbers.'
          : 'The most specific scope wins per fee type.'
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Fee type</span>
            <Select
              value={feeTypeId}
              disabled={isEdit}
              onChange={(event) => setFeeTypeId(event.target.value ? Number(event.target.value) : '')}
              className="w-full"
            >
              <option value="">Choose…</option>
              {types?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.code})
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Platform</span>
            <Select
              value={platformId}
              disabled={isEdit}
              onChange={(event) =>
                setPlatformId(event.target.value ? Number(event.target.value) : '')
              }
              className="w-full"
            >
              <option value="">Choose…</option>
              {platforms?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Applies to</span>
            <Select
              value={scope}
              disabled={isEdit}
              onChange={(event) => setScope(event.target.value as FeeScope)}
              className="w-full"
            >
              {supportedScopes.map((s) => (
                <option key={s} value={s}>
                  {FEE_SCOPE_LABELS[s]}
                </option>
              ))}
            </Select>
          </label>

          {scope === 'category' && (
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">Category</span>
              <Select
                value={categoryId}
                disabled={isEdit}
                onChange={(event) =>
                  setCategoryId(event.target.value ? Number(event.target.value) : '')
                }
                className="w-full"
              >
                <option value="">Choose…</option>
                {categoryOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </label>
          )}

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Charged on</span>
            <Select
              value={basis}
              disabled={isEdit}
              onChange={(event) => setBasis(event.target.value as FeeBasis)}
              className="w-full"
            >
              {FEE_BASES.map((b) => (
                <option key={b} value={b}>
                  {FEE_BASIS_LABELS[b]}
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">How</span>
            <Select
              value={method}
              disabled={isEdit}
              onChange={(event) => setMethod(event.target.value as FeeMethod)}
              className="w-full"
            >
              {FEE_METHODS.filter((m) => m !== 'tiered').map((m) => (
                <option key={m} value={m}>
                  {FEE_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">
              {method === 'percentage' ? 'Percent' : 'Amount'}
            </span>
            <Input
              type="number"
              step="0.01"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={method === 'percentage' ? '9' : '0.30'}
              className="text-right tabular-nums"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Minimum charge</span>
            <Input
              type="number"
              step="0.01"
              value={minAmount}
              onChange={(event) => setMinAmount(event.target.value)}
              placeholder="none"
              className="text-right tabular-nums"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Maximum charge</span>
            <Input
              type="number"
              step="0.01"
              value={maxAmount}
              onChange={(event) => setMaxAmount(event.target.value)}
              placeholder="none"
              className="text-right tabular-nums"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">In force from</span>
            <Input
              type="date"
              value={effectiveFrom}
              onChange={(event) => setEffectiveFrom(event.target.value)}
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Until (optional)</span>
            <Input
              type="date"
              value={effectiveTo}
              onChange={(event) => setEffectiveTo(event.target.value)}
            />
          </label>
        </div>

        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">Notes</span>
          <Input value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>

        <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          When a rate changes, end this rule and add a new one starting on the change date.
          Orders already priced keep the numbers stored against them either way.
        </p>

        {error && <FormError message={error} />}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            {isEdit ? 'Save changes' : 'Add rule'}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

export function FormError({ message }: { message: string }) {
  return (
    <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  );
}

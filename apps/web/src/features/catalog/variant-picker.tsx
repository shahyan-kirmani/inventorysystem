import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { VariantSearchRow } from '@inventory/shared';
import { Input } from '@/components/ui/primitives';
import { useDebounced } from '@/lib/use-debounced';
import { useVariantSearch } from './api';

/**
 * Type-ahead SKU picker.
 *
 * Searches SKU, barcode, product name and variant name. When a warehouse is
 * supplied each result shows what is *available* there rather than what is on
 * hand, because available is the number that decides whether an order can be
 * confirmed. When a platform is supplied the listing price comes back too, so
 * the caller can pre-fill a line without a second request.
 *
 * A variant with no stock is still selectable — you can key in a draft order
 * for something you have not received yet.
 */
export function VariantPicker({
  warehouseId,
  platformId,
  onSelect,
  placeholder = 'Search SKU, barcode or product…',
  autoFocus = false,
}: {
  warehouseId?: number;
  platformId?: number;
  onSelect: (variant: VariantSearchRow) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const container = useRef<HTMLDivElement>(null);

  const debounced = useDebounced(term, 250);
  const { data, isFetching } = useVariantSearch({ search: debounced, warehouseId, platformId });

  const results = data?.data ?? [];

  // Clicking away closes the list without selecting anything.
  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => setHighlighted(0), [debounced]);

  function choose(variant: VariantSearchRow) {
    onSelect(variant);
    setTerm('');
    setOpen(false);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || results.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlighted((i) => (i + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlighted((i) => (i - 1 + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const picked = results[highlighted];
      if (picked) choose(picked);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div ref={container} className="relative">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={term}
          autoFocus={autoFocus}
          onChange={(event) => {
            setTerm(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className="pl-8"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
        />
      </div>

      {open && debounced.trim().length >= 2 && (
        <ul
          role="listbox"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-border bg-background shadow-lg"
        >
          {results.length === 0 && (
            <li className="px-3 py-2.5 text-sm text-muted-foreground">
              {isFetching ? 'Searching…' : 'Nothing matches'}
            </li>
          )}

          {results.map((variant, index) => (
            <li key={variant.id} role="option" aria-selected={index === highlighted}>
              <button
                type="button"
                onMouseEnter={() => setHighlighted(index)}
                onClick={() => choose(variant)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm ${
                  index === highlighted ? 'bg-muted' : ''
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-xs">{variant.sku}</span>
                  <span className="block truncate text-muted-foreground">
                    {variant.productName}
                    {variant.name ? ` · ${variant.name}` : ''}
                  </span>
                </span>

                {variant.available !== null && (
                  <span
                    className={`shrink-0 tabular-nums text-xs ${
                      variant.available <= 0 ? 'text-destructive' : 'text-muted-foreground'
                    }`}
                  >
                    {variant.available} avail.
                  </span>
                )}

                {variant.listingPrice !== null && (
                  <span className="shrink-0 tabular-nums text-xs">{variant.listingPrice}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

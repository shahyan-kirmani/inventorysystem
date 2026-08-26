import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ScanBarcode } from 'lucide-react';
import { useBarcodeSearch } from '@/features/catalog/api';
import { Badge, Input } from '@/components/ui/primitives';
import { ApiError } from '@/lib/api-client';

/**
 * Cmd+K palette, wired to the barcode endpoint. A physical scanner types the
 * code and presses Enter, so the input is autofocused and Enter opens the match.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const { data, error, isFetching } = useBarcodeSearch(code);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((wasOpen) => !wasOpen);
      }
      if (event.key === 'Escape') setOpen(false);
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (open) {
      setCode('');
      // Focus after paint so the scanner's keystrokes land in the input.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  if (!open) return null;

  function openMatch() {
    if (!data) return;
    setOpen(false);
    navigate(`/products?product=${data.product.id}`);
  }

  const notFound = error instanceof ApiError && error.status === 404;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh]">
      <div
        className="absolute inset-0 bg-black/40"
        onClick={() => setOpen(false)}
        role="presentation"
        aria-hidden
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Scan or search by code"
        className="relative w-full max-w-lg overflow-hidden rounded-[var(--radius)] border border-border bg-background shadow-xl"
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <ScanBarcode className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Input
            ref={inputRef}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') openMatch();
            }}
            placeholder="Scan or type a SKU, barcode or GTIN…"
            className="border-0 px-0 focus:border-0"
          />
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {code.trim().length < 2 && (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              Point a scanner here, or type at least two characters.
            </p>
          )}

          {code.trim().length >= 2 && isFetching && (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">Searching…</p>
          )}

          {notFound && !isFetching && (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              Nothing matches <span className="font-mono">{code}</span>.
            </p>
          )}

          {data && !isFetching && (
            <button
              onClick={openMatch}
              className="flex w-full items-start gap-3 rounded-md px-3 py-3 text-left hover:bg-muted"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-medium">{data.variant.sku}</span>
                  <Badge tone="muted">matched on {data.matchedOn}</Badge>
                  {data.variant.isArchived && <Badge tone="warning">Archived</Badge>}
                </div>
                <p className="truncate text-sm">{data.product.name}</p>
                {data.variant.attributes && (
                  <p className="truncate text-xs text-muted-foreground">
                    {Object.entries(data.variant.attributes)
                      .map(([key, value]) => `${key}: ${value}`)
                      .join(' · ')}
                  </p>
                )}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">Enter</span>
            </button>
          )}
        </div>

        <footer className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          <kbd className="font-mono">Esc</kbd> to close ·{' '}
          <kbd className="font-mono">Ctrl</kbd>/<kbd className="font-mono">Cmd</kbd>+
          <kbd className="font-mono">K</kbd> to reopen
        </footer>
      </div>
    </div>
  );
}

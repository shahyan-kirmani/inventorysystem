import { useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, FileUp } from 'lucide-react';
import { toast } from 'sonner';
import type { ImportRowIssue } from '@inventory/shared';
import { ApiError, downloadCsv } from '@/lib/api-client';
import { Button, EmptyState } from '@/components/ui/primitives';

/**
 * The import flow, shared by the product and stock importers.
 *
 * Both endpoints are all-or-nothing and both take the same `dryRun` flag, so the
 * panel always dry-runs first and only offers to commit once a preview came back
 * clean. Nothing is uploaded twice by accident: the Import button is disabled
 * until a preview exists, and it re-sends the same file the preview validated.
 */

export interface ImportOutcome {
  committed: boolean;
  dryRun: boolean;
  rowsParsed: number;
  skipped: ImportRowIssue[];
  errors: ImportRowIssue[];
}

interface Props<TResult extends ImportOutcome> {
  /** Runs the import. The panel supplies the file text and the dry-run flag. */
  run: (csv: string, dryRun: boolean) => Promise<TResult>;
  /** Where the blank template lives, e.g. /api/catalog/products/import/template. */
  templatePath: string;
  templateFilename: string;
  /** The columns the file may contain, shown as guidance. */
  columns: readonly string[];
  /** Extra controls — the stock importer's mode and warehouse pickers. */
  options?: ReactNode;
  /** Renders the counts specific to this importer. */
  summary: (result: TResult) => ReactNode;
  /** Blocks the buttons while a required option is unset. */
  disabled?: boolean;
  onImported?: () => void;
}

export function CsvImportPanel<TResult extends ImportOutcome>({
  run,
  templatePath,
  templateFilename,
  columns,
  options,
  summary,
  disabled = false,
  onImported,
}: Props<TResult>) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<TResult | null>(null);
  const [busy, setBusy] = useState(false);

  const clean = preview !== null && preview.errors.length === 0;

  function chooseFile(file: File | undefined): void {
    if (!file) return;
    setPreview(null);
    setFileName(file.name);

    const reader = new FileReader();
    reader.onload = () => setCsv(String(reader.result ?? ''));
    reader.onerror = () => toast.error('Could not read that file');
    reader.readAsText(file);
  }

  async function execute(dryRun: boolean): Promise<void> {
    if (!csv) return;
    setBusy(true);
    try {
      const result = await run(csv, dryRun);
      setPreview(result);

      if (result.errors.length > 0) {
        toast.error(`${result.errors.length} row(s) need fixing — nothing was imported`);
      } else if (dryRun) {
        toast.success('Looks good. Review the preview, then import.');
      } else {
        toast.success(`Imported ${result.rowsParsed} row(s)`);
        onImported?.();
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  function reset(): void {
    setCsv(null);
    setFileName(null);
    setPreview(null);
    if (fileInput.current) fileInput.current.value = '';
  }

  return (
    <div className="space-y-4">
      <div className="rounded-[var(--radius)] border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">1. Choose a CSV</p>
            <p className="text-xs text-muted-foreground">
              {fileName ?? 'No file chosen yet.'}
            </p>
          </div>

          <div className="flex gap-2">
            <Button
              onClick={() =>
                void downloadCsv(templatePath, {}, templateFilename).catch(() =>
                  toast.error('Could not fetch the template'),
                )
              }
            >
              Download template
            </Button>
            <Button variant="primary" onClick={() => fileInput.current?.click()}>
              <FileUp className="size-4" aria-hidden />
              Choose file
            </Button>
          </div>
        </div>

        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(event) => chooseFile(event.target.files?.[0])}
        />

        <p className="mt-3 text-xs text-muted-foreground">
          Columns: {columns.join(', ')}. Header spelling is flexible — “Unit Cost”,
          “unit_cost” and “unit cost” are all read the same way.
        </p>
      </div>

      {options && (
        <div className="rounded-[var(--radius)] border border-border p-4">
          <p className="mb-3 text-sm font-medium">2. Set the options</p>
          {options}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!csv || busy || disabled} onClick={() => void execute(true)}>
          Preview
        </Button>
        <Button
          variant="primary"
          disabled={!clean || busy || disabled}
          onClick={() => void execute(false)}
        >
          Import
        </Button>
        {(csv || preview) && (
          <Button variant="ghost" onClick={reset}>
            Clear
          </Button>
        )}
        {busy && <span className="text-sm text-muted-foreground">Working…</span>}
      </div>

      {preview && (
        <div className="space-y-3 rounded-[var(--radius)] border border-border p-4">
          <div className="flex items-center gap-2">
            {preview.committed ? (
              <Check className="size-4 text-primary" aria-hidden />
            ) : (
              <AlertTriangle
                className={preview.errors.length > 0 ? 'size-4 text-destructive' : 'size-4'}
                aria-hidden
              />
            )}
            <p className="text-sm font-medium">
              {preview.committed
                ? 'Imported'
                : preview.errors.length > 0
                  ? 'Not imported — fix these rows first'
                  : 'Preview only — nothing written yet'}
            </p>
          </div>

          <div className="text-sm">{summary(preview)}</div>

          {preview.errors.length > 0 && <IssueTable title="Errors" issues={preview.errors} bad />}
          {preview.skipped.length > 0 && (
            <IssueTable title="Skipped" issues={preview.skipped} />
          )}
        </div>
      )}

      {!preview && !csv && (
        <EmptyState
          title="Nothing loaded"
          hint="Download the template, fill it in, then choose the file."
        />
      )}
    </div>
  );
}

function IssueTable({
  title,
  issues,
  bad = false,
}: {
  title: string;
  issues: ImportRowIssue[];
  bad?: boolean;
}) {
  return (
    <div>
      <p className={`mb-1 text-xs font-medium ${bad ? 'text-destructive' : 'text-muted-foreground'}`}>
        {title} ({issues.length})
      </p>
      <div className="max-h-64 overflow-y-auto rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-1.5 font-medium">Line</th>
              <th className="px-3 py-1.5 font-medium">Column</th>
              <th className="px-3 py-1.5 font-medium">Problem</th>
            </tr>
          </thead>
          <tbody>
            {issues.map((issue, index) => (
              <tr key={`${issue.rowNumber}-${index}`} className="border-b border-border last:border-0">
                <td className="px-3 py-1.5 tabular-nums">{issue.rowNumber}</td>
                <td className="px-3 py-1.5 font-mono">{issue.column ?? '—'}</td>
                <td className="px-3 py-1.5">{issue.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

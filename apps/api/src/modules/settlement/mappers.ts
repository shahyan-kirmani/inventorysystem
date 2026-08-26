import { parseCsv } from '../../lib/csv';
import { Decimal, toMoneyString } from '../../lib/money';

/** Re-exported so this module stays the one import a new mapper needs. */
export { parseCsv };

/**
 * Statement mappers.
 *
 * Every marketplace exports a different CSV. A mapper's whole job is to turn one
 * platform's rows into the neutral `MappedLine` shape below; nothing downstream
 * knows or cares which platform a line came from.
 *
 * Adding a marketplace means adding one mapper and registering it — no changes
 * to the import service, the matcher or the reconciler.
 */

export interface MappedLine {
  externalOrderId: string | null;
  lineType: string | null;
  description: string | null;
  grossAmount: string;
  feeAmount: string;
  /** What the platform actually paid for this row. Negative for a refund. */
  netAmount: string;
  currency: string;
  postedAt: string | null;
  rowNumber: number;
  rawRow: string;
}

export interface StatementMapper {
  code: string;
  name: string;
  /** Headers that must be present for this mapper to accept a file. */
  requiredHeaders: readonly string[];
  mapRow: (row: Record<string, string>, rowNumber: number, raw: string) => MappedLine | null;
}

/* ---------------------------------------------------------------- helpers */

/**
 * Marketplace exports write money as "1,234.56", "(12.34)" for negatives,
 * "£12.34" or "12.34 GBP". An unparseable value becomes 0 rather than NaN,
 * because NaN would silently poison every downstream total.
 */
export function parseAmount(value: string | undefined): string {
  if (!value) return '0.0000';

  let text = value.trim();
  if (text === '' || text === '-') return '0.0000';

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }

  text = text.replace(/[^0-9.,\-]/g, '').replace(/,/g, '');

  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }

  if (text === '' || Number.isNaN(Number(text))) return '0.0000';

  const amount = new Decimal(text);
  return toMoneyString(negative ? amount.negated() : amount);
}

/** Accepts ISO, DD/MM/YYYY and MM/DD/YYYY-with-a-hint, returning YYYY-MM-DD. */
export function parseDate(value: string | undefined, dayFirst = true): string | null {
  if (!value) return null;
  const text = value.trim();
  if (text === '') return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const slashed = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(text);
  if (slashed) {
    const first = Number(slashed[1]);
    const second = Number(slashed[2]);
    const [day, month] = dayFirst ? [first, second] : [second, first];
    return `${slashed[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function pick(row: Record<string, string>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

/* ---------------------------------------------------------------- mappers */

/** TikTok Shop: gross, platform fee and settlement amount per order. */
export const tiktokMapper: StatementMapper = {
  code: 'TIKTOK',
  name: 'TikTok Shop settlement',
  requiredHeaders: ['Order ID'],
  mapRow: (row, rowNumber, raw) => {
    const externalOrderId = pick(row, 'Order ID', 'Order Id', 'order_id') ?? null;

    const gross = parseAmount(pick(row, 'Total revenue', 'Gross sales', 'Revenue'));
    const fee = parseAmount(pick(row, 'Total fees', 'Platform fee', 'Fees'));
    const net = parseAmount(pick(row, 'Total settlement amount', 'Settlement amount', 'Net'));

    return {
      externalOrderId,
      lineType: pick(row, 'Type', 'Order type', 'Statement type') ?? 'sale',
      description: pick(row, 'Remark', 'Description') ?? null,
      grossAmount: gross,
      // Fees usually arrive negative; the neutral shape wants a magnitude.
      feeAmount: toMoneyString(new Decimal(fee).abs()),
      netAmount: net,
      currency: pick(row, 'Currency') ?? 'GBP',
      postedAt: parseDate(pick(row, 'Order settled time', 'Settled time', 'Date')),
      rowNumber,
      rawRow: raw.slice(0, 2000),
    };
  },
};

/** eBay: one row per transaction, with the payout in "Net amount". */
export const ebayMapper: StatementMapper = {
  code: 'EBAY',
  name: 'eBay payout report',
  requiredHeaders: ['Order number'],
  mapRow: (row, rowNumber, raw) => {
    const externalOrderId = pick(row, 'Order number', 'Order Number', 'Item order ID') ?? null;

    const gross = parseAmount(pick(row, 'Item subtotal', 'Gross amount', 'Item price'));
    const fee = parseAmount(pick(row, 'Final Value Fee', 'Fees', 'Total fee'));
    const net = parseAmount(pick(row, 'Net amount', 'Payout', 'Net'));

    return {
      externalOrderId,
      lineType: pick(row, 'Type', 'Transaction type') ?? 'sale',
      description: pick(row, 'Description', 'Item title') ?? null,
      grossAmount: gross,
      feeAmount: toMoneyString(new Decimal(fee).abs()),
      netAmount: net,
      currency: pick(row, 'Currency') ?? 'GBP',
      postedAt: parseDate(pick(row, 'Transaction creation date', 'Date', 'Payout date')),
      rowNumber,
      rawRow: raw.slice(0, 2000),
    };
  },
};

/**
 * A neutral format for the website and for any platform whose export has been
 * pre-tidied by hand.
 */
export const genericMapper: StatementMapper = {
  code: 'GENERIC',
  name: 'Generic settlement CSV',
  requiredHeaders: ['external_order_id', 'net_amount'],
  mapRow: (row, rowNumber, raw) => ({
    externalOrderId: pick(row, 'external_order_id') ?? null,
    lineType: pick(row, 'line_type') ?? 'sale',
    description: pick(row, 'description') ?? null,
    grossAmount: parseAmount(pick(row, 'gross_amount')),
    feeAmount: toMoneyString(new Decimal(parseAmount(pick(row, 'fee_amount'))).abs()),
    netAmount: parseAmount(pick(row, 'net_amount')),
    currency: pick(row, 'currency') ?? 'GBP',
    postedAt: parseDate(pick(row, 'posted_at')),
    rowNumber,
    rawRow: raw.slice(0, 2000),
  }),
};

export const MAPPERS: readonly StatementMapper[] = [tiktokMapper, ebayMapper, genericMapper];

export const mapperRegistry = new Map<string, StatementMapper>(
  MAPPERS.map((mapper) => [mapper.code, mapper]),
);

export function getMapper(code: string): StatementMapper | null {
  return mapperRegistry.get(code.toUpperCase()) ?? null;
}

/** The first mapper whose required headers are all present. */
export function detectMapper(headers: readonly string[]): StatementMapper | null {
  const present = new Set(headers.map((h) => h.trim()));
  return (
    MAPPERS.find((mapper) => mapper.requiredHeaders.every((header) => present.has(header))) ?? null
  );
}

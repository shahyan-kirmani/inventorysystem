import type { FastifyReply } from 'fastify';

/**
 * CSV in and out.
 *
 * Both directions live here because a settlement importer that mis-parses one
 * quoted field silently mis-states a payout, and an export that fails to quote
 * a product name containing a comma silently corrupts the customer's
 * spreadsheet. One implementation, tested once.
 *
 * Deliberately dependency-free.
 */

/* ---------------------------------------------------------------- parsing */

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
  /** The raw text of each data row, aligned with `rows` by index. */
  rawRows: string[];
}

/**
 * A small RFC-4180 parser: quoted fields, embedded commas, doubled quotes and
 * both line-ending styles.
 */
export function parseCsv(text: string): ParsedCsv {
  const stripped = text.replace(/^﻿/, '');
  const records: string[][] = [];
  const rawRows: string[] = [];

  let field = '';
  let record: string[] = [];
  let rawStart = 0;
  let inQuotes = false;

  for (let i = 0; i < stripped.length; i += 1) {
    const char = stripped[i]!;

    if (inQuotes) {
      if (char === '"') {
        if (stripped[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      // Swallow the \n of a \r\n pair.
      if (char === '\r' && stripped[i + 1] === '\n') i += 1;
      record.push(field);
      records.push(record);
      rawRows.push(stripped.slice(rawStart, i));
      rawStart = i + 1;
      record = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
    rawRows.push(stripped.slice(rawStart));
  }

  const headerRecord = records.shift();
  rawRows.shift();

  if (!headerRecord) return { headers: [], rows: [], rawRows: [] };

  const headers = headerRecord.map((h) => h.trim());

  const kept: string[] = [];
  const rows: Record<string, string>[] = [];

  records.forEach((values, index) => {
    const row = Object.fromEntries(
      headers.map((header, column) => [header, (values[column] ?? '').trim()]),
    );
    // Drop wholly blank lines, which trailing newlines produce.
    if (Object.values(row).some((value) => value !== '')) {
      rows.push(row);
      kept.push(rawRows[index] ?? '');
    }
  });

  return { headers, rows, rawRows: kept };
}

/**
 * Header lookup that tolerates the shapes a spreadsheet round-trip produces:
 * "Unit Cost", "unit_cost" and "unit cost" are the same column.
 */
export function normaliseHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Re-keys a parsed row by normalised header so callers can read `row.unit_cost`
 * regardless of how the file spelled it.
 */
export function normaliseRow(row: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [normaliseHeader(key), value]),
  );
}

/* ------------------------------------------------------------- generating */

/** Quote only when a value would otherwise break the format. */
export function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => string | number | null | undefined;
}

/**
 * Serialise rows to CSV text.
 *
 * A trailing newline is included so the file ends cleanly, and CRLF is used
 * because Excel on Windows is the destination for most of these exports.
 */
export function toCsvText<T>(rows: readonly T[], columns: readonly CsvColumn<T>[]): string {
  const lines = [columns.map((column) => csvEscape(column.header)).join(',')];

  for (const row of rows) {
    lines.push(columns.map((column) => csvEscape(column.value(row))).join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Content-Disposition value for a download. The filename is sanitised because
 * it is built from user-supplied filters.
 */
export function attachmentFilename(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120);
  return `attachment; filename="${safe}"`;
}

/**
 * Sends rows as a CSV download.
 *
 * Kept here so every export in the system agrees on content type, encoding and
 * the Content-Disposition, rather than each router inventing its own.
 */
export function sendCsv<T>(
  reply: FastifyReply,
  filename: string,
  rows: readonly T[],
  columns: readonly CsvColumn<T>[],
): FastifyReply {
  return reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', attachmentFilename(filename))
    .send(toCsvText(rows, columns));
}

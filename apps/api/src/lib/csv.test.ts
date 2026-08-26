import { describe, expect, it } from 'vitest';
import { csvEscape, normaliseRow, parseCsv, toCsvText, attachmentFilename } from './csv';

describe('parseCsv', () => {
  it('keeps a quoted field containing a comma in one piece', () => {
    const { rows } = parseCsv('sku,name\nA-1,"Socks, merino"');
    expect(rows[0]).toEqual({ sku: 'A-1', name: 'Socks, merino' });
  });

  it('unescapes doubled quotes', () => {
    const { rows } = parseCsv('name\n"He said ""hi"""');
    expect(rows[0]!.name).toBe('He said "hi"');
  });

  it('keeps a newline inside a quoted field', () => {
    const { rows } = parseCsv('note\n"line one\nline two"');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.note).toBe('line one\nline two');
  });

  it('handles CRLF line endings', () => {
    const { rows } = parseCsv('a,b\r\n1,2\r\n3,4\r\n');
    expect(rows).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('strips a UTF-8 BOM from the first header', () => {
    const { headers } = parseCsv('﻿Order ID,Amount\n1,2');
    expect(headers[0]).toBe('Order ID');
  });

  it('drops blank lines and keeps rawRows aligned with rows', () => {
    const { rows, rawRows } = parseCsv('a\n1\n\n2\n');
    expect(rows).toEqual([{ a: '1' }, { a: '2' }]);
    expect(rawRows).toEqual(['1', '2']);
  });

  it('pads a short row rather than losing the column', () => {
    const { rows } = parseCsv('a,b,c\n1,2');
    expect(rows[0]).toEqual({ a: '1', b: '2', c: '' });
  });

  it('returns nothing for an empty file', () => {
    expect(parseCsv('')).toEqual({ headers: [], rows: [], rawRows: [] });
  });
});

describe('normaliseRow', () => {
  it('folds spacing, case and hyphens into one key', () => {
    expect(normaliseRow({ 'Unit Cost': '1', 'SKU-Code': 'A' })).toEqual({
      unit_cost: '1',
      sku_code: 'A',
    });
  });
});

describe('csvEscape', () => {
  it('leaves a plain value alone', () => {
    expect(csvEscape('SOCKS-RED')).toBe('SOCKS-RED');
  });

  it('quotes commas, quotes and newlines', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape('one\ntwo')).toBe('"one\ntwo"');
  });

  it('renders null and undefined as empty', () => {
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
  });
});

describe('toCsvText', () => {
  const columns = [
    { header: 'sku', value: (r: { sku: string; qty: number }) => r.sku },
    { header: 'qty', value: (r: { sku: string; qty: number }) => r.qty },
  ];

  it('writes a header even with no rows', () => {
    expect(toCsvText([], columns)).toBe('sku,qty\r\n');
  });

  it('round-trips through parseCsv without losing a comma', () => {
    const text = toCsvText([{ sku: 'Socks, red', qty: 3 }], columns);
    const { rows } = parseCsv(text);
    expect(rows[0]).toEqual({ sku: 'Socks, red', qty: '3' });
  });
});

describe('attachmentFilename', () => {
  it('strips anything that could break the header', () => {
    expect(attachmentFilename('sales "2026"/report.csv')).toBe(
      'attachment; filename="sales--2026--report.csv"',
    );
  });
});

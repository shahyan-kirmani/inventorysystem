import { describe, expect, it } from 'vitest';
import {
  attributeCode,
  cartesianAttributes,
  deriveSkuPrefix,
  generateSku,
  hashAttributes,
  isValidGtin,
  normaliseAttributes,
} from './sku';

describe('sku generation', () => {
  it('builds a SKU from the prefix plus one code per attribute', () => {
    expect(generateSku('TSHIRT', { Colour: 'Red', Size: 'L' })).toBe('TSHIRT-RED-L');
  });

  it('is insensitive to the order attributes were supplied in', () => {
    const a = generateSku('TSHIRT', { Size: 'L', Colour: 'Red' });
    const b = generateSku('TSHIRT', { Colour: 'Red', Size: 'L' });
    expect(a).toBe(b);
  });

  it('produces the bare prefix for a product with no variations', () => {
    expect(generateSku('SOCKS', {})).toBe('SOCKS');
  });

  it('strips punctuation, accents and spaces from attribute codes', () => {
    expect(attributeCode('Racing Green')).toBe('RACING');
    expect(attributeCode('Café')).toBe('CAFE');
    expect(attributeCode('12" / XL')).toBe('12XL');
    expect(attributeCode('!!!')).toBe('X');
  });

  it('derives a prefix from a product name', () => {
    expect(deriveSkuPrefix('Merino Wool Socks')).toBe('MERWOOSOC');
    expect(deriveSkuPrefix('   ')).toBe('PROD');
  });
});

describe('attribute hashing', () => {
  it('hashes equal maps to the same value regardless of key order', () => {
    expect(hashAttributes({ a: '1', b: '2' })).toBe(hashAttributes({ b: '2', a: '1' }));
  });

  it('hashes different maps differently', () => {
    expect(hashAttributes({ Colour: 'Red' })).not.toBe(hashAttributes({ Colour: 'Blue' }));
  });

  it('gives every attribute-less variant the same hash, so a product can hold only one', () => {
    expect(hashAttributes({})).toBe(hashAttributes({}));
  });

  it('normalises by trimming and sorting keys', () => {
    expect(normaliseAttributes({ ' Size ': ' L ', Colour: 'Red' })).toEqual({
      Colour: 'Red',
      Size: 'L',
    });
  });
});

describe('cartesian generator', () => {
  it('produces the product of two axes in axis order', () => {
    const result = cartesianAttributes([
      { name: 'Colour', values: ['Red', 'Blue'] },
      { name: 'Size', values: ['S', 'M'] },
    ]);

    expect(result).toHaveLength(4);
    expect(result).toEqual([
      { Colour: 'Red', Size: 'S' },
      { Colour: 'Red', Size: 'M' },
      { Colour: 'Blue', Size: 'S' },
      { Colour: 'Blue', Size: 'M' },
    ]);
  });

  it('handles a single axis', () => {
    expect(cartesianAttributes([{ name: 'Size', values: ['S', 'M', 'L'] }])).toHaveLength(3);
  });

  it('multiplies three axes', () => {
    const result = cartesianAttributes([
      { name: 'A', values: ['1', '2'] },
      { name: 'B', values: ['x', 'y', 'z'] },
      { name: 'C', values: ['p', 'q'] },
    ]);
    expect(result).toHaveLength(12);
    expect(new Set(result.map((r) => JSON.stringify(r))).size).toBe(12);
  });
});

describe('gtin validation', () => {
  it('accepts valid check digits', () => {
    expect(isValidGtin('5000112637922')).toBe(true); // GTIN-13
    expect(isValidGtin('036000291452')).toBe(true); // GTIN-12
    expect(isValidGtin('96385074')).toBe(true); // GTIN-8
  });

  it('rejects a wrong check digit', () => {
    expect(isValidGtin('5000112637923')).toBe(false);
    expect(isValidGtin('96385075')).toBe(false);
  });

  it('rejects anything that is not 8, 12, 13 or 14 digits', () => {
    expect(isValidGtin('123')).toBe(false);
    expect(isValidGtin('abcdefgh')).toBe(false);
    expect(isValidGtin('1234567890')).toBe(false);
  });
});

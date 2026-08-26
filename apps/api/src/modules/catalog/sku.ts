import { createHash } from 'node:crypto';
import type { VariantAttributes } from '@inventory/shared';

/**
 * SKU generation: a product's prefix plus one code per variant attribute value.
 * `{ Colour: 'Racing Green', Size: 'XL' }` under prefix `TSHIRT` becomes
 * `TSHIRT-RACGRE-XL`. A caller-supplied SKU always wins — this is only the
 * default when none is given.
 */

const CODE_LENGTH = 6;

/** Uppercase, strip anything not alphanumeric, cap the length. */
export function attributeCode(value: string, maxLength = CODE_LENGTH): string {
  const cleaned = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');

  if (cleaned.length === 0) return 'X';
  return cleaned.slice(0, maxLength);
}

/**
 * Attributes are ordered by key so the same map always produces the same SKU
 * and the same hash regardless of the order the client sent them in.
 */
export function sortedAttributeEntries(
  attributes: VariantAttributes,
): [string, string][] {
  return Object.entries(attributes)
    .map(([key, value]): [string, string] => [key.trim(), value.trim()])
    .sort(([a], [b]) => a.localeCompare(b, 'en'));
}

export function generateSku(skuPrefix: string, attributes: VariantAttributes): string {
  const codes = sortedAttributeEntries(attributes).map(([, value]) => attributeCode(value));
  return [skuPrefix, ...codes].join('-');
}

/**
 * MySQL cannot unique-index a JSON column, so this hash backs the
 * (product_id, attributes_hash) unique index that stops one product carrying
 * the same attribute combination twice. A variant with no attributes hashes the
 * empty map, which is why a product can hold exactly one attribute-less variant.
 */
export function hashAttributes(attributes: VariantAttributes): string {
  const canonical = JSON.stringify(sortedAttributeEntries(attributes));
  return createHash('sha256').update(canonical).digest('hex');
}

/** Normalised copy: keys and values trimmed, key order stable. */
export function normaliseAttributes(attributes: VariantAttributes): VariantAttributes {
  return Object.fromEntries(sortedAttributeEntries(attributes));
}

/**
 * Derives a SKU prefix from a product name when the caller does not supply one:
 * "Merino Wool Socks" becomes "MERWOOSOC".
 */
export function deriveSkuPrefix(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);

  if (words.length === 0) return 'PROD';

  const prefix = words
    .slice(0, 3)
    .map((word) => word.slice(0, 3))
    .join('');

  return prefix.slice(0, 24) || 'PROD';
}

/**
 * The cartesian product of the supplied axes, in axis order.
 * Two axes of two values produce four maps.
 */
export function cartesianAttributes(
  axes: readonly { name: string; values: readonly string[] }[],
): VariantAttributes[] {
  return axes.reduce<VariantAttributes[]>(
    (combinations, axis) =>
      combinations.flatMap((combination) =>
        axis.values.map((value) => ({ ...combination, [axis.name]: value })),
      ),
    [{}],
  );
}

/**
 * GTIN-8/12/13/14 check digit: weight digits 3-1-3-1 from the right of the
 * payload, and the check digit is what rounds the sum up to a multiple of ten.
 */
export function isValidGtin(value: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(value)) return false;

  const digits = [...value].map(Number);
  const check = digits.pop()!;

  const sum = digits
    .reverse()
    .reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);

  return (10 - (sum % 10)) % 10 === check;
}

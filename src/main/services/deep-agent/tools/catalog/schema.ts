import { createHash } from 'node:crypto';
import { normalizeToolSchema } from '../../context/context-capacity';
import type { CatalogJson, CatalogSchema, ToolSchemaContract } from './types';

export const NORMALIZED_TOOL_SCHEMA_VERSION = 1 as const;

export function compareCatalogStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function freezeCatalogValue<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeCatalogValue(child);
    Object.freeze(value);
  }
  return value;
}

/** Copy JSON without invoking toJSON, silently dropping values, or retaining caller references. */
export function copyCatalogJson(value: unknown, ancestors = new Set<object>()): CatalogJson {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || value === null || ancestors.has(value)) {
    throw new Error('tool_catalog_value_not_json');
  }
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new Error('tool_catalog_value_not_json');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      // Array.from visits holes too; sparse arrays must not silently hash as nulls.
      return Array.from(value, child => copyCatalogJson(child, ancestors));
    }
    return Object.fromEntries(Object.keys(value).sort(compareCatalogStrings).map(key => {
      const property = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in property)) throw new Error('tool_catalog_value_not_json');
      return [key, copyCatalogJson(property.value, ancestors)];
    }));
  } finally {
    ancestors.delete(value);
  }
}

export function hashCatalogValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(copyCatalogJson(value))).digest('hex');
}

const schemaMaps = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
const schemaValues = new Set(['additionalProperties', 'additionalItems', 'unevaluatedProperties', 'unevaluatedItems',
  'contains', 'contentSchema', 'else', 'if', 'not', 'propertyNames', 'then']);
const schemaLists = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);

/**
 * v1: normalizeToolSchema first, then sort object keys and schema required/enum/type sets.
 * Preserve tuple/combinator order and literal data in const/default/examples/enum members.
 * This is a versioned structural fingerprint, not proof of arbitrary schema equivalence.
 */
export function normalizeCatalogToolSchema(schema: unknown): ToolSchemaContract {
  const copied = copyCatalogJson(normalizeToolSchema(schema));
  if (typeof copied !== 'boolean' && !isCatalogRecord(copied)) throw new Error('tool_catalog_schema_invalid');
  const normalized = canonicalSchema(copied);
  const hash = hashCatalogValue(normalized);
  return freezeCatalogValue({ normalizedSchemaVersion: NORMALIZED_TOOL_SCHEMA_VERSION,
    schema: normalized, hash, version: `tool-schema-v${NORMALIZED_TOOL_SCHEMA_VERSION}:${hash}` });
}

function canonicalSchema(schema: CatalogSchema): CatalogSchema {
  if (typeof schema === 'boolean') return schema;
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => {
    if (['required', 'enum', 'type'].includes(key) && Array.isArray(value)) return [key, sortedValues(value)];
    if (schemaMaps.has(key) && isCatalogRecord(value)) {
      return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, schemaChild(child)]))];
    }
    if (schemaLists.has(key) && Array.isArray(value)) return [key, value.map(schemaChild)];
    if (key === 'items') return [key, Array.isArray(value) ? value.map(schemaChild) : schemaChild(value)];
    if ((key === 'dependentRequired' || key === 'dependencies') && isCatalogRecord(value)) {
      return [key, Object.fromEntries(Object.entries(value).map(([name, child]) =>
        [name, Array.isArray(child) ? sortedValues(child) : schemaChild(child)]))];
    }
    return [key, schemaValues.has(key) ? schemaChild(value) : value];
  }));
}

function schemaChild(value: CatalogJson): CatalogJson {
  return typeof value === 'boolean' || isCatalogRecord(value) ? canonicalSchema(value) : value;
}

function sortedValues(values: readonly CatalogJson[]): CatalogJson[] {
  return [...values].sort((left, right) => compareCatalogStrings(JSON.stringify(left), JSON.stringify(right)));
}

function isCatalogRecord(value: CatalogJson): value is { readonly [key: string]: CatalogJson } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

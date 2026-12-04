import assert from 'node:assert/strict';

/** Expand local definitions for independent comparisons of inline and compact schemas. */
export function expandReferences(schema) {
  function expand(node) {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    const {$ref, $defs, $schema, ...siblings} = node;
    if ($ref !== undefined) {
      assert.match($ref, /^#\/\$defs\//u);
      const target = $ref.slice(2).split('/').reduce((value, key) =>
        value?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], schema);
      assert.ok(target, `Missing reference ${$ref}`);
      return {...expand(target), ...expand(siblings)};
    }
    return Object.fromEntries(Object.entries(siblings).map(([key, value]) => [key, expand(value)]));
  }
  return expand(schema);
}

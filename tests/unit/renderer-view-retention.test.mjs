import assert from 'node:assert/strict';
import {test} from 'node:test';
import {retainedViewsAfterNavigation, viewHostFor} from '../../src/renderer/app/view-retention.ts';

const clean = () => true;

test('keep only the most recently active clean workspace, release readonly hosts', () => {
  let retained = ['overview'];
  for (const target of ['writing', 'runs', 'library']) retained = retainedViewsAfterNavigation(retained, target, clean);
  assert.deepEqual(retained, ['runs', 'library']);
  assert.deepEqual(retainedViewsAfterNavigation(retained, 'overview', clean), ['library', 'overview']);
});

test('revisiting a host updates recency even when several hosts are protected', () => {
  const protectedHosts = new Set(['library', 'writing']);
  const canEvict = host => !protectedHosts.has(host);
  let retained = ['library'];
  for (const target of ['writing', 'runs', 'discover', 'overview']) {
    retained = retainedViewsAfterNavigation(retained, target, canEvict);
  }
  assert.deepEqual(retained, ['writing', 'runs', 'discover', 'overview']);
  protectedHosts.clear();
  assert.deepEqual(retainedViewsAfterNavigation(retained, 'overview', canEvict), ['discover', 'overview']);
});

test('literature routes share one host without consuming extra capacity', () => {
  let retained = ['writing', 'library'];
  for (const target of ['discover', 'knowledge', 'library']) {
    assert.equal(viewHostFor(target), 'library');
    retained = retainedViewsAfterNavigation(retained, target, clean);
    assert.deepEqual(retained, ['writing', target]);
  }
});

test('a long clean navigation sequence stays within two mounted hosts', () => {
  let retained = ['overview'];
  for (let i = 0; i < 100; i++) {
    const target = ['discover', 'writing', 'runs', 'knowledge', 'overview'][i % 5];
    retained = retainedViewsAfterNavigation(retained, target, clean);
    assert.ok(retained.length <= 2);
    assert.equal(retained.at(-1), target);
  }
});

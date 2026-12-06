import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { build } from 'esbuild';

const previousWindow = globalThis.window;
let ui;
let values;

before(async () => {
  const result = await build({ entryPoints: ['src/renderer/app/ui-state.ts'], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
  ui = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
});

beforeEach(() => {
  values = new Map();
  globalThis.window = { localStorage: {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  } };
});

after(() => {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
});

test('every exported UI persistence key has the exclusive namespace and a unique identity', () => {
  const keys = Object.values(ui.uiStateKeys);
  assert.equal(ui.UI_STATE_PREFIX, 'roc.ui.');
  assert.ok(keys.length > 0);
  assert.ok(keys.every(key => key.startsWith(ui.UI_STATE_PREFIX) && key.length > ui.UI_STATE_PREFIX.length));
  assert.equal(new Set(keys).size, keys.length);
});

test('reset removes current and obsolete UI preferences while preserving all other stored bytes', () => {
  const preserved = [
    ['foreign.product', '{"content":"retained"}'],
    ['roc.ui', 'not-in-the-namespace'],
    ['other.roc.ui.layout', 'outside-prefix'],
    ['research.documents', 'legacy-data']
  ];
  const owned = [ui.uiStateKeys.sidebarWidth, 'roc.ui.obsolete.preference', ui.uiStateKeys.themeOverride];
  values.set(owned[0], '240');
  preserved.forEach(([key, value]) => values.set(key, value));
  values.set(owned[1], 'old');
  values.set(owned[2], 'dark');

  assert.deepEqual(ui.clearUiState(), owned);
  assert.deepEqual([...values], preserved);
  assert.deepEqual(ui.clearUiState(), []);
});

test('reset tolerates unavailable storage and reports only completed removals if storage fails', () => {
  globalThis.window = { get localStorage() { throw new Error('unavailable'); } };
  assert.deepEqual(ui.clearUiState(), []);

  const keys = ['roc.ui.first', 'roc.ui.second'];
  const removed = [];
  globalThis.window = { localStorage: {
    length: keys.length,
    key: index => keys[index],
    removeItem(key) {
      if (removed.length) throw new Error('storage became unavailable');
      removed.push(key);
    }
  } };
  assert.deepEqual(ui.clearUiState(), ['roc.ui.first']);
  assert.deepEqual(removed, ['roc.ui.first']);
});

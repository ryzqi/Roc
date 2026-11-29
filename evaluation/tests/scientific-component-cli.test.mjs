import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../lib/common.mjs';

const cli = args => {
  const result = spawnSync(process.execPath, [join(ROOT, 'evaluation/lib/cli.mjs'), ...args],
    { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.ifError(result.error);
  return result;
};
function temporary(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roc-component-cli-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'output');
}

test('component list exposes separate observation scopes without executing adapters', () => {
  const result = cli(['component', 'list']);
  assert.equal(result.status, 0, result.stderr);
  const catalog = JSON.parse(result.stdout);
  assert.deepEqual(catalog.map(component => component.id), ['parser', 'public-pdf-pipeline', 'retrieval', 'sciegqa-retrieval', 'wiki', 'context']);
  assert(catalog.every(component => component.componentScope.scientificBaselineReady === false
    && component.componentScope.releaseEligible === false));
});

test('CLI rejects model and cross-component options before making output', t => {
  const output = temporary(t);
  for (const args of [
    ['parser', '--fixture'], ['parser', '--provider-id', 'unexpected'],
    ['context', '--dataset', output], ['retrieval', '--run', output],
    ['wiki', '--limit', '1'], ['sciegqa-retrieval', '--dataset', output]
  ]) {
    const result = cli(['component', ...args, '--output-root', output]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /scientific_component_options_invalid/u);
  }
  const list = cli(['component', 'list', '--output-root', output]);
  assert.equal(list.status, 2); assert.match(list.stderr, /scientific_component_list_options_invalid/u);
  assert.equal(existsSync(output), false);
});

test('CLI limit requires a positive safe decimal integer before parser dispatch', t => {
  const output = temporary(t);
  for (const limit of ['0', '-1', '1.5', '1e3', '+1', '01', '9007199254740992']) {
    const result = cli(['component', 'parser', `--limit=${limit}`, '--output-root', output]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /scientific_component_limit_invalid/u);
  }
  assert.equal(existsSync(output), false);
});

test('PDF pipeline rejects undeclared cohorts, scenarios, budgets and source overrides before output', t => {
  const output = temporary(t);
  for (const args of [
    ['--limit', '46'], ['--scenario', 'release'], ['--timeout-ms', '999'], ['--timeout-ms', '1e3'],
    ['--dataset', '/alternate-pdfs'], ['--fixture'], ['--model-id', 'other']
  ]) {
    const result = cli(['component', 'public-pdf-pipeline', ...args, '--output-root', output]);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /scientific_component_(?:limit_invalid|scenario_invalid|timeout_invalid|options_invalid)/);
  }
  assert.equal(existsSync(output), false);
});
test('missing required inputs and unknown components remain incomplete without output', t => {
  const output = temporary(t);
  for (const component of ['retrieval', 'wiki', 'sciegqa-retrieval', 'context', 'e2e']) {
    const result = cli(['component', component, '--output-root', output]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /scientific_component_(?:input_invalid|unknown)/u);
  }
  assert.equal(existsSync(output), false);
});

test('scientific snapshots are accepted only by the explicit E2E engineering prepare operation', t => {
  const output = temporary(t);
  for (const args of [
    ['prepare', 'qasper'], ['prepare', 'roc-capability', '--fixture'], ['prepare', 'roc-security', '--fixture'],
    ['prepare', 'roc-e2e-research'], ['prepare', 'roc-e2e-research', '--corpus', '/unread-input'],
    ['run', '--suite', 'roc-e2e-research', '--fixture'], ['component', 'public-pdf-pipeline']
  ]) {
    const result = cli([...args, '--scientific-snapshot', '/unused-snapshot', '--output-root', output]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /scientific_snapshot_requires_e2e_fixture_prepare/);
  }
  assert.equal(existsSync(output), false);
});

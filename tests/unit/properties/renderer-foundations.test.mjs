import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fc, asyncProperty} from '../../property-support.mjs';

const foundation = ['--r-chip', '--r-control', '--r-card', '--r-window', '--space-1', '--font-sans', '--terminal-bg'];
const semantic = ['--color-line-strong', '--color-accent-primary', '--color-accent-hover', '--color-status-success-ink', '--color-status-warning-ink', '--color-status-danger-ink'];
const rules = [":root[data-theme='light']", ":root[data-theme='dark']", '@media (prefers-color-scheme: dark)', ":root[data-forced-colors='true']", ":root[data-reduced-transparency='true']"];
const checker = resolve('scripts/check-renderer-foundations.mjs');
const auditScript = resolve('scripts/ui-audit/audit-design-rules.py'), runner = resolve('scripts/run-python.mjs');
async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'roc-foundation-property-'));
  try {await mkdir(join(directory, 'styles')); await run(directory);} finally {await rm(directory, {recursive: true, force: true});}
}
const check = directory => spawnSync(process.execPath, [checker, directory], {encoding: 'utf8'});
const audit = directory => spawnSync(process.execPath, [runner, auditScript, directory], {encoding: 'utf8'});

// The historical migration was retired. These generated fixtures exercise its supported successor guard.
asyncProperty(['7db594a', '372327d', 'acf9bd2', '74007ce', '04fd486'], 'foundation guard accepts reordered declarations and rejects each missing token or misplaced font', [
  fc.shuffledSubarray(foundation, {minLength: foundation.length, maxLength: foundation.length}),
  fc.shuffledSubarray(semantic, {minLength: semantic.length, maxLength: semantic.length}),
  fc.constantFrom(' ', '\n', '\n\t'), fc.integer({min: 0, max: foundation.length + semantic.length + 1})
], async (foundationOrder, semanticOrder, space, removed) => fixture(async directory => {
  const declaration = name => `${name}${space}:${space}var(--value);`;
  const tokens = `:root {${space}${foundationOrder.map(declaration).join(space)}}`;
  const index = `@theme inline {${space}${semanticOrder.map(declaration).join(space)}}\n@theme { --font-mono: monospace; }`;
  await Promise.all([
    writeFile(join(directory, 'styles/tokens.css'), tokens),
    writeFile(join(directory, 'styles/semantic-tokens.css'), rules.map(rule => `${rule} {}`).join('\n')),
    writeFile(join(directory, 'styles/index.css'), index)
  ]);
  assert.equal(check(directory).status, 0);
  if (removed < foundation.length) {
    const missing = foundation[removed];
    await writeFile(join(directory, 'styles/tokens.css'), tokens.replace(declaration(missing), `/* ${declaration(missing)} */`));
  } else if (removed < foundation.length + semantic.length) {
    await writeFile(join(directory, 'styles/index.css'), index.replace(declaration(semantic[removed - foundation.length]), ''));
  } else {
    await writeFile(join(directory, 'styles/index.css'), index.replace('@theme { --font-mono: monospace; }', removed % 2 ? '' : '@theme inline { --font-mono: monospace; }'));
  }
  assert.equal(check(directory).status, 1, 'a declaration in a comment cannot satisfy a required token');
}), {numRuns: 35});

asyncProperty(['d8806ae', 'afa250b', '04fd486'], 'geometry audit reasons apply to one adjacent source line with real newline locations', [
  fc.array(fc.record({documented: fc.boolean(), detached: fc.boolean(), multiline: fc.boolean()}), {minLength: 1, maxLength: 15})
], async operations => fixture(async directory => {
  const lines = [], expected = [];
  for (const operation of operations) {
    if (operation.documented) lines.push('// ROC-005: Capture the viewport endpoint before committing the destination layout.');
    if (operation.documented && operation.detached) {lines.push('const unrelated = true;'); expected.push(lines.length - 1);}
    const line = lines.length + 1;
    lines.push(operation.multiline ? 'source.getBoundingClientRect' : 'source.getBoundingClientRect();');
    if (operation.multiline) lines.push('  ();');
    if (!operation.documented || operation.detached) expected.push(line);
  }
  await writeFile(join(directory, 'Measured.ts'), lines.join('\n'));
  const result = audit(directory);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const actual = [...result.stdout.matchAll(/Line (\d+) \[WARN\] \(ROC-005/gu)].map(match => Number(match[1]));
  assert.deepEqual(actual, expected.sort((a, b) => a - b));
}), {numRuns: 25});

asyncProperty(['05f8460', 'afa250b'], 'design audit rejects deprecated declarations as well as variable references', [
  fc.oneof(
    fc.record({token: fc.constantFrom('--line', '--color-ink', '--color-accent'), declaration: fc.constant(true)}),
    fc.record({token: fc.constantFrom('--line', '--ink', '--surface'), declaration: fc.constant(false)})
  ), fc.constantFrom(' ', '\n', '\t')
], async ({token, declaration}, space) => fixture(async directory => {
  const source = declaration ? `:root {${space}${token}${space}:${space}var(--ink-primary); }` : `.row { color: var(${token}); }`;
  await writeFile(join(directory, 'Legacy.css'), `@layer components { ${source} }`);
  const result = audit(directory);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /ROC-001/);
}), {numRuns: 20, examples: [[{token: '--line', declaration: true}, '\n']]});

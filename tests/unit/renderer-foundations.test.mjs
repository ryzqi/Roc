import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('scripts/check-renderer-foundations.mjs');
const files = ['tokens.css', 'semantic-tokens.css', 'index.css'];
const current = Object.fromEntries(await Promise.all(files.map(async file =>
  [file, await readFile(resolve('src/renderer/styles', file), 'utf8')])));

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'roc-renderer-foundations-'));
  try {
    await mkdir(join(root, 'styles'));
    await Promise.all(files.map(file => writeFile(join(root, 'styles', file), current[file])));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const check = root => spawnSync(process.execPath, [script, root], { encoding: 'utf8' });

test('foundation check reads the current renderer without changing styles', async () => {
  await withFixture(async root => {
    const result = check(root);
    assert.equal(result.status, 0, result.stderr);
    for (const file of files) assert.equal(await readFile(join(root, 'styles', file), 'utf8'), current[file]);
  });
});

test('foundation check rejects missing tokens, appearance rules and inline font declarations', async () => {
  const mutations = [
    ['tokens.css', source => source.replace(/--r-card\s*:[^;]+;/u, '/* --r-card: 12px; */'), /foundation tokens.*--r-card/u],
    ['semantic-tokens.css', source => source.replace(":root[data-theme='dark']", ":root[data-other-theme='dark']"), /appearance rules.*data-theme='dark'/u],
    ['index.css', source => source.replace(/--color-line-strong\s*:[^;]+;/u, ''), /semantic theme tokens.*--color-line-strong/u],
    ['index.css', source => source.replace(/--color-accent-hover\s*:[^;]+;/u, '/* --color-accent-hover: var(--accent-hover); */'), /semantic theme tokens.*--color-accent-hover/u],
    ['index.css', source => source.replace('@theme {', '@theme inline {'), /standalone @theme/u],
    ['index.css', source => source + '\n@theme inline { --font-sans: sans-serif; }\n', /standalone @theme/u],
    ['index.css', source => source.replace(/--font-mono\s*:[^;]+;/u, '/* --font-mono: monospace; */'), /standalone @theme/u]
  ];
  for (const [file, mutate, error] of mutations) await withFixture(async root => {
    await writeFile(join(root, 'styles', file), mutate(current[file]));
    const result = check(root);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, error);
  });
});

test('foundation check fails on incomplete input and rejects the removed write mode', async () => {
  await withFixture(async root => {
    await rm(join(root, 'styles', 'tokens.css'));
    assert.equal(check(root).status, 1);
  });
  const write = spawnSync(process.execPath, [script, '--write'], { encoding: 'utf8' });
  assert.equal(write.status, 1);
  assert.match(write.stderr, /Usage:/u);
});

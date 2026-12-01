import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const auditScript = resolve('scripts/ui-audit/audit-design-rules.py');
const pythonRunner = resolve('scripts/run-python.mjs');

async function withRendererFixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'roc-design-audit-'));
  const renderer = join(root, 'src', 'renderer');
  try {
    await mkdir(renderer, { recursive: true });
    await run(renderer);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function audit(renderer) {
  return spawnSync(process.execPath, [pythonRunner, auditScript, renderer], { encoding: 'utf8' });
}

test('ROC-001/002/003 are blocking while ROC-004/005 remain warnings', async () => {
  await withRendererFixture(async renderer => {
    await mkdir(join(renderer, 'assistant'), { recursive: true });
    const broken = [
      'export const Broken = () => <>',
      '<div className="text-muted text-accent text-st-ok" style={{ color: "#fff" }} />',
      '<details/><details/><details/><details/>',
      '</>;',
      'node.getBoundingClientRect();',
    ].join('\n');
    await writeFile(join(renderer, 'assistant', 'Broken.tsx'), broken);
    await writeFile(join(renderer, 'assistant', 'Broken.css'), '.broken { color: var(--line); }');
    await writeFile(join(renderer, 'assistant', 'Partial.css'),
      '@layer components { .inside { color: inherit; } } .outside { color: inherit; }');
    await writeFile(join(renderer, 'assistant', 'LegacyAliases.css'),
      ':root { --line: var(--border-default); --color-ink: var(--ink-primary); --color-accent: var(--accent-primary); }');
    const result = audit(renderer);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /LegacyAliases\.css/);
    assert.match(result.stdout, /Partial\.css[\s\S]*ROC-002/);
    for (const code of ['ROC-001', 'ROC-002', 'ROC-003', 'ROC-004', 'ROC-005']) {
      assert.match(result.stdout, new RegExp(code));
    }
  });
});

test('warning-only structure and geometry findings do not fail the audit', async () => {
  await withRendererFixture(async renderer => {
    await mkdir(join(renderer, 'assistant'), { recursive: true });
    await mkdir(join(renderer, 'shell'), { recursive: true });
    await mkdir(join(renderer, 'styles'), { recursive: true });
    await writeFile(join(renderer, 'assistant', 'Warning.tsx'),
      '<details/><details/><details/><details/>; node.getBoundingClientRect();');
    await writeFile(join(renderer, 'shell', 'Overlay.tsx'), 'node.getBoundingClientRect();');
    await writeFile(join(renderer, 'assistant', 'use-library-row-motion.ts'), 'node.getBoundingClientRect();');
    await writeFile(join(renderer, 'assistant', 'terminal-theme-fallback.ts'), "export const color = '#ffffff';");
    await writeFile(join(renderer, 'styles', 'base.css'), '.base { color: #ffffff; }');
    const result = audit(renderer);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /ROC-004/);
    assert.match(result.stdout, /ROC-005/);
    assert.doesNotMatch(result.stdout, /ROC-003/);
    assert.doesNotMatch(result.stdout, /ROC-002/);
  });
});

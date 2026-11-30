#!/usr/bin/env node
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve('src/renderer');
const write = process.argv.includes('--write');
const classMap = [
  ['text-muted', 'text-ink-muted'],
  ['border-line-soft', 'border-line-subtle'],
  ['border-line', 'border-line-default'],
  ['text-subtle', 'text-ink-muted'],
  ['text-ink', 'text-ink-primary'],
  ['bg-surface-strong', 'bg-surface-raised'],
  ['bg-surface', 'bg-surface-raised'],
  ['bg-bg-soft', 'bg-surface-rail'],
  ['bg-bg', 'bg-surface-base'],
];
const variableMap = [
  ['line-strong', 'border-strong'], ['line-soft', 'border-subtle'],
  ['surface-strong', 'surface-raised'], ['surface-card', 'surface-raised'],
  ['mac-hairline', 'border-default'], ['r-xs', 'r-chip'], ['r-sm', 'r-card'],
  ['r-md', 'r-card'], ['r-lg', 'r-window'], ['ease-soft', 'ease-apple-out'],
  ['line', 'border-default'], ['muted', 'ink-muted'], ['ink', 'ink-primary'],
  ['surface', 'surface-raised'], ['subtle', 'ink-muted'], ['bg-soft', 'surface-rail'],
  ['bg', 'surface-base'], ['text', 'ink-secondary'],
];
const removedVariables = new Set([
  '--ink', '--text', '--muted', '--subtle', '--bg', '--bg-soft', '--surface',
  '--surface-strong', '--surface-card', '--line-soft', '--line', '--line-strong',
  '--mac-hairline', '--r-xs', '--r-sm', '--r-md', '--r-lg', '--ease-soft',
]);

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => {
    const filename = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(filename)
      : /\.(?:tsx|css)$/.test(entry.name) ? [filename] : [];
  }));
  return nested.flat();
}

function replaceTokens(source) {
  let content = source;
  for (const [oldName, newName] of classMap) {
    const pattern = new RegExp('(?<![\\w-])' + oldName + '(?![\\w-])', 'g');
    content = content.replace(pattern, newName);
  }
  for (const [oldName, newName] of variableMap) {
    const pattern = new RegExp('var\\((\\s*)--' + oldName + '(?=\\s*[,)])', 'g');
    content = content.replace(pattern, (_, spacing) => 'var(' + spacing + '--' + newName);
  }
  return content;
}

function cleanTokenDefinitions(source) {
  const lines = source.split('\n').filter(line => {
    if (line.includes('@deprecated: new surfaces and text use the explicit semantic roles')) return false;
    const declaration = /^\s*(--[\w-]+)\s*:/.exec(line);
    return !declaration || !removedVariables.has(declaration[1]);
  });
  let content = lines.join('\n');
  const radiusCommentStart = content.indexOf('  /* Radii: four tiers,');
  if (radiusCommentStart >= 0) {
    const radiusCommentEnd = content.indexOf('*/', radiusCommentStart);
    if (radiusCommentEnd >= 0) {
      content = content.slice(0, radiusCommentStart)
        + '  /* Radii: four tiers, 6 / 8 / 12 / 16. Use the semantic tier directly. */'
        + content.slice(radiusCommentEnd + 2);
    }
  }
  return content;
}

function cleanThemeAliases(source) {
  const lines = source.split('\n').filter(line => {
    if (line.includes('Existing semantic class names remain aliases for unmigrated surfaces')) return false;
    return !/^\s*--color-(?:ink|text|muted|subtle|bg|bg-soft|surface|surface-strong|line-soft|line|line-strong):/.test(line);
  });
  const index = lines.findIndex(line => line.includes('--color-line-default:'));
  if (index >= 0 && !lines.some(line => line.includes('--color-line-strong:'))) {
    lines.splice(index + 1, 0, '  --color-line-strong: var(--border-strong);');
  }
  return lines.join('\n');
}

async function main() {
  const entries = await readdir(root).catch(() => null);
  if (!entries) throw new Error('src/renderer not found.');
  const files = await walk(root);
  const tokens = await readFile(path.join(root, 'styles', 'tokens.css'), 'utf8');
  if (!tokens.includes(":root[data-theme='light']") || !tokens.includes(":root[data-theme='paper']")) {
    throw new Error('Light and Paper theme overrides must remain in tokens.css.');
  }
  let changed = 0;
  for (const filename of files) {
    const relative = path.relative(root, filename).split(path.sep).join('/');
    const source = await readFile(filename, 'utf8');
    let next = replaceTokens(source);
    if (relative === 'styles/tokens.css') next = cleanTokenDefinitions(next);
    if (relative === 'styles/index.css') next = cleanThemeAliases(next);
    if (filename.endsWith('.css') && !relative.startsWith('styles/')) {
      if (!/^\s*@layer components\s*\{/.test(next)) {
        next = '@layer components {\n' + next.trimEnd() + '\n}\n';
      }
    }
    if (next === source) continue;
    changed += 1;
    if (write) await writeFile(filename, next);
    else process.stdout.write((write ? 'Updated ' : 'Would update ') + relative + '\n');
  }
  process.stdout.write(
    'Semantic Token migration: ' + files.length + ' files scanned, ' +
    changed + ' files ' + (write ? 'updated' : 'need updates') + '.\n'
  );
  if (changed && !write) process.exitCode = 1;
}

main().catch(error => {
  console.error('Semantic Token migration failed: ' + error.message);
  process.exitCode = 2;
});

#!/usr/bin/env node
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve('src/renderer');
const write = process.argv.includes('--write');
const classMap = [
  ['text-accent-deep', 'text-accent-hover'],
  ['bg-accent-deep', 'bg-accent-hover'],
  ['border-accent-deep', 'border-accent-hover'],
  ['text-st-ok', 'text-status-success-ink'],
  ['bg-st-ok', 'bg-status-success-ink'],
  ['border-st-ok', 'border-status-success-ink'],
  ['text-st-warn', 'text-status-warning-ink'],
  ['bg-st-warn', 'bg-status-warning-ink'],
  ['border-st-warn', 'border-status-warning-ink'],
  ['text-st-bad', 'text-status-danger-ink'],
  ['bg-st-bad', 'bg-status-danger-ink'],
  ['border-st-bad', 'border-status-danger-ink'],
  ['text-st-info', 'text-accent-ink'],
  ['bg-st-info', 'bg-accent-ink'],
  ['border-st-info', 'border-accent-ink'],
  ['text-text', 'text-ink-secondary'],
  ['text-accent', 'text-accent-primary'],
  ['bg-accent', 'bg-accent-primary'],
  ['border-accent', 'border-accent-primary'],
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
  const output = [];
  const fontDeclarations = new Map();
  let inFontTheme = false;

  for (const line of source.split('\n')) {
    if (line.trim() === '@theme {') {
      inFontTheme = true;
      continue;
    }
    if (inFontTheme && line.trim() === '}') {
      inFontTheme = false;
      continue;
    }
    const fontDeclaration = /^\s*(--font-(?:sans|mono))\s*:/.exec(line);
    if (fontDeclaration) {
      fontDeclarations.set(fontDeclaration[1], line);
      continue;
    }
    if (inFontTheme) continue;
    if (line.includes('Existing semantic class names remain aliases for unmigrated surfaces')) continue;
    if (/^\s*--color-(?:ink|text|muted|subtle|bg|bg-soft|surface|surface-strong|line-soft|line|line-strong|accent|accent-deep|st-ok|st-warn|st-bad|st-info)\s*:/.test(line)) {
      continue;
    }
    output.push(line);
  }

  const ensureAfter = (marker, declarations) => {
    let index = output.findIndex(line => line.includes(marker));
    if (index < 0) return;
    for (const declaration of declarations) {
      const name = declaration.trim().split(':')[0];
      if (output.some(line => line.includes(name + ':'))) continue;
      index += 1;
      output.splice(index, 0, declaration);
    }
  };

  ensureAfter('--color-line-default:', [
    '  --color-line-strong: var(--border-strong);',
  ]);
  ensureAfter('--color-accent-ink:', [
    '  --color-accent-primary: var(--accent-primary);',
    '  --color-accent-hover: var(--accent-hover);',
    '  --color-status-success-ink: var(--status-success-ink);',
    '  --color-status-warning-ink: var(--status-warning-ink);',
    '  --color-status-danger-ink: var(--status-danger-ink);',
  ]);

  while (output.length && output[output.length - 1] === '') output.pop();
  const fonts = [...fontDeclarations.values()];
  if (fonts.length) output.push('', '@theme {', ...fonts, '}');

  return output.join('\n') + '\n';
}

async function main() {
  const entries = await readdir(root).catch(() => null);
  if (!entries) throw new Error('src/renderer not found.');
  const files = await walk(root);
  const tokens = cleanTokenDefinitions(await readFile(path.join(root, 'styles', 'tokens.css'), 'utf8'));
  const semanticTokens = await readFile(path.join(root, 'styles', 'semantic-tokens.css'), 'utf8');
  const requiredFoundationTokens = [
    '--r-chip:', '--r-control:', '--r-card:', '--r-window:',
    '--space-1:', '--font-sans:', '--terminal-bg:',
  ];
  const missingFoundationTokens = requiredFoundationTokens.filter(token => !tokens.includes(token));
  if (missingFoundationTokens.length) {
    throw new Error('Required renderer foundation tokens are missing: ' + missingFoundationTokens.join(', '));
  }

  const requiredAppearanceRules = [
    ":root[data-theme='light']", ":root[data-theme='dark']",
    '@media (prefers-color-scheme: dark)', ":root[data-forced-colors='true']",
    ":root[data-reduced-transparency='true']",
  ];
  const missingAppearanceRules = requiredAppearanceRules.filter(rule => !semanticTokens.includes(rule)
    && !tokens.includes(rule));
  if (missingAppearanceRules.length) {
    throw new Error('Required renderer appearance rules are missing: ' + missingAppearanceRules.join(', '));
  }
  if (tokens.includes('@deprecated:') || /^\s*--(?:ink|text|muted|subtle|bg|bg-soft|surface|surface-strong|surface-card|line-soft|line|line-strong|mac-hairline|r-xs|r-sm|r-md|r-lg|ease-soft)\s*:/m.test(tokens)) {
    throw new Error('Deprecated semantic token declarations remain in tokens.css.');
  }

  const indexSource = await readFile(path.join(root, 'styles', 'index.css'), 'utf8');
  const normalizedIndex = cleanThemeAliases(indexSource);
  const inlineTheme = normalizedIndex.match(/@theme inline\s*\{([\s\S]*?)\}/);
  const fontTheme = normalizedIndex.match(/@theme\s*\{([\s\S]*?)\}/);
  if (!inlineTheme || !fontTheme || !fontTheme[1].includes('--font-mono')
    || inlineTheme[1].includes('--font-sans') || inlineTheme[1].includes('--font-mono')) {
    throw new Error('The font-mono declaration must remain in a standalone @theme block, outside @theme inline.');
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

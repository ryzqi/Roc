#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'src/renderer');
const withoutComments = source => source.replace(/\/\*[\s\S]*?\*\//gu, '');
const declares = (source, name) => new RegExp(`(?:^|[;{])\\s*${name}\\s*:`, 'mu').test(source);

try {
  if (process.argv.length > 3 || process.argv[2]?.startsWith('--')) {
    throw new Error('Usage: node scripts/check-renderer-foundations.mjs [renderer-root]');
  }
  const [tokens, semanticTokens, index] = await Promise.all(
    ['tokens.css', 'semantic-tokens.css', 'index.css'].map(async file =>
      withoutComments(await readFile(join(root, 'styles', file), 'utf8')))
  );
  const foundationTokens = ['--r-chip', '--r-control', '--r-card', '--r-window',
    '--space-1', '--font-sans', '--terminal-bg'];
  const missingTokens = foundationTokens.filter(token => !declares(tokens, token));
  if (missingTokens.length) {
    throw new Error('Required renderer foundation tokens are missing: ' + missingTokens.join(', '));
  }

  const appearanceRules = [
    ":root[data-theme='light']", ":root[data-theme='dark']",
    '@media (prefers-color-scheme: dark)', ":root[data-forced-colors='true']",
    ":root[data-reduced-transparency='true']"
  ];
  const missingRules = appearanceRules.filter(rule => !semanticTokens.includes(rule) && !tokens.includes(rule));
  if (missingRules.length) {
    throw new Error('Required renderer appearance rules are missing: ' + missingRules.join(', '));
  }

  const inlineThemes = [...index.matchAll(/@theme\s+inline\s*\{([^{}]*)\}/gu)];
  const fontThemes = [...index.matchAll(/@theme\s*\{([^{}]*)\}/gu)];
  const semanticThemeTokens = ['--color-line-strong', '--color-accent-primary', '--color-accent-hover',
    '--color-status-success-ink', '--color-status-warning-ink', '--color-status-danger-ink'];
  const missingThemeTokens = semanticThemeTokens.filter(token =>
    !inlineThemes.some(([, body]) => declares(body, token)));
  if (missingThemeTokens.length) {
    throw new Error('Required renderer semantic theme tokens are missing: ' + missingThemeTokens.join(', '));
  }
  if (!inlineThemes.length || !fontThemes.some(([, body]) => declares(body, '--font-mono')) ||
      inlineThemes.some(([, body]) => declares(body, '--font-sans') || declares(body, '--font-mono'))) {
    throw new Error('The font-mono declaration must remain in a standalone @theme block, outside @theme inline.');
  }
  console.log('Renderer foundations: required tokens, appearance rules and theme declarations passed.');
} catch (error) {
  console.error('Renderer foundation check failed: ' + error.message);
  process.exitCode = 1;
}

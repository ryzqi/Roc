import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { packageNameFromModuleId, rendererChunkMetadata } from './scripts/renderer-chunk-metadata.ts';
import { mermaidDiagramBuild } from './scripts/mermaid-diagram-build.ts';

type RendererChunkRule = {
  chunk: string;
  packages: readonly string[];
  /** Keep lazy-only glyph modules in their consuming panels. */
  moduleIdPattern?: RegExp;
};

export const rendererChunkRules: readonly RendererChunkRule[] = [
  {
    chunk: 'renderer-terminal',
    packages: ['@xterm/addon-fit', '@xterm/xterm']
  },
  {
    // React must be its own chunk (P3). Without an explicit rule rolldown's
    // common-chunk heuristic decides, and the entry is the chunk that has to win.
    chunk: 'renderer-react',
    packages: ['react', 'react-dom', 'scheduler']
  },
  /*
   * `react-diff-view` deliberately has **no** rule.
   *
   * P0 gave it a `renderer-diff` chunk for a predictable name. That produced a
   * silent eager-graph leak instead: react-diff-view is a CJS package, so the
   * React it requires got inlined into the same manual chunk, and since the entry
   * needs React it then **statically** imported the whole thing — react-diff-view,
   * its CSS, and a duplicate React — on every launch, for a panel that is lazily
   * loaded on both of its surfaces.
   *
   * Measured with the rule in place: `index.html` modulepreloaded
   * `renderer-diff-*.js` together with its CSS, and react-diff-view was in the
   * entry's static graph. Measured without it: 4 eager files, no diff preload,
   * react-diff-view inside the lazy Git chunk. The exact byte totals are
   * deliberately not repeated here — they change with every phase, and a stale
   * number in a comment reads like a measurement. Run `pnpm check:renderer-chunks`
   * (which now fails on this class of leak) or `pnpm report:renderer-eager` for the
   * current numbers.
   *
   * The byte budget and the forbidden-name list both passed the leak, so
   * `scripts/check-renderer-chunks.mjs` now also asserts that no lazily loaded
   * package appears in the entry's static graph (`eagerForbiddenPackages`), and
   * `scripts/report-renderer-eager-modules.mjs` prints the attribution by hand.
   */
  {
    chunk: 'renderer-icons-safe',
    packages: ['reicon-react'],
    moduleIdPattern: /\/icons\/(Settings2?|Markdown|Highlight|Streamdown)\.js$/u
  }
];

export function resolveRendererManualChunk(id: string): string | undefined {
  const normalizedId = id.replaceAll('\\', '/');
  const packageName = packageNameFromModuleId(id);
  if (packageName === undefined) {
    return undefined;
  }
  for (const rule of rendererChunkRules) {
    if (!rule.packages.includes(packageName)) {
      continue;
    }
    if (rule.moduleIdPattern !== undefined && !rule.moduleIdPattern.test(normalizedId)) {
      continue;
    }
    return rule.chunk;
  }
  return undefined;
}

export default defineConfig({
  main: {
    build: {
      outDir: 'dist/main',
      // Vite 8 已弃用 build.rollupOptions（别名），electron-vite 6 的规范键是 rolldownOptions。
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          'database-maintenance-cli': resolve(import.meta.dirname, 'src/main/infrastructure/database-maintenance-cli.ts'),
          'research-job-cli': resolve(import.meta.dirname, 'src/main/plugins/research/research-job-cli.ts'),
          'research-query-worker': resolve(import.meta.dirname, 'src/main/workers/research-query-worker.ts')
        },
        external: ['better-sqlite3', 'electron', 'node-pty', '@napi-rs/canvas', 'onnxruntime-node', 'pdfjs-dist']
      }
    }
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      minify: 'oxc',
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/preload/index.ts')
        },
        external: ['electron'],
        output: {
          entryFileNames: '[name].cjs',
          format: 'cjs'
        }
      }
    }
  },
  renderer: {
    root: '.',
    plugins: [mermaidDiagramBuild(), react(), tailwindcss(), rendererChunkMetadata(), {
      name: 'roc-renderer-dev-csp',
      apply: 'serve',
      // Vite's React refresh preamble and HMR socket exist only in development.
      transformIndexHtml(html, context) {
        if (context.filename !== resolve(import.meta.dirname, 'index.html')) return html;
        return html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
          .replace("connect-src 'self' roc-preview:", "connect-src 'self' roc-preview: ws: wss:");
      }
    }],
    build: {
      outDir: 'dist/renderer',
      manifest: true,
      minify: 'oxc',
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'index.html'),
          'diagram-worker': resolve(import.meta.dirname, 'diagram-worker.html')
        },
        output: {
          codeSplitting: {
            groups: [
              { name: resolveRendererManualChunk, priority: 10 },
              {
                // Keep the editor engine separate from the notes UI. Preserve
                // each lazy entry's dependencies instead of merging all vendors.
                name: 'renderer-prosemirror',
                test: (id) => packageNameFromModuleId(id)?.startsWith('prosemirror-') === true,
                entriesAware: true
              }
            ]
          }
        }
      }
    }
  }
});

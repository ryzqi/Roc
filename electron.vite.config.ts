import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { packageNameFromModuleId, rendererChunkMetadata } from './scripts/renderer-chunk-metadata.ts';
import { mermaidDiagramBuild } from './scripts/mermaid-diagram-build.ts';

type RendererChunkRule = {
  chunk: string;
  packages: readonly string[];
  /**
   * Optional further narrowing applied to the **module id**.
   *
   * Used to pull only a handful of lucide icons out of the default split, rather
   * than all of `lucide-react`: grouping the whole package would drag icons that
   * are only used by lazily loaded panels into the eager graph (measured: +38 KB
   * on the legacy build).
   */
  moduleIdPattern?: RegExp;
};

/**
 * chunk 划分规则。
 *
 * `colliding-icon` 这条是必需的，不是优化：rolldown 为一个被多个 chunk 共享的
 * 模块生成以**模块文件名**命名的共享 chunk，而
 * `scripts/check-renderer-chunks.mjs` 会把 forbidden 模式
 *（`/markdown|streamdown|highlight|settings/iu`）同时拿去匹配 chunk 文件名。
 * lucide 的 `settings.mjs` / `settings-2.mjs` / `markdown.mjs` / `highlight.mjs`
 * 正好撞上这个模式：一旦入口与某个懒加载面板都用到该图标，就会产出一个被入口
 * **静态**引用的 `settings-<hash>.js`，从而让构建因为一个图标而失败。
 * 把这些模块钉到一个安全名字的 chunk 上即可彻底避开；其余图标维持默认拆分，
 * 不会把懒加载专用的图标拖进首屏。
 */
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
    packages: ['lucide-react'],
    moduleIdPattern: /\/(settings|settings-2|markdown|highlight|streamdown)\.mjs$/u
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

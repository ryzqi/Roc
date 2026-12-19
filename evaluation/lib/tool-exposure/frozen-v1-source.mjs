import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {existsSync} from 'node:fs';
import {dirname, extname, join, relative, resolve, sep} from 'node:path';

// V1 is evaluation-only Git source, never a product fallback or a copied registry.
export const frozenV1Commit = '035a63a544e24b002be323d70481e0d257c4d2d9';
const sourcesByRoot = new Map();
const retiredRoots = /^(?:src\/main\/services\/deep-agent\/tools\/(?:discovery(?:\/|$)|planning(?:\/|$)|dynamic-menu(?:\.|$))|src\/main\/plugins\/agent\/research-workflow-tools(?:\.|$))/u;

export function frozenV1SourcePlugin({root = process.cwd(), allSource = false, evaluation = false, privateSeams = false, strategy} = {}) {
  root = resolve(root);
  const sources = sourcesByRoot.get(root) ?? new Map();
  sourcesByRoot.set(root, sources);
  const source = path => {
    const key = relative(root, path).split(sep).join('/');
    if (!sources.has(key)) {
      const object = `${frozenV1Commit}:${key}`;
      const present = execFileSync('git', ['cat-file', '-t', object], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
      if (present !== 'blob') return undefined;
      sources.set(key, execFileSync('git', ['show', object], {cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024}));
    }
    return sources.get(key);
  };
  const locate = (path, frozen) => {
    for (const candidate of [path, `${path}.ts`, `${path}.tsx`, resolve(path, 'index.ts')]) {
      if (!frozen) { if (existsSync(candidate)) return candidate; continue; }
      try { if (source(candidate) !== undefined) return candidate; }
      catch (error) { if (!error.status) throw error; }
    }
    throw new Error(`frozen_v1_import_missing:${relative(root, path)}`);
  };
  return {name: 'roc-evaluation-frozen-v1', setup(builder) {
    builder.onResolve({filter: /^(?:\.|\/)/}, args => {
      if (args.path.startsWith('/') && !evaluation) return;
      if (args.namespace !== 'file' && args.namespace !== 'roc-frozen-v1' && args.namespace !== '') return;
      const path = resolve(args.resolveDir || dirname(args.importer), args.path);
      const key = relative(root, path).split(sep).join('/');
      if (['evaluation/lib/tool-exposure/frozen-v1-source.mjs', 'evaluation/lib/tool-exposure/paired-local-tasks.mjs'].includes(key)) return {path, external: true};
      if (!key.startsWith('src/') && !(evaluation && /^(?:evaluation|scripts|resources)\//u.test(key))) return args.namespace === 'roc-frozen-v1'
        ? {path: locate(path, false), namespace: 'file'} : undefined;
      const frozen = allSource || retiredRoots.test(key);
      if (!frozen && args.namespace !== 'roc-frozen-v1') return;
      return {path: locate(path, frozen), namespace: frozen ? 'roc-frozen-v1' : 'file'};
    });
    builder.onResolve({filter: /^[^./]/, namespace: 'roc-frozen-v1'}, args => ({path: args.path, external: true}));
    builder.onLoad({filter: /.*/, namespace: 'roc-frozen-v1'}, args => {
      let contents = source(args.path);
      // 资源引用保留模块基址；自校验保留 import.meta，哈希沙箱内实际执行的 bundle。
      if (evaluation && extname(args.path) !== '.json'
        && args.path !== resolve(root, 'src/main/services/deep-agent/harness-revision.ts')) {
        contents = contents.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(args.path).href))
          .replaceAll('import.meta.dirname', JSON.stringify(dirname(args.path)));
      }
      if (evaluation) contents = frozenLiveDataset(contents, args.path, root, source);
      if (strategy && args.path === resolve(root, 'src/main/services/deep-agent/model-tool-exposure.ts')) {
        const signature = 'export function createEffectiveToolPolicy(';
        if (contents.split(signature).length !== 2) throw new Error('frozen_v1_policy_seam_changed');
        contents = contents.replace(signature, 'function originalEffectiveToolPolicy(') + `
          import {applyEvaluationToolPolicy} from ${JSON.stringify(resolve(root, 'evaluation/runtime/tool-exposure-policy.ts'))};
          import {createResearchToolRouter as frozenToolRouter} from ${JSON.stringify(resolve(root, 'evaluation/tasks/tool-exposure/baseline/pre-a-research-tool-routing.ts.txt'))};
          export function createEffectiveToolPolicy(...args: Parameters<typeof originalEffectiveToolPolicy>) {
            return applyEvaluationToolPolicy(originalEffectiveToolPolicy(...args), args[0], args[1], args[2], ${JSON.stringify(strategy)}, frozenToolRouter);
          }
        `;
      }
      if (evaluation && args.path === resolve(root, 'evaluation/lib/application.mjs')) {
        contents = contents.replace("import { build } from 'esbuild';", `import { build } from 'esbuild';
          import {frozenV1SourcePlugin} from ${JSON.stringify(resolve(root, 'evaluation/lib/tool-exposure/frozen-v1-source.mjs'))};
          import {benchmarkManifest as frozenBenchmarkManifest} from '../runtime/benchmark-runtime';`)
          .replace('plugins: strategyPlugins', 'plugins: [frozenV1SourcePlugin({root: ROOT, allSource: true, evaluation: true, strategy: toolExposureStrategy})]')
          .replace("name === 'evaluation/tasks/tool-exposure/baseline/pre-a-research-tool-routing.ts.txt'", "name.endsWith('evaluation/tasks/tool-exposure/baseline/pre-a-research-tool-routing.ts.txt')")
          .replace("const { benchmarkManifest } = await importTypeScriptModule(join(ROOT, 'evaluation/runtime/benchmark-runtime.ts'), {\n    platform: 'node', external: [...Object.keys(packages.dependencies), ...Object.keys(packages.devDependencies)], tempDir: join(ROOT, 'evaluation/.runtime/imports') });",
            'const benchmarkManifest = frozenBenchmarkManifest;');
      }
      if (evaluation && args.path === resolve(root, 'evaluation/lib/tool-exposure/runtime.mjs')) {
        contents = contents.replace("import { build } from 'esbuild';", `import { build } from 'esbuild';\nimport {frozenV1SourcePlugin} from ${JSON.stringify(resolve(root, 'evaluation/lib/tool-exposure/frozen-v1-source.mjs'))};`)
          .replace('plugins: [', 'plugins: [frozenV1SourcePlugin({root: repositoryRoot, allSource: true, privateSeams: true}), ');
      }
      if (evaluation && args.path === resolve(root, 'evaluation/lib/tool-exposure/benchmark-strategies.mjs')) {
        contents = contents.replace("import { build } from 'esbuild';", `import { build } from 'esbuild';\nimport {frozenV1SourcePlugin} from ${JSON.stringify(resolve(root, 'evaluation/lib/tool-exposure/frozen-v1-source.mjs'))};`)
          .replace("platform: 'node', format: 'esm', logLevel: 'silent' });", "platform: 'node', format: 'esm', logLevel: 'silent', plugins: [frozenV1SourcePlugin({root: repositoryRoot, allSource: true})] });");
      }
      if (privateSeams) {
        if (args.path.endsWith('/run-harness.ts')) contents += '\nexport {createExecutorTools};\n';
        if (args.path.endsWith('/agent-builder.ts')) contents += '\nexport {compileDeepAgentBuildPolicy, createDeepAgentSubagentSpecs};\n';
        if (args.path.endsWith('/role-tools.ts')) contents += '\nexport {workerEffectClasses};\n';
      }
      return {contents, loader: ({'.json': 'json', '.md': 'text'})[extname(args.path)] ?? 'ts', resolveDir: dirname(args.path)};
    });
  }};
}

// 只改评价任务接线；旧工厂、结果验证和工具合同仍由冻结代码负责。
function frozenLiveDataset(contents, path, root, readFrozenSource) {
  if (path === resolve(root, 'evaluation/lib/tool-exposure/live-runner.mjs')) {
    const sourcePaths = ['./live-runner.mjs', '../application.mjs', '../application-verifier.mjs', '../roc-model.mjs',
      '../../runtime/configured-model.ts', '../../runtime/tool-exposure-policy.ts'];
    const frozenHashes = Object.fromEntries(sourcePaths.map(relativePath => {
      const value = readFrozenSource(resolve(dirname(path), relativePath));
      if (value === undefined) throw new Error('frozen_v1_live_source_missing:' + relativePath);
      return [relativePath, createHash('sha256').update(value).digest('hex')];
    }));
    const sourceHash = 'sha256(await readFile(new URL(path, ' + JSON.stringify(pathToFileURL(path).href) + ')))';
    if (contents.split(sourceHash).length !== 2) throw new Error('frozen_v1_live_source_hash_seam_changed');
    return contents.replace('signal = new AbortController().signal, modelHost})',
      'signal = new AbortController().signal, modelHost, taskSet = liveToolTasks})')
      .replace('const tasks = liveToolTasks.filter(', 'const tasks = taskSet.filter(')
      .replace("'../../runtime/tool-exposure-policy.ts'];", "'../../runtime/tool-exposure-policy.ts', ...(taskSet === liveToolTasks ? [] : ['./paired-local-tasks.mjs'])];")
      .replace(sourceHash, `path === './paired-local-tasks.mjs' ? ${sourceHash} : ${JSON.stringify(frozenHashes)}[path]`);
  }
  if (path === resolve(root, 'evaluation/lib/tool-exposure/live-cli.mjs')) {
    return contents.replace("import {runLiveToolEvaluation} from './live-runner.mjs';",
      `import {runLiveToolEvaluation} from './live-runner.mjs';\nimport {pairedLocalTasks} from ${JSON.stringify(resolve(root, 'evaluation/lib/tool-exposure/paired-local-tasks.mjs'))};`)
      .replace("'--provider', '--model']", "'--provider', '--model', '--dataset']")
      .replace("if (!options['--output']) throw new Error('live_tool_output_required');",
        "if (!options['--output']) throw new Error('live_tool_output_required');\nif (options['--dataset'] !== undefined && options['--dataset'] !== 'paired-local') throw new Error('live_tool_dataset_invalid');")
      .replace("taskIds: options['--tasks']?.split(','),",
        "taskIds: options['--tasks']?.split(','), ...(options['--dataset'] === 'paired-local' ? {taskSet: pairedLocalTasks('tool_search')} : {}),");
  }
  return contents;
}

// Preserve the complete A–E experiment, including its V1 factories and dataset
// contracts. Current V2 behavior is checked by inventory, group E2E and live runs.
export async function loadFrozenV1Evaluation(path, root = process.cwd()) {
  root = resolve(root);
  const directory = await mkdtemp(join(tmpdir(), 'roc-frozen-v1-evaluation-'));
  try {
    await symlink(resolve(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
    const outfile = join(directory, 'evaluation.mjs');
    await build({stdin: {contents: `export * from './${path}';`, resolveDir: root},
      outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent',
      plugins: [frozenV1SourcePlugin({root, allSource: true, evaluation: true}),
        {name: 'frozen-v1-loader-module', setup(builder) {
          builder.onResolve({filter: /frozen-v1-source\.mjs$/}, args => ({path: args.path, external: true}));
        }}]});
    const api = await import(pathToFileURL(outfile).href);
    return {api, source: await readFile(outfile), dispose: () => rm(directory, {recursive: true, force: true})};
  } catch (error) { await rm(directory, {recursive: true, force: true}); throw error; }
}

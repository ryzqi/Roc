import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { hash, sha256 } from '../common.mjs';
import { repositoryRoot } from './runtime.mjs';
import { createRuntimeBenchmarkMessages } from './benchmark-runtime.mjs';

const entry = `
  export { createRuntimeToolCatalog } from './src/main/services/deep-agent/tools/runtime-catalog';
  export { createEffectiveToolPolicy } from './src/main/services/deep-agent/model-tool-exposure';
  export { orderModelToolList } from './src/main/services/deep-agent/tools/dynamic-menu';
  export { createToolDiscovery } from './src/main/services/deep-agent/tools/discovery';
  export { planDynamicTools } from './src/main/services/deep-agent/tools/planning';
  export { createToolRolePolicy, TOOL_ROLE_IDS } from './src/main/services/deep-agent/tools/roles';
`;

// Separate evaluation entry: do not change A's shared loader or replace any
// production implementation. Only a disposable build references node_modules;
// no package manager, dependency installation or environment repair runs here.
export async function loadProductionStrategyRuntime() {
  const directory = await mkdtemp(join(tmpdir(), 'roc-exposure-strategies-'));
  try {
    await symlink(join(repositoryRoot, 'node_modules'), join(directory, 'node_modules'), 'dir');
    const outfile = join(directory, 'strategies.mjs');
    await build({ stdin: { contents: entry, sourcefile: 'tool-exposure-production.ts',
      loader: 'ts', resolveDir: repositoryRoot }, outfile, bundle: true, packages: 'external',
    platform: 'node', format: 'esm', logLevel: 'silent' });
    const api = await import(pathToFileURL(outfile).href);
    const provenance = {
      evidenceClass: 'runtime-engineering', liveConnections: false,
      sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8' }).trim(),
      entry, bundleSha256: sha256(await readFile(outfile)),
      adapterSha256: sha256(await readFile(new URL('./benchmark-strategies.mjs', import.meta.url))),
      messageAdapterSha256: sha256(await readFile(new URL('./benchmark-runtime.mjs', import.meta.url))),
      dense: { status: 'unavailable', reason: 'not_configured' },
      boundary: 'C production discovery; D/E production model-menu policy over actual registered candidates. Final subagent registrations already apply roles for all strategies; E invokes the runtime role option again. No model, live tools or specialist delegation executed.'
    };
    return { api, provenance, dispose: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}

// Label-blind C query policy. D/E use production taskContext and clause splitting
// on the original message history. Histories never become execution observations.
export function createBenchmarkQuery(round) {
  const text = [...round.messages.map(message => [message.name, message.content].filter(Boolean).join(': ')),
    ...(Object.keys(round.context ?? {}).length ? [JSON.stringify(round.context)] : [])].join('\n');
  return { query: text.slice(-4096), truncated: text.length > 4096 };
}

/** CLI adapter and parent integration API. One catalog/discovery session per trial. */
export async function createStrategies({ environment, topK = 5 } = {}) {
  if (!environment?.provenance) throw new Error('benchmark_strategy_environment_required');
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 50) throw new Error('benchmark_strategy_top_k');
  const runtime = await loadProductionStrategyRuntime();
  const { api } = runtime;
  const configuration = { topK: { C: topK, D: 'production-default-per-clause', E: 'production-default-per-clause' },
    dense: 'not_configured', query: { C: 'conversation-and-scripted-context-tail-4096-v1',
      D: 'production dynamic-menu taskContext over original messages', E: 'same as D' },
    facts: 'no observeToolResult calls: scripted histories and handles are not runtime execution observations',
    explicitTaskToolIds: 'D/E derived inside production dynamic-menu; no expectation labels supplied',
    fallback: 'D/E production core navigation, compound clauses, failed-tool hints and replayed search selection',
    role: 'E uses the host agent name through the runtime policy role option; main scope is unchanged from D',
    candidateControl: 'A-E share actual registered, authorized candidates and schemas. Final role-restricted ToolNodes are never widened. D/E equality cannot measure the earlier inherited-to-role reduction.' };
  const provenance = { ...runtime.provenance, configuration, environmentHash: hash(environment.provenance) };
  const strategies = Object.fromEntries(['C', 'D', 'E'].map(strategy => [strategy, {
    version: `production-${strategy}:${hash({ provenance, strategy })}`,
    provenance,
    createTrial({ candidates, context }) {
      const policy = api.createEffectiveToolPolicy(context.manifest, context.scope, context.mode);
      const allowedNames = new Set(candidates.filter(tool => policy.allowedTools.has(tool.name)).map(tool => tool.name));
      const runtimeTools = candidates.map(tool => ({
        name: tool.name, description: tool.definition.function.description,
        schema: tool.definition.function.parameters, metadata: tool.runtimeMetadata
      }));
      const catalog = api.createRuntimeToolCatalog(context.manifest.tools, runtimeTools, allowedNames);
      const role = strategy === 'E' && context.scope === 'subagent' ? context.agent : null;
      if (role !== null && !api.TOOL_ROLE_IDS.includes(role)) {
        return { select: () => ({ status: 'unsupported', reason: `production_role_unsupported:${role}` }) };
      }
      const menuPolicy = strategy === 'C' ? null : api.createEffectiveToolPolicy(context.manifest, context.scope,
        context.mode, { allowedToolNames: [...allowedNames], ...(role === null ? {} : { role, roleCatalog: catalog }) });
      const rolePolicy = menuPolicy?.rolePolicy ?? null;
      if (role !== null && rolePolicy === null) throw new Error('benchmark_runtime_role_policy_missing');
      const allowedCanonicalIds = rolePolicy?.allowedCanonicalIds ?? catalog.descriptors.map(tool => tool.id);
      const discovery = api.createToolDiscovery();
      const byId = new Map(catalog.descriptors.map(tool => [tool.id, tool]));
      const authorized = new Set(allowedCanonicalIds);
      const boundCatalog = menuPolicy?.bindRuntimeTools(runtimeTools) ?? catalog;
      return {
        async select({ round }) {
          let visibleTools, selection;
          if (strategy === 'C') {
            const { query, truncated } = createBenchmarkQuery(round);
            const retrieval = await discovery.search(catalog, { allowedCanonicalIds,
              executionScope: context.scope, query, topK });
            visibleTools = retrieval.matches.map(match => byId.get(match.id)?.modelVisibleName);
            selection = { implementation: 'createToolDiscovery.search', query, queryTruncated: truncated,
              retrieval, discoverySummary: null, exposures: null, menuMode: 'retrieval-only' };
          } else {
            const messages = createRuntimeBenchmarkMessages(round);
            const selected = await menuPolicy.planModelTools(messages);
            const selectedCandidates = candidates.filter(tool => selected.has(tool.name));
            // Mirror the actual model-bound order, not Set insertion or retrieval rank.
            visibleTools = (selected.has('tool_search') ? api.orderModelToolList(selectedCandidates) : selectedCandidates)
              .map(tool => tool.name);
            for (const name of selected) if (!visibleTools.includes(name)) {
              throw new Error(`benchmark_production_selection_unregistered:${name}`);
            }
            selection = { implementation: 'createEffectiveToolPolicy.planModelTools',
              inputMessagesHash: hash(round.messages), separateContext: 'not injected into runtime message history',
              retrieval: null, discoverySummary: menuPolicy.describeDiscovery() ?? null,
              exposures: visibleTools.map(name => ({ name, ...menuPolicy.describeTool(name) })),
              menuMode: boundCatalog.descriptors.some(tool => tool.modelVisibleName === 'tool_search')
                ? 'production-dynamic-menu' : 'production-legacy-fallback' };
          }
          for (const name of visibleTools) {
            const descriptor = catalog.descriptors.find(tool => tool.modelVisibleName === name);
            if (!descriptor || !authorized.has(descriptor.id) || !allowedNames.has(name)) {
              throw new Error(`benchmark_production_selection_unauthorized:${name}`);
            }
          }
          return { visibleTools, evidence: {
            evidenceClass: 'runtime-engineering', ...selection,
            catalogVersion: boundCatalog.catalogVersion, sourceBundleSha256: provenance.bundleSha256,
            rolePolicy: rolePolicy === null ? { status: 'not_applied', reason: strategy === 'E' ? 'main_scope' : 'strategy_without_roles' }
              : { status: 'applied', ...rolePolicy },
            facts: { status: 'not_supplied', reason: configuration.facts },
            liveConnections: false
          } };
        },
        dispose: () => discovery.clearCache()
      };
    }
  }]));
  return { strategies, provenance, dispose: runtime.dispose };
}

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { hash, sha256 } from '../common.mjs';
import { loadInventoryRuntime, repositoryRoot } from './runtime.mjs';
import { generateToolInventory, registeredTools } from './inventory.mjs';
import { compileScenario, createMcpFixture, inventoryScenarios } from './fixtures.mjs';

export const taskRoot = new URL('../../tasks/tool-exposure/', import.meta.url);

// Reconstruct the supplied history for the real routing APIs. Merely replaying
// a ToolMessage never calls observeToolResult or manufactures runtime facts.
export function createRuntimeBenchmarkMessages(round) {
  return round.messages.map(message => {
    const common = { content: message.content, id: message.id,
      additional_kwargs: message.additional_kwargs ?? {} };
    if (message.role === 'user') return new HumanMessage(common);
    if (message.role === 'tool') return new ToolMessage({ ...common, name: message.name,
      tool_call_id: message.tool_call_id, status: message.status ?? 'success' });
    if (message.role === 'assistant') return new AIMessage({ ...common,
      tool_calls: (message.tool_calls ?? []).map(call => ({ id: call.id, type: 'tool_call',
        name: call.function.name, args: JSON.parse(call.function.arguments) })) });
    throw new Error(`benchmark_runtime_message_role:${message.role}`);
  });
}

export async function readFrozenBaseline() {
  const provenance = JSON.parse(await readFile(new URL('baseline/provenance.json', taskRoot), 'utf8'));
  if (provenance.sourceCommit !== 'a22511de0e6b4cfedd2b291b3ac634445677630d' ||
      provenance.sourcePath !== 'src/main/services/deep-agent/research-tool-routing.ts' ||
      provenance.snapshot !== 'pre-a-research-tool-routing.ts.txt' ||
      provenance.sourceGitBlob !== '340365a62cf3679afd7322f75d0a6bbebe222d5a' ||
      provenance.sourceSha256 !== 'e6679557edd17190e90ae70595318f6cfb3055d286fd6a21500e104090cae3b3') {
    throw new Error('benchmark_baseline_provenance');
  }
  const source = await readFile(new URL(`baseline/${provenance.snapshot}`, taskRoot));
  const gitBlob = createHash('sha1').update(`blob ${source.length}\0`).update(source).digest('hex');
  if (sha256(source) !== provenance.sourceSha256 || gitBlob !== provenance.sourceGitBlob) {
    throw new Error('benchmark_baseline_integrity');
  }
  return { provenance, source };
}

// Compile the exact archived source, with its original imports. The .txt extension
// deliberately keeps this historical TypeScript out of the project's typecheck.
export async function loadFrozenRegexStrategy() {
  const { provenance, source } = await readFrozenBaseline();
  const directory = await mkdtemp(join(tmpdir(), 'roc-frozen-router-'));
  try {
    await symlink(join(repositoryRoot, 'node_modules'), join(directory, 'node_modules'), 'dir');
    const outfile = join(directory, 'baseline.mjs');
    await build({ stdin: { contents: source.toString('utf8'), loader: 'ts',
      sourcefile: provenance.sourcePath, resolveDir: repositoryRoot },
    outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent' });
    const { createResearchToolRouter } = await import(pathToFileURL(outfile).href);
    return {
      version: provenance.sourceSha256, provenance,
      select({ round, candidates, context }) {
        const router = context.scope === 'main' && context.mode === 'run'
          ? createResearchToolRouter(context.manifest) : undefined;
        const messages = createRuntimeBenchmarkMessages(round);
        const selected = router?.(messages);
        return { visibleTools: candidates.filter(tool => selected === undefined || selected.has(tool.name)).map(tool => tool.name),
          evidence: { sourceSha256: provenance.sourceSha256, fallbackToFull: selected === undefined } };
      },
      dispose: () => rm(directory, { recursive: true, force: true })
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

// The generated task schema describes the actual child roles, even within one
// manifest. Every other tool must have a single stable registered definition.
export function captureRuntimeImplementations(implementations, tools, api) {
  for (const tool of tools) {
    const inputSchema = api.normalizeToolSchema(tool.schema);
    if (inputSchema === undefined) throw new Error(`benchmark_runtime_schema_missing:${tool.name}`);
    const record = { name: tool.name, schemaHash: api.hashToolInput(inputSchema),
      description: tool.description, inputSchema,
      // Preserve factory metadata consumed by the production catalog, including
      // the bound MCP contract. Never derive metadata from benchmark labels.
      runtimeMetadata: structuredClone(Object.fromEntries([
        'mcpContract', 'modelMetadataSource', 'toolCatalog', 'outputSchema'
      ].flatMap(key => tool.metadata?.[key] === undefined ? [] : [[key, tool.metadata[key]]]))) };
    const versions = implementations.get(tool.name) ?? new Map();
    if (tool.name !== 'task' && versions.size && !versions.has(record.schemaHash)) {
      throw new Error(`benchmark_runtime_schema_drift:${tool.name}`);
    }
    const previous = versions.get(record.schemaHash);
    if (previous && hash(previous) !== hash(record)) throw new Error(`benchmark_runtime_definition_drift:${tool.name}`);
    versions.set(record.schemaHash, record);
    implementations.set(tool.name, versions);
  }
}

// Reuse A's actual factory/ToolNode inspection, capturing descriptions without
// building a second registry, tool assembly path, or usage ledger.
export async function createBenchmarkEnvironment() {
  const runtime = await loadInventoryRuntime();
  try {
    const implementations = new Map();
    const inventory = await generateToolInventory({ ...runtime.api, buildDeepAgent(input) {
      const result = runtime.api.buildDeepAgent(input);
      captureRuntimeImplementations(implementations, registeredTools(result.agent), runtime.api);
      return result;
    } });
    const definitions = [...implementations.values()].flatMap(versions => [...versions.values()])
      .sort((a, b) => a.name.localeCompare(b.name) || a.schemaHash.localeCompare(b.schemaHash));
    const schemaVersions = inventory.catalog.flatMap(entry => (entry.schemaVariants ?? [entry]).map(schema => {
      const implementation = implementations.get(entry.name)?.get(schema.schemaHash);
      const registered = inventory.scenarios.some(scenario => scenario.agents.some(agent => agent.tools.some(tool =>
        tool.name === entry.name && tool.registered && tool.schemaHash === schema.schemaHash)));
      if ((registered && !implementation) || runtime.api.hashToolInput(schema.inputSchema) !== schema.schemaHash ||
          (implementation && hash(schema.inputSchema) !== hash(implementation.inputSchema))) {
        throw new Error(`benchmark_runtime_schema_missing:${entry.name}:${schema.schemaHash}`);
      }
      return { name: entry.name, schemaHash: schema.schemaHash, inputSchema: schema.inputSchema,
        registered, definitionHash: implementation ? hash(implementation) : null };
    })).sort((a, b) => a.name.localeCompare(b.name) || a.schemaHash.localeCompare(b.schemaHash));
    const mcp = createMcpFixture(runtime.api);
    const scenarios = inventoryScenarios(runtime.api.chatRunModeSchema.options);
    const manifests = new Map(inventory.scenarios.map(scenario => {
      const manifest = compileScenario(runtime.api, scenarios.find(item => item.id === scenario.id), mcp);
      if (manifest.manifestHash !== scenario.manifestHash) throw new Error('benchmark_manifest_drift');
      return [scenario.id, manifest];
    }));
    const planBlocked = new Set(runtime.api.PLAN_MODE_BLOCKED_TOOL_NAMES);
    const provenance = {
      evidenceClass: 'runtime-engineering', sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'],
        { cwd: repositoryRoot, encoding: 'utf8' }).trim(),
      inventoryHash: hash(inventory), implementationHash: hash(definitions), schemaVersions,
      packageVersions: inventory.provenance.packageVersions,
      fixtureSource: inventory.provenance.fixtureSource, liveConnections: false,
      unsupported: inventory.coverage.unsupported,
      schemaBytesMeaning: 'UTF-8 JSON bytes of function definitions including actual descriptions and normalized input schemas; not tokens'
    };
    return {
      provenance, inventory,
      getContext(task) {
        const scenario = inventory.scenarios.find(item => item.id === task.scenario);
        const agent = scenario?.agents.find(item => item.name === task.agent);
        if (!agent) throw new Error(`benchmark_scenario_or_agent_unsupported:${task.scenario}:${task.agent}`);
        const manifest = manifests.get(scenario.id);
        const excluded = [], candidates = [];
        for (const state of agent.tools) {
          const reason = !state.authorized ? 'not_authorized' : !state.registered ? 'not_registered'
            : scenario.runtimeMode === 'plan' && planBlocked.has(state.name) ? 'plan_blocked' : null;
          if (reason) { excluded.push({ name: state.name, reason }); continue; }
          const implementation = implementations.get(state.name)?.get(state.schemaHash);
          const entry = inventory.catalog.find(tool => tool.name === state.name);
          const schema = (entry?.schemaVariants ?? (entry ? [entry] : [])).find(version => version.schemaHash === state.schemaHash);
          if (!implementation || !schema || hash(schema.inputSchema) !== hash(implementation.inputSchema)) {
            throw new Error(`benchmark_runtime_schema_missing:${state.name}`);
          }
          const contract = manifest.tools.find(tool => tool.modelVisibleName === state.name);
          candidates.push({ name: state.name, schemaHash: state.schemaHash, contract,
            runtimeMetadata: implementation.runtimeMetadata,
            definition: { type: 'function', function: { name: state.name,
              description: implementation.description, parameters: implementation.inputSchema } } });
        }
        return { candidates, context: { manifest, manifestHash: manifest.manifestHash,
          scope: agent.scope, mode: scenario.runtimeMode, agent: agent.name,
          filesystemPermissions: agent.filesystemPermissions ?? [], excluded, mcp: scenario.mcp,
          skippedCapabilities: scenario.skippedCapabilities } };
      },
      dispose: runtime.dispose
    };
  } catch (error) { await runtime.dispose(); throw error; }
}

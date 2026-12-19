import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { hash, sha256 } from '../common.mjs';
import { repositoryRoot } from './runtime.mjs';
import {loadFrozenV1Evaluation, frozenV1Commit} from './frozen-v1-source.mjs';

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

// task roles and select_tools groups vary with the actual bound scope/authority.
// Keep every observed schema version; all other definitions must stay stable.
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
    if (!['task', 'select_tools'].includes(tool.name) && versions.size && !versions.has(record.schemaHash)) {
      throw new Error(`benchmark_runtime_schema_drift:${tool.name}`);
    }
    const previous = versions.get(record.schemaHash);
    if (previous && hash(previous) !== hash(record)) throw new Error(`benchmark_runtime_definition_drift:${tool.name}`);
    versions.set(record.schemaHash, record);
    implementations.set(tool.name, versions);
  }
}

// The original A–E corpus is a historical V1 experiment, not V2 acceptance.
export async function createBenchmarkEnvironment() {
  const module = await loadFrozenV1Evaluation('evaluation/lib/tool-exposure/benchmark-runtime.mjs', repositoryRoot);
  try {
    const environment = await module.api.createBenchmarkEnvironment();
    environment.provenance.frozenV1Commit = frozenV1Commit;
    environment.provenance.boundary = 'Historical V1 A–E factories and tool contracts, loaded from Git; never shipped as a runtime fallback.';
    const dispose = environment.dispose;
    environment.dispose = async () => { try { await dispose(); } finally { await module.dispose(); } };
    return environment;
  } catch (error) { await module.dispose(); throw error; }
}

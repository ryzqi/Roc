import {repositoryRoot} from './runtime.mjs';
import {loadFrozenV1Evaluation, frozenV1Commit} from './frozen-v1-source.mjs';

const sourcePath = 'evaluation/lib/tool-exposure/benchmark-strategies.mjs';

// A–E use only frozen V1 selectors. The active task matrix is a supported-mode
// subset; never compare these labels against the current registry or schemas.
export async function loadProductionStrategyRuntime() {
  const module = await loadFrozenV1Evaluation(sourcePath, repositoryRoot);
  try {
    const runtime = await module.api.loadProductionStrategyRuntime();
    runtime.provenance.frozenV1Commit = frozenV1Commit;
    runtime.provenance.boundary = 'Historical V1 C/D/E policies and factories loaded from Git; no V2 quality claim or production fallback.';
    const dispose = runtime.dispose;
    runtime.dispose = async () => { try { await dispose(); } finally { await module.dispose(); } };
    return runtime;
  } catch (error) { await module.dispose(); throw error; }
}

export function createBenchmarkQuery(round) {
  const text = [...round.messages.map(message => [message.name, message.content].filter(Boolean).join(': ')),
    ...(Object.keys(round.context ?? {}).length ? [JSON.stringify(round.context)] : [])].join('\n');
  return {query: text.slice(-4096), truncated: text.length > 4096};
}

export async function createStrategies({environment, topK = 5} = {}) {
  if (!environment?.provenance) throw new Error('benchmark_strategy_environment_required');
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 50) throw new Error('benchmark_strategy_top_k');
  const module = await loadFrozenV1Evaluation(sourcePath, repositoryRoot);
  try {
    const adapter = await module.api.createStrategies({environment, topK});
    adapter.provenance.frozenV1Commit = frozenV1Commit;
    adapter.provenance.boundary = 'Historical V1 A–E engineering comparison only; V2 is measured by current inventory, fixed-group E2E and real application runs.';
    const dispose = adapter.dispose;
    adapter.dispose = async () => { try { await dispose(); } finally { await module.dispose(); } };
    return adapter;
  } catch (error) { await module.dispose(); throw error; }
}

import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {loadFrozenV1Evaluation, frozenV1Commit} from './frozen-v1-source.mjs';

// 仅供评价：保留实际加载的历史代码，不借用 V2 工厂或提升证据等级。
export async function runFrozenV1CLI({entry, method, scope, args = process.argv.slice(2)}) {
  const outputIndex = args.indexOf('--output');
  let loaded;
  try {
    if (outputIndex < 0 || !args[outputIndex + 1]) throw new Error('frozen_v1_output_required');
    const output = resolve(args[outputIndex + 1]);
    loaded = await loadFrozenV1Evaluation(entry);
    const sourceSha256 = createHash('sha256').update(loaded.source).digest('hex');
    await writeFile(`${output}.frozen-v1.mjs`, loaded.source, {flag: 'wx', mode: 0o600});
    const datasetIndex = args.indexOf('--dataset');
    const provenance = {sourceCommit: frozenV1Commit, sourceSha256, scope};
    if (datasetIndex >= 0) {
      const dataset = await readFile(new URL('./paired-local-tasks.mjs', import.meta.url));
      await writeFile(`${output}.paired-local-tasks.mjs`, dataset, {flag: 'wx', mode: 0o600});
      provenance.dataset = args[datasetIndex + 1];
      provenance.datasetSha256 = createHash('sha256').update(dataset).digest('hex');
    }
    await writeFile(`${output}.frozen-v1.json`, JSON.stringify(provenance, null, 2) + '\n', {flag: 'wx', mode: 0o600});
    // 原 CLI 负责模型选择、取消和结果校验；不增加预算，不覆写已有产物。
    const result = await loaded.api[method](args);
    process.stdout.write(JSON.stringify({...result, frozenV1Commit, sourceSha256}, null, 2) + '\n');
    if (method === 'runLiveCLI' && result.trials.some(trial => !trial.originVerified || trial.outcome !== 'verified' || trial.runtime !== 'verified')) process.exitCode = 1;
  } catch {
    process.stderr.write('frozen_v1_run_incomplete: inspect retained evidence; no acceptance claim\n');
    process.exitCode = 1;
  } finally {await loaded?.dispose();}
}

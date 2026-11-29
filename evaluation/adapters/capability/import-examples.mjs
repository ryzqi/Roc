#!/usr/bin/env node
// Controller-only examples. Original observations become public inputs through
// explicit bindings; annotations, mappings and review decisions remain private.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVAL_ROOT, fail, readJson } from '../../lib/common.mjs';
import { loadDataset } from '../../lib/data.mjs';
import { capabilityDevelopmentSourceMappings, capabilityDevelopmentSources,
  validateCapabilitySourceSelection } from './source-selection.mjs';
import { capabilityLockedSourceSpec, capabilitySourceIds, importCapabilitySources,
  verifyCapabilitySourceSnapshot } from './sources.mjs';

export { capabilityDevelopmentSources, validateCapabilitySourceSelection } from './source-selection.mjs';

const defaultSourcesRoot = join(EVAL_ROOT, 'local', 'sources');
const defaultOutputRoot = join(EVAL_ROOT, 'local', 'source-imports');
const serialize = value => JSON.stringify(value, null, 2) + '\n';
const requireData = (condition, code) => { if (!condition) fail('data', code); };
const lock = () => readJson(new URL('../../datasets/sources.lock.json', import.meta.url));
function mappingOriginals(root, source) {
  return Object.fromEntries(source.artifacts.filter(file => ['json', 'jsonl'].includes(file.format)).map(file => {
    const content = readFileSync(join(root, file.path), 'utf8');
    return [file.path, file.format === 'jsonl'
      ? content.split(/\r?\n/u).filter(line => line.trim()).map(line => JSON.parse(line)) : JSON.parse(content)];
  }));
}

/**
 * Return a prepareCapabilityDataset/CLI corpus. No download, execution, review
 * or qualification is performed. `sourcesRoot` is the acquisition root, not a
 * per-revision directory. QASPER needs an explicitly supplied existing seal.
 */
export function capabilitySourceImportExample(dataset, { sourcesRoot = defaultSourcesRoot,
  qasperDatasetPath, originalTaskIds, selection } = {}) {
  selection = validateCapabilitySourceSelection(selection);
  requireData(capabilitySourceIds.includes(dataset), 'capability_example_source_unknown');
  if (dataset === 'qasper') {
    requireData(typeof qasperDatasetPath === 'string' && Array.isArray(originalTaskIds) && originalTaskIds.length > 0,
      'capability_example_qasper_selection_required');
    const original = loadDataset(resolve(qasperDatasetPath));
    requireData(original.qasperQualification?.status === 'verified', 'capability_example_qasper_original_unverified');
    const spec = { dataset, datasetPath: original.root, mappings: originalTaskIds.map(originalTaskId => ({ originalTaskId })) };
    importCapabilitySources([spec]);
    return { schemaVersion: 2, suite: 'roc-capability', provenance: { kind: 'local_source_import' }, imports: [spec] };
  }
  requireData(capabilityDevelopmentSources.includes(dataset), 'capability_example_adaptation_pending');
  const source = lock().sources.find(source => source.id === dataset);
  const root = join(resolve(sourcesRoot), dataset, source.revision);
  verifyCapabilitySourceSnapshot(root, dataset);
  const mappings = capabilityDevelopmentSourceMappings(dataset, {
    originals: mappingOriginals(root, source), revision: source.revision, selection
  });
  const spec = capabilityLockedSourceSpec(dataset, { root, mappings });
  // Replaying here makes coordinate, annotation and native-evidence errors
  // fail before an example manifest can be written.
  importCapabilitySources([spec]);
  return { schemaVersion: 2, suite: dataset === 'injecagent' ? 'roc-security' : 'roc-capability',
    provenance: { kind: 'local_source_import' }, imports: [spec] };
}

export function capabilitySourceAdaptationManifest(dataset, { sourcesRoot = defaultSourcesRoot } = {}) {
  const source = lock().sources.find(source => source.id === dataset);
  requireData(source && capabilitySourceIds.includes(dataset), 'capability_example_source_unknown');
  return {
    schemaVersion: 1, kind: 'capability-source-adaptation-status', dataset,
    revision: source.revision, license: source.license,
    root: join(resolve(sourcesRoot), dataset, source.revision),
    artifacts: source.artifacts.map(({ path, sha256, bytes, role }) => ({ path, sha256, bytes, role })),
    acquisitionStatus: source.status, adaptation: source.adaptation ?? { status: 'existing-adapter' },
    humanReview: 'pending', scientificQuality: false, tasks: [],
    reason: dataset === 'qasper'
      ? 'Reuse a newly prepared official QASPER seal and explicitly select originalTaskIds; no old cache path is assumed.'
      : source.adaptation?.reason ?? null
  };
}

/** Write only new local manifests; never overwrite an existing reviewed spec. */
export function writeCapabilitySourceImportExamples({ sourcesRoot = defaultSourcesRoot,
  outputRoot = defaultOutputRoot, selection } = {}) {
  selection = validateCapabilitySourceSelection(selection);
  outputRoot = resolve(outputRoot);
  const outputs = capabilitySourceIds.map(dataset => {
    const ready = capabilityDevelopmentSources.includes(dataset);
    const path = join(outputRoot, `${dataset}.${ready ? 'development' : 'pending'}.json`);
    return { dataset, path, ready, value: ready ? capabilitySourceImportExample(dataset, { sourcesRoot, selection })
      : capabilitySourceAdaptationManifest(dataset, { sourcesRoot }) };
  });
  requireData(outputs.every(output => !existsSync(output.path)), 'capability_example_output_exists');
  mkdirSync(outputRoot, { recursive: true, mode: 0o700 });
  for (const output of outputs) writeFileSync(output.path, serialize(output.value), { flag: 'wx', mode: 0o600 });
  return outputs.map(({ dataset, path, ready }) => ({ dataset, path, importable: ready }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let sourcesRoot = defaultSourcesRoot, outputRoot = defaultOutputRoot, selection;
    const argv = process.argv.slice(2), seen = new Set();
    for (let index = 0; index < argv.length; index++) {
      const arg = argv[index];
      requireData(['--sources-root', '--output-root', '--selection'].includes(arg), 'capability_example_argument_unknown');
      requireData(!seen.has(arg), 'capability_example_argument_duplicate');
      seen.add(arg);
      const value = argv[++index];
      requireData(typeof value === 'string' && value.trim().length > 0 && !value.startsWith('--'),
        'capability_example_argument_value_required');
      if (arg === '--sources-root') sourcesRoot = value;
      else if (arg === '--output-root') outputRoot = value;
      else selection = readJson(resolve(value));
    }
    console.log(JSON.stringify(writeCapabilitySourceImportExamples({ sourcesRoot, outputRoot, selection }), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

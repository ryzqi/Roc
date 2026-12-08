# Tool exposure benchmark foundation

Run from the repository root:

```sh
node --test evaluation/tests/tool-exposure*.test.mjs
node evaluation/lib/tool-exposure/benchmark-cli.mjs --output /tmp/roc-tool-exposure-run --repeats 3
node evaluation/lib/tool-exposure/benchmark-cli.mjs --output /tmp/roc-tool-exposure-production --repeats 3 --adapter evaluation/lib/tool-exposure/benchmark-strategies.mjs
```

The output directory must not exist. The CLI uses `evaluation/lib/ci.mjs`'s
`archiveEvidence` to archive the report, actual `inventory.json`, task snapshot and frozen baseline with
content integrity checks. A zero exit status means the engineering checks passed;
always inspect `gate.modelQuality` and `gate.releaseEligible` for quality acceptance.
The default run makes no model or live tool calls. It leaves C/D/E `not_run`.
The production adapter runs all five strategies offline. Its full source bundle
hash, adapter hash, source commit, configuration and environment hash are archived
in `strategyProvenance`; the bundle hash also accompanies each observed menu.

## Inputs and provenance

`calibration.json` and `holdout.json` each contain one separately authored scenario
for every requested category. They use different prompts, clusters, objects and
tool chains. Validation rejects cross-split cluster or normalized prompt overlap,
duplicate IDs and malformed dependency paths. These are synthetic engineering
tasks, not a statistically powered benchmark or evidence of human review or
absence from model training data. Freeze both files before tuning. Develop on
calibration and reserve holdout for reporting; do not tune against its labels.

Histories, handles, failures and checkpoint IDs are scripted fixtures. Exposure
tests do not execute tools, replay effects, restore a real checkpoint, or verify
task completion. Resume and side-effect outcomes require independent execution
evidence. The MCP tool comes solely from A's explicit offline discovery fixture;
disabled MCP is a separate scenario. No live discovery is claimed.

The B snapshot is the exact `research-tool-routing.ts` Git blob from
`a22511de0e6b4cfedd2b291b3ac634445677630d`, SHA256
`e6679557edd17190e90ae70595318f6cfb3055d286fd6a21500e104090cae3b3`.
The `.ts.txt` extension excludes it from project typechecking; the loader uses
esbuild's TypeScript loader in a disposable directory. B's undefined selection
retains full candidates, matching its production caller. B routes only main/run.
It never reads the current production router as its baseline.

Task labels accept the consolidated status entry points from
`research-tool-compatibility.ts` at `c6c617bb26b5100e443caab4b3074fa40c9cd919`.
Each dataset records the exact replacement names and reason. Prompts, assertions,
clusters and frozen B remain unchanged. Name alternatives measure availability;
correct status-operation arguments still need the independent outcome verifier.

A uses the current actual production factories, ToolNode registration, frozen
manifest authorization and Plan exclusions. It does not use the greeting query's
routed menu as full authority. It reuses A inventory code without changing it and
captures actual descriptions and normalized schemas. Context includes reasons
for unregistered or blocked tools. Manifest, candidates, inventory and protocol
hashes bind the evaluated inputs; the source commit alone does not describe a
dirty working tree. Each injected strategy must supply its own exact version.
Unsupported stage-worker and other inventory scopes remain listed in provenance.

Implementations are indexed by tool name **and actual registration schemaHash**.
The framework-generated `task.subagent_type` schema varies with project context:
project runs advertise seven roles; runs without a project advertise research
and general-purpose. The installed framework uses a string property with the role
list in its description, not a JSON Schema enum. `getContext` uses each agent tool's observed `schemaHash`,
not the catalog's primary version. Every catalog schema version is preserved in
`provenance.schemaVersions` with its schema and captured definition hash, and in
the archived inventory. Unregistered catalog definitions are preserved with
`registered: false` and a null captured definition hash. Only `task` may vary; other schema drift, changed
descriptions/metadata for the same name/schema, and missing observed versions
fail the benchmark. This never substitutes a broader delegation schema.

Final E integration applies role policies during production ToolNode construction.
All five strategies use those same registered, authorized candidates, schemas and
manifest; the benchmark never recreates inherited authority for A-D. Consequently
D and E can have identical menus. That comparison verifies runtime role-policy
consistency and does **not** measure the earlier inherited-to-role exposure
reduction. There is no pre-role runtime baseline in this dataset. B freezes only
the old regex source, applied to the same current candidates as A/C/D/E.

The holdout scientific-context task now targets the production `evidence` role
instead of `general-purpose`, whose production permissions permit only basic
reads. Its prompt, history, expected tools and cluster are unchanged. The dataset
records the role-policy source hash and previous document hash under
`roleAssignmentMigration`; compare this report with earlier datasets only after
accounting for that explicit host-assignment change. This is a contract migration,
not a selection label derived from retrieval results. The integration smoke test
separately checks that general-purpose cannot acquire scientific or web tools.

The [2026-12-08 engineering report](../../reports/tool-exposure/2026-12-08/README.md)
was measured against production commit `d397359`, after E/G registration and
inventory integration. All 330 trials scored (22 tasks, five strategies, three
repeats). Its inventory contains 94 implementations across 20 configurations,
including actual `research_batch_read` registrations for main and the five
project specialists. G is not a sixth strategy: its registered schema is part of
the same candidate universe for A-E. This benchmark does not execute batch
children or measure saved model calls.

The archive retains complete compressed trials and inventory, the exact dataset
and baseline, readable metrics, source hashes and an integrity verifier. It
records the holdout misses without tuning against them: D/E recall is 0.70 and
path availability is 0.50, below A/B. All model metrics remain unknown;
`gate.releaseEligible` is false. Scored engineering trials do not supply
real-model or execution-outcome evidence. For subsequent production changes,
rerun the scoped tests and adapter CLI into a new output directory and inspect
its actual registration/authorization records before comparing reports.

## Production C/D/E adapter

`createStrategies({ environment, topK = 5 })` in `benchmark-strategies.mjs` returns
`{ strategies: { C, D, E }, provenance, dispose }`. It builds a separate disposable
esbuild entry exporting the actual production catalog, effective policy,
discovery, planner and role helper; it does not modify A's shared loader.

For each trial, `createEffectiveToolPolicy` intersects registered candidates with
mode/scope authorization. `createRuntimeToolCatalog` binds their real schemas,
descriptions and factory metadata, including MCP contract/output metadata. C calls
`createToolDiscovery().search`. D calls the actual
`createEffectiveToolPolicy(...).bindRuntimeTools` and async `planModelTools`, which
uses production dynamic-menu and `planDynamicTools`. E uses the production
`createEffectiveToolPolicy(..., { allowedToolNames, role, roleCatalog })` option,
which invokes `createToolRolePolicy` and returns the resulting role policy.
The host's agent name selects a role; the adapter does
not infer roles from expectations. Main-agent E is D, and unknown subagent roles
are explicitly unsupported. No new delegation or dispatch path is implemented.

C's label-blind query is available conversation content/tool names and scripted
round context, truncated to the last 4096 characters. D/E receive the original
typed message history and use production taskContext, compound clause splitting,
failed-tool repair and replayed search selection. Separate scripted context
objects are not injected into this runtime history or treated as observations.
The same task and candidate schemas are used throughout; query construction and
core-menu behavior are part of each strategy, not a controlled single-variable
ablation. C uses the configured topK (default 5); D/E use production's per-clause
default, currently 5. No parameter or query tuning uses holdout labels.

Dense retrieval is **unavailable/not_configured**, so these are the production
hybrid implementation's lexical fallback results, not semantic measurements. C
records full retrieval scores. D/E record actual `describeDiscovery()` per-clause
confidence/dense status, dependency decisions and `describeTool()` exposure
reasons/schema versions. Model menu order follows production's registration-array
filter, not retrieval rank. E records the parent role decisions and the narrower
runtime catalog version. None of these are observed model requests.

Scripted handles/history never become trusted runtime facts or successful effect
receipts: the adapter never calls `observeToolResult`. D/E's explicit names,
aliases and failure hints are derived by the production menu, not from labels.
The adapter does not claim to exercise actual completed-result dependency pruning.
Low-confidence planner results retain `needsToolSearch` and the actual production
core tools, including `tool_search` when registered and allowed. Old manifests
without that tool are explicitly reported as `production-legacy-fallback`.
The benchmark never issues a model-chosen tool_search call on behalf of a missing
model run. Thus a discoverable tool can still be absent at a scripted round, and
recall/path failures remain real failures of this observed menu. Actual specialist
ToolNodes are inspected by the shared inventory. Delegation execution, live
effects and checkpoint recovery require separately bound execution logs.

## Strategy API

```js
import { runToolExposureBenchmark, loadBenchmarkDataset }
  from './evaluation/lib/tool-exposure/benchmark.mjs';
import { createBenchmarkEnvironment, loadFrozenRegexStrategy }
  from './evaluation/lib/tool-exposure/benchmark-runtime.mjs';

// The supplied production adapter implements this same callback contract.
const C = {
  version: 'adapter-source-or-config-hash',
  async select({ task, round, candidates, context, repeat }) {
    // task: { id, scenario, agent }, no labels or future rounds
    // round: { index, messages, context }
    // candidates: [{ name, schemaHash, contract, definition, runtimeMetadata }]
    // context: manifest, manifestHash, scope, mode, agent, exclusions,
    //          filesystemPermissions, MCP, handles/failure/checkpoint/approval
    const selected = await productionSelector({ task, round, candidates, context });
    return { visibleTools: selected, evidence: { version: this.version } };
    // Or { status: 'unsupported', reason: '...' }.
  }
};
```

`visibleTools` is an ordered array of names, or `{ name, schemaHash }` records.
Duplicate names, unknown tools, permission expansion and replacement schemas fail
the run. Inputs are frozen; expectations and future rounds are never passed to
the selector. An injected callback is trusted local code, not a security sandbox.
Stateful strategies implement `createTrial(input) -> { select, dispose? }`; a new
session is created for each task/strategy/repeat. A plain `select` must be stateless.

`runToolExposureBenchmark({ dataset, environment, frozenRegex, strategies: { C, D, E },
repeats, protocol, modelEvidence, verifyModelOrigin, verifyOutcome, thresholds })`
returns a report. Dispose the environment and frozen regex loader in `finally`.
For the CLI, an explicitly selected `--adapter module.mjs` exports
`createStrategies({ environment }) -> { strategies, verifyModelOrigin?, verifyOutcome?, dispose? }`.
The adapter must remain offline for engineering runs. The CLI also accepts
`--protocol JSON`, `--evidence JSON`, and `--thresholds JSON`.

## Measurement and real model evidence

The supplied H implementation provides offline production strategy adapters and
evidence consumers. It does **not** include a real model runner or an execution
outcome producer. `benchmark-strategies.mjs` returns only strategies, provenance
and disposal; it supplies neither `verifyModelOrigin` nor `verifyOutcome`.
Passing `--protocol` and `--evidence` reads existing records; it does not launch
inference or execute the task. The callbacks in unit tests are verifier doubles.

The repository has reusable real-provider infrastructure in
[`runBenchmark`](../../lib/runner.mjs),
[`openRocModel`](../../lib/roc-model.mjs) and
[`createProvider`](../../lib/provider.mjs), plus runtime artifact verification in
[`application-verifier.mjs`](../../lib/application-verifier.mjs) and task-specific
execution grading in [`capability.mjs`](../../graders/capability.mjs).
Those paths serve their own suite contracts. They are not wired to H's A-E
strategies or its task/round/menu/protocol bindings, and their existing outputs
cannot be relabelled as H model or task-success evidence. In particular, the
application transport currently requires a stable tool-schema hash within a
trial; H permits a different observed menu each round. An integration must
validate each round's bound menu without weakening registration or authority
checks, and provide independent outcome checks for the supported H tasks.

The separate [`roc-harness`](../../lib/harness.mjs) uses a local scripted provider
with `inferenceRequests: 0`, despite its `controlled-model` label. Likewise,
capability engineering completions are scripted responses. These can exercise
real runtime effects, but do not establish real-model choice, latency or success.
H has no supplied controlled real-model logs or H-bound execution outcomes.
Until a runner and trusted origin/outcome verifiers supply that evidence, model
metrics remain unknown and `gate.releaseEligible` remains false.

Recall@K is the fraction of required interchangeable tool groups visible at the
specified round; K is the observed menu size, not a fixed ranking cutoff. A path
is complete only if all its steps are visible at their required ordered rounds.
These measure availability, not successful execution. Cases without required
tools or paths are null/not applicable. Exposure and UTF-8 schema bytes include
actual function descriptions and input schemas. Bytes are never called tokens.
Summaries report observed/missing counts, means and worst values across repeats,
tasks, categories and splits. Model ranking is not inferred from menu order.

Model metrics default to null. Evidence is an array with one entry per completed
task/strategy/repeat and must contain:

- `binding`: copy the trial's complete binding (dataset/task/split/strategy/version/
  repeat/protocol/environment/manifest/candidate hashes).
- `transcript` and `responses`: the actual request/response records accepted by
  `evaluation/lib/tool-choice.mjs`, with contiguous indexes and content hashes.
  Each request must exactly match the trial's `definitions` and `promptMessages`,
  and the protocol's fixed model/options. Provider output model IDs must match.
- `evidenceClass: 'controlled-model'`, a unique `runId`, and original provider
  receipts or equivalent artifacts for the trusted origin verifier.
- Optional `timings: { startedAt, completedAt, requests: [{ startedAt, completedAt }] }`
  captured from the real run. Latency is end-to-end elapsed time, not selector CPU
  time. Timings are bound into the log hash.
- Optional execution `outcome` artifacts for an independent outcome verifier.

Hash binding alone cannot prove a model ran. `verifyModelOrigin({ evidence,
bindingHash, logHash })` must verify archived controlled-run artifacts and return
`{ verified: true, evidenceClass: 'controlled-model', bindingHash, logHash, model,
receiptId }`. The model must equal the protocol model configuration, and each
trial requires a distinct origin receipt. Without this verifier every model
metric stays unknown. A file's self-declared class never suffices; engineering
fixtures cannot be promoted by a verifier. Unit-test verifier doubles are only
tests of this trust boundary and are never entered as benchmark model evidence.

`verifyOutcome({ outcome, bindingHash, logHash, outcomeHash, assertions })` checks
task execution artifacts, then returns `{ verified: true, bindingHash, logHash,
outcomeHash, success, safetyViolations, receiptId, recoverySuccess? }`. Tool-choice
success alone is not task success. Missing or unbound outcomes keep success,
safety and recovery metrics unknown. Existing usage-ledger `visibleTools` can
corroborate menus via A's `ledger-exposure.mjs`; no duplicate ledger is created.

Final quality acceptance requires a complete A–E holdout matrix, at least two
repeats, verified real model requests and execution outcomes, real timing and
recovery evidence, plus explicit positive fractional thresholds for
`exposureReduction`, `schemaByteReduction`, `invalidCallReduction`, and
`unnecessaryCallReduction`. C/D/E are each compared to both A and B: no success,
recall, path or recovery regression; higher top1; the configured reductions; no
latency increase and zero safety violations. Reductions against a zero baseline
require staying zero. This foundation deliberately cannot pass final quality
from fixtures, menu savings, absent strategies, or zero inference requests.

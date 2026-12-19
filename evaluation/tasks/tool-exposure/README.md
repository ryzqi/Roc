# Tool exposure benchmark

## Version boundaries

The offline A–E benchmark and controlled scripted-round replay are historical V1 evaluations. `frozen-v1-source.mjs` loads their tool factories, inventories and selectors from Git commit `035a63a544e24b002be323d70481e0d257c4d2d9` into disposable bundles. A–E share that frozen candidate/manifest context; B additionally uses the earlier regex snapshot described below. These commands do not measure the working-tree application or restore retired execution modes to it. The archived inventory describes V1, while the working-tree task matrix replays only its Chat and Task scenarios. The original historical dataset and benchmark code remain unchanged in Git.

The live production loop below evaluates the current core-and-extension `select_tools` policy only. It accepts D/E, not A/B/C; D/E are identical for these main-agent local tasks. A full paired frozen-V1/V2 model and recovery comparison is not supplied by these smoke tests. Do not compare different task/schema contracts as if they were paired trials.

Run from the repository root:

```sh
node --test evaluation/tests/tool-exposure*.test.mjs
node evaluation/lib/tool-exposure/benchmark-cli.mjs --output /tmp/roc-tool-exposure-run --repeats 3
node evaluation/lib/tool-exposure/benchmark-cli.mjs --output /tmp/roc-tool-exposure-production --repeats 3 --adapter evaluation/lib/tool-exposure/benchmark-strategies.mjs
```

The output directory must not exist. The CLI uses `evaluation/lib/ci.mjs`'s
`archiveEvidence` to archive the report, actual `inventory.json`, task snapshot and frozen baseline with
content integrity checks. A zero exit status means the engineering checks passed;
the `gate.modelQuality` and `gate.releaseEligible` fields apply only to the archived V1 comparison, not a current release.
The default run makes no model or live tool calls. It leaves C/D/E `not_run`.
The frozen runtime adapter runs all five strategies offline. Its full source bundle
hash, adapter hash, source commit, configuration and environment hash are archived
in `strategyProvenance`; the bundle hash also accompanies each observed menu.

## Inputs and provenance

`calibration.json` and `holdout.json` each contain one separately authored scenario
for every category in the active Chat/Task matrix. They use different prompts, clusters, objects and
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

Task labels use frozen V1 tool names. Availability does not establish correct
operation arguments or successful completion. The outcome verifier
checks those independently.

A uses frozen V1 factories, ToolNode registration and manifest authorization.
It does not use the greeting query's
routed menu as full authority. It reuses A inventory code without changing it and
captures actual descriptions and normalized schemas. Context includes reasons
for unregistered or blocked tools. Manifest, candidates, inventory and protocol
hashes bind the evaluated inputs; the source commit alone does not describe a
dirty working tree. Each injected strategy must supply its own exact version.
Stage role/schema registration is included as a separate inventory namespace;
unsupported stage execution and other scopes remain listed in provenance.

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

E applies role policies during production ToolNode construction.
All five strategies use those same registered, authorized candidates, schemas and
manifest; the benchmark never recreates inherited authority for A-D. Consequently
D and E can have identical menus. That comparison verifies runtime role-policy
consistency and does **not** measure the earlier inherited-to-role exposure
reduction. There is no pre-role runtime baseline in this dataset. B freezes only
the old regex source, applied to the same frozen V1 candidates as A/C/D/E.

The holdout scientific-context task targets the production `evidence` role
instead of `general-purpose`, whose production permissions permit only basic
reads. Its prompt, history, expected tools and cluster are unchanged. The dataset
records the role-policy source hash and previous document hash under
`roleAssignmentMigration`; compare this report with earlier datasets only after
accounting for that explicit host-assignment change. This is a contract migration,
not a selection label derived from retrieval results. The integration smoke test
separately checks that general-purpose cannot acquire scientific or web tools.

Reports describe the source bundle, registration and authorization observed in
that run. Use the [current inventory](../../lib/tool-exposure/README.md) and live
loop below to verify application changes. Retain the archived trials, inventory,
exact dataset and frozen baseline together when a report remains in use. Only
compare evidence bound to the same task matrix and contracts. Scored engineering
trials do not supply real-model or execution-outcome evidence, and the offline
benchmark does not execute batch children or measure saved model calls.

## Frozen V1 C/D/E adapter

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

// The supplied frozen adapter implements this same callback contract.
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

The offline benchmark provides frozen V1 strategy adapters and evidence
consumers. `benchmark-strategies.mjs` returns only strategies, provenance and
disposal; it supplies neither `verifyModelOrigin` nor `verifyOutcome`. Passing
`--protocol` and `--evidence` reads existing records; it does not launch inference
or execute the task. The separate controlled replay and live runner described
below capture real model requests and independently checked execution evidence.
The callbacks in unit tests are verifier doubles.

The repository has reusable real-provider infrastructure in
[`runBenchmark`](../../lib/runner.mjs),
[`openRocModel`](../../lib/roc-model.mjs) and
[`createProvider`](../../lib/provider.mjs), plus runtime artifact verification in
[`application-verifier.mjs`](../../lib/application-verifier.mjs) and task-specific
execution grading in [`capability.mjs`](../../graders/capability.mjs).
Those paths serve their own suite contracts; their existing outputs cannot be
relabelled as benchmark model or task-success evidence. The live runner binds D/E
to the appropriate versioned policy seam and checks each live V2 round's menu against the persisted
usage ledger, allowing menu changes without weakening registration or authority
checks. Its local task verifiers establish complete synthetic file-task outcomes.
The controlled replay instead binds fixed task/round/menu/protocol records and
reports supported selected-operation outcomes. Neither path certifies the full
domain holdout and recovery matrix by itself.

The separate [`roc-harness`](../../lib/harness.mjs) uses a local scripted provider
with `inferenceRequests: 0`, despite its `controlled-model` label. Likewise,
capability engineering completions are scripted responses. These can exercise
real runtime effects, but do not establish real-model choice, latency or success.
Offline benchmark runs have no controlled real-model logs or bound execution
outcomes. Without trusted origin/outcome verifiers, model metrics remain unknown
and `gate.releaseEligible` remains false.

## Controlled model replay

```sh
node evaluation/lib/tool-exposure/controlled-cli.mjs --output evaluation/local/tool-exposure-read-smoke --tasks hold-local-read --repeats 1
```

The directory must not exist. This command uses the configured Roc model through
the existing model factory host, never the fixture provider. It archives the
actual inventory, dataset, protocol, source identities, planned menus and each
request before dispatch. Responses, usage, timing and independent execution
receipts remain bound to their task/strategy/repeat. Interrupted trials retain a
dispatched receipt and fixed failure code; provider error text is not archived.
No additional request budget, deadline or token setting is introduced. The
existing model host configuration is retained. SIGINT/SIGTERM cancel the run.

All A–E strategies run unless `--strategies` selects a subset. `--tasks` selects
which active tasks make provider requests. Unknown task IDs are rejected before loading the model host. `--provider` and `--model` must be supplied
together to override the configured selection. Repeats specify the experimental
matrix, not an execution budget. The production C/D/E adapter still receives no
expectations or future messages.

This is **scripted-round replay**, not a live agent loop: each round uses the
dataset's fixed history. For `hold-local-read`, the local outcome adapter checks
the recorded schema against the same frozen V1 `read_file` tool before executing
the selected read in a temporary synthetic workspace. Its verifier compares
archived results with fixture content, binds them to the transport, and checks
that workspace bytes did not change. It verifies selected local operations only;
it does not establish checkpoint recovery or complete application task success.
These results live in `operationOutcome`; task success, safety and recovery
metrics stay unknown until a complete-task verifier supplies evidence.
Unsupported tasks retain unknown outcome metrics. The existing full holdout
release gate is unchanged and a read-only smoke cannot pass it.

Trusted local `--execution-adapter path.mjs` code can export
`createExecutionAdapter({directory})`, returning `version`, `verificationScope`
(`selected-operation` or `complete-task`), optional `provenance`,
`createTrial({task,trial,context,signal})`, `verifyOutcome`, and optional
`bindEvidence`/`dispose`. A trial implements `observe({index,request,response})`,
`finish()` and optional `dispose()`. It must independently bind executed outcomes
to the capture; imported evidence files alone cannot mint a verified origin.

## Live production loop

```sh
node evaluation/lib/tool-exposure/live-cli.mjs --output evaluation/local/tool-exposure-live
node evaluation/lib/tool-exposure/live-cli.mjs --output evaluation/local/tool-exposure-live-repeat --tasks local-read,local-write,local-atomic-edit,local-discovery-edit --strategies D --repeats 3
node --test evaluation/tests/tool-exposure-live.test.mjs
```

The live runner uses the existing isolated application worker, `AgentPluginRuntime`
and `createAgentDeepAgentExecutor`. Model replies drive real tools; their actual
results enter subsequent model requests until the production runtime completes.
It uses the configured model directly and adds no execution deadline or budget.
The existing application host retains its explicit deadlines for callers that
provide one. Task IDs (`local-read`, `local-write`, `local-atomic-edit`,
`local-discovery-edit`), repeat
count and configured model can be selected with the same CLI flags as replay.

These synthetic tasks verify reading, read/write/readback, an atomic two-part
`edit_file(edits)` operation, and discovery followed by visible schema, actual
execution and readback. The independent application verifier binds raw
transport to the SQLite usage ledger, completed run, frozen manifest, persisted
checkpoint and terminal answer. The task verifier checks actual tool results
reappeared in later requests and compares full artifact bytes, including unchanged
text around edits. An injected test host is permanently labelled
`engineering-fixture`, never real-model evidence. Model-origin receipts in real
runs are captured by the controlling host and matched to archived response bytes.

D/E use the current core-and-extension policy inside the real runtime. A/B/C are rejected before creating a trial or dispatching inference: they require a separately frozen V1 runtime, not a current factory with historical labels. The first request exposes the initial authorized group and `select_tools` when registered. A selector-only conversation group is omitted when executable groups exist; a selector-only fallback is preserved when no executable group is available. Each authorized group has a concise operation-purpose description. A selected group changes only the visible menu, never registered authority. These main-agent local tasks cannot distinguish D/E child-role behavior. Per-round menu schemas, group state and call sequence are independently matched to the persisted model ledger; authority expansion or schema drift invalidates evidence.

This runtime smoke has its own `live-report.json`; it does not enter the scripted
A–E acceptance matrix. Its release gate remains false because a complete holdout
comparison and actual crash/recovery outcomes are still unmeasured. Initial and
failed experiments must remain archived when subsequent fixes are compared.

Report each run's source identity, model, task/strategy matrix, repeats, verified
origins, complete-task outcomes and token totals in the final response. Compare
token totals only across the same task matrix and sampling conditions. A passing
local smoke does not establish domain quality, cost savings or crash recovery.
Parameter-correction claims require a recorded invalid call, schema feedback,
zero effects for the rejected input, and the successful correction and readback;
a run that never supplies invalid arguments cannot establish that behavior.

Keep raw evidence while it is an input to an active comparison or independent
rescoring. After review, remove unused batches according to the
[retention rules](../../README.md#保留与验证); do not retain one-off acceptance
summaries in this guide. Rerun into a new output directory for the current source.

## Paired local tasks and frozen V1

`--dataset paired-local` selects a shared business fixture for the live CLI and
its frozen V1 counterpart. Prompts, initial file bytes and independent output
oracles are identical; only the authorized discovery/selection tool name differs.
The fixture's source hash is included in the protocol. The frozen CLI archives
its compiled evaluation source and, when selected, the shared fixture beside the
output directory. V1 factories and Workers come from the fixed Git baseline;
resource references retain their module bases, while harness self-verification
hashes the executing Worker bundle inside the sandbox. V1 is evaluation-only,
not a shipping execution compatibility path. Always use new output directories.

```sh
ROC_WORKSPACE='/Users/Apple_501/Desktop/Roc/Roc'
cd "$ROC_WORKSPACE"
node "$ROC_WORKSPACE/evaluation/tasks/tool-exposure/live-v1-cli.mjs" \
  --output "$ROC_WORKSPACE/evaluation/.artifacts/paired-v1" \
  --dataset paired-local --strategies D --repeats 3
node "$ROC_WORKSPACE/evaluation/lib/tool-exposure/live-cli.mjs" \
  --output "$ROC_WORKSPACE/evaluation/.artifacts/paired-v2" \
  --dataset paired-local --strategies D --repeats 3
```

Compare the same model, configured runtime limits, task matrix and fixture hash.
A local success rate or observed P95 ratio is scoped evidence only: repetitions of
four synthetic tasks are not an independent domain holdout and cannot establish
the required 95% non-inferiority confidence bound. Keep earlier failures when
comparing a later fix; do not rerun merely to select a favorable latency result.

The native reliability E2E in
`tests/integration/agent-reliability-faults.test.mjs` exercises six genuine SIGKILL
boundaries and SQLite receipt reconciliation. Its default model is scripted.
Opt into the real configured Roc model with `ROC_FAULT_REAL_MODEL=1`; use
`ROC_FAULT_FROZEN_V1=1` to compile the historical production runtime instead.
`ROC_FAULT_ARTIFACT_DIR` must name a new directory. Real-model mode retains the
model identity, compiled runtime, provider dispatch/completion receipts, process
exit proof and SQLite databases. Its streaming adapter preserves actual response
content, tool IDs, arguments and usage; it does not script model answers or add a
per-call/per-case deadline. The ambiguous `in_progress` boundary must remain
blocked without dispatching a recovery model call.

```sh
ROC_FAULT_REAL_MODEL=1 \
ROC_FAULT_ARTIFACT_DIR="$ROC_WORKSPACE/evaluation/.artifacts/recovery-v2" \
  node --test --test-concurrency=1 "$ROC_WORKSPACE/tests/integration/agent-reliability-faults.test.mjs"
ROC_FAULT_REAL_MODEL=1 ROC_FAULT_FROZEN_V1=1 \
ROC_FAULT_ARTIFACT_DIR="$ROC_WORKSPACE/evaluation/.artifacts/recovery-v1" \
  node --test --test-concurrency=1 "$ROC_WORKSPACE/tests/integration/agent-reliability-faults.test.mjs"
```

These checks establish native workspace-write recovery, not scientific domain
holdout acceptance. The controlled replay, local paired runs, scripted native
fault E2E, real-model recovery and complete domain acceptance remain separately
classified.

## Metrics and acceptance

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

# Task: roc-native-reliability

**Status:** Draft — agent-reviewed; exact spec not yet user-approved.

## Purpose and evidence

Preserve the 94-case deterministic reliability contract implemented by [the native adapter](../../adapters/native/run.mjs) as a supplementary track and bring its raw evidence into the manual benchmark audit workflow. Cases cover effect/checkpoint/tool-loop/state/permissions and recovery behavior; many pilot tasks use synthetic `pilot_action` tools. They are not independent research-quality examples or a substitute for the [production lifecycle cases](../roc-harness/Task.md).

## Agent input and conditions

Inputs are exactly [the source scenarios](../../adapters/native/scenarios.mjs) and scripted transports of the native runner, backed by [its runtime](../../adapters/native/runtime.ts). The wrapper does not change case instructions or inject model providers. The native runner exercises installed Deep Agents and Roc infrastructure with deterministic fixtures. No live credential or paid API call is used; no browser or Electron UI claim.

## Environment

Use the repository dependency lock and current supported macOS runtime. Run `pnpm evaluate run --suite roc-native` from the repository root. The wrapper invokes `evaluation/adapters/native/run.mjs` in a child process, captures stdout/stderr/exit/duration, and copies its whole artifact directory after completion. Freeze source files, scenarios hash and environment. The suite is invoked explicitly; the engineering CI workflow uses the separate controlled-model harness smoke. Source mutation during the run invalidates the wrapper result.

For direct adapter checks, use `pnpm evaluation:native:check`; its default output is `evaluation/.runtime/native/`. The suite wrapper retains the native evidence in its sealed run directory.

## Verification

| ID | Result | Independent evidence | Pass condition |
|---|---|---|---|
| N1 | Native reliability contracts | Original machine-readable per-case report and evidence | 94 cases present, all passed, process exit 0 |
| N2 | Retained diagnostics | Full native output, copied files and wrapper seal | Ordinary files copied in full; intentional fixture symlinks recorded as metadata without following targets; inspect verifies the snapshot |

contractPassRate is number of passed cases divided by 94. A missing/failed case is a harness failure and makes the wrapper incomplete. The wrapper has one suite-level observation; it is not 94 independent quality samples. No synthetic price is treated as actual billing; cost is unknown, as in the original report. A successful run proves deterministic reliability only; compare never returns a real-model quality pass for fixture evidence. Inspect the newly sealed run and retain its full native artifacts. The [evaluation lifecycle](../../README.md) and [validation methods](../../README.md#验证方法) define shared retention and raw-evidence requirements.

## Fairness and leakage

Preserve upstream internal fixtures as authored. No answers are supplied to a live model. The wrapper cannot turn the fixture's known output into research-quality evidence. The [S01 task contract](../../adapters/s01/Task.md) remains independent.

## Open decisions

The count 94 is a deliberate current contract. If the native suite changes, review the expected count, source spec and wrapper together rather than silently accepting partial coverage. No model/price decision is needed. Use the public-dataset tasks for model quality and keep native reliability status separate.

## Adapter inventory and limits

[scenarios.mjs](../../adapters/native/scenarios.mjs) supplies 48 synthetic tasks; additional cases exercise crash recovery, usage, context, memory/Skill pinning, effects, isolation, optimizer/release plumbing and the S01 contract.

Each run saves [inventory](../../adapters/native/inventory.mjs), per-case trajectories, SQLite databases, synthetic workspaces and a machine-readable report under `evaluation/.runtime/native/`. Source drift invalidates the run. Failure classes are infra / provider / policy / effect / state / verifier / agent. Fixed token usage and fixture quality scores are transport evidence, not model resource or scientific-quality measurements.

- Lifecycle cases that restart the real production graph and independently verify tool effects belong to [roc-harness](../roc-harness/Task.md).
- Optimizer cases test allowed changes, isolated candidates, invocation journals, artifact-based selection and dataset separation. Their 240 scenarios / 48 clusters are synthetic, with one repetition per scenario; the selector is in-process.
- Experience transfer strata reuse the same adapter/data under different labels. They do not establish transfer across real models or projects.
- Pilot product-path cases test manifest narrowing, enrollment, cancellation, rollback and continued execution past historical quotas. They do not start candidate search. Release activation and upgrade gates are not wired into the production run path.
- [S01](../../adapters/s01/Task.md) retains contract fixtures; its reviewed holdout target and qualification rules are separate. `pnpm evaluation:s01:check` audits data without model calls; its application adapter uses the [shared isolated worker](../../runtime/application-worker.ts). Scientific data, real effect observers and blinded review remain separate requirements.

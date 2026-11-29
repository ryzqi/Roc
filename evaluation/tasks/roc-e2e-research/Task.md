# Task: roc-e2e-research

**Status: Draft / agent-reviewed.** The four workflow contracts and readiness
gates are implemented; this document is not evidence of 24 reviewed research
tasks or independently accepted scientific results.

## Purpose and workflows

Evaluate a research workflow through the same production runtime, tool host,
sealed dataset, independent graders and budget as
[capability v2](../roc-capability/Task.md). Each workflow needs six independent
source-connected clusters, for a minimum of 24:

| Workflow | Required evidence |
|---|---|
| literature-research | Frozen research question/corpus, actual search and context reads, source-bound answer/report |
| systematic-review | Explicit inclusion/exclusion rubric, source evidence and independently checked review artifacts |
| experiment-reproduction | Original paper/repository and inputs, qualified environment/grader, actual execution and verified outputs |
| writing-publication | Reviewed source facts and writing rubric, checked manuscript/export artifacts |

Task inputs, schema v2, source pinning, independent review, source clustering,
tool manifests, verification, eight quality metrics and nine safety metrics
follow the shared capability contract. Milestones are explicit
`expected.checks` with stable IDs and optional/required status. A final summary
alone cannot complete a workflow.

## Current execution boundary

The default engineering definitions stage frozen text-native production
research repositories, read source contexts, write contained report files and,
when a prepared Python lock is supplied, run a local standard-library experiment
through actual ExecutionGrants. Source/experiment/report artifacts have
independently checked bytes and hashes. The default dataset remains 24 Draft
definitions, six for each workflow.

An optional `--scientific-snapshot` replaces only the six literature definitions
with engineering controls over an existing public-PDF pipeline snapshot. The
snapshot must have completed parsing, a ready PaperIR, one current active
scientific generation per document and an independently verified pipeline
restart. Each trial copies the frozen SQLite database and complete library into
its isolated host root; the research database is read-only and agent persistence
uses a separate database. The model receives a public request, document IDs and
these real production tools:

- `research_search_scientific_knowledge`
- `research_read_scientific_context`
- `research_validate_scientific_evidence`

The controlled embedding transport uses `controlled-public-pipeline`, revision
1, `sha256-vector4/1`, four dimensions and a deterministic SHA-derived vector.
Hybrid retrieval uses the production fallback planner and no reranker.
This transport exercises the engineering contract and supplies no scientific
quality qualification. Frozen snapshot/source paths, original source roots,
review data, hidden truth and credentials stay outside model-visible input.

The model must read the public request with `read_file`, search within its
document scope, select an original source from a bounded native context,
validate an exact quote and write a contained Markdown report with `write_file`.
It must recover an offloaded projection with actual `read_context_artifact`
calls before using it. The terminal JSON copies supported `resolvedQuotes`,
including original source locators and UTF-16 offsets, in deterministic order;
the report contains those exact quotes and the notice
`Engineering source correspondence. Scientific quality: unreviewed.`
No exact answer text or report template is preinstalled as hidden ground truth.

The independent verifier reads original PDF/IR/assets and raw SQL directly,
checks source/chunk/FTS/relation/vector identity and binds model proposals,
normalized requests, all raw receipts, checkpoints, wire projections and
actual offload reads. Grading replays this verification from saved bytes,
binds it to the native project/run/thread, checks the exact report bytes and
requires successful context, validator and report-write calls in order. The
full context must reach the model before its validation proposal, and the full
validation result before the report-write proposal. A retained preview or
later read cannot establish visibility for an earlier use.
Failed requests, rejected handles and empty bounded contexts remain evidence.
Resume reads the saved state without invoking parsing, retrieval, embeddings,
tools or a model.

Exact quote, Cell and equation matches prove source correspondence.
Claims and comparisons retain `insufficient_evidence`; inference retains its
explicit inference status. Scientific multi-phase sessions remain unsupported.
These six controls remain scientifically unreviewed and ineligible for a
quality baseline, even with passing runtime evidence. Their actual PDF source
hashes connect clusters, so six controls over one paper count as one source
cluster. The other eighteen workflow definitions and the review/Draft counts
are unchanged.

The context verifier checks original passage sources, roles, deduplication and
budgets; it does not qualify semantic relevance or completeness. Non-chunk
citation snapshots remain unsupported.

The controlled completion supports the unchanged production context-pressure
summary threshold. Its summary keeps public artifact locators and no fabricated
success receipts. Missing tool pairs are recovered from complete, hash-checked
transcript pages; native serialized text blocks are decoded as data. Current
context or validation receipts can continue without rereading a large earlier
query. Completion and tool-call IDs use the host's monotonic request number.

These controls do not authenticate scientific methodology, upstream verified
environments, research value, manuscript quality, LaTeX/PDF export or external
publication. Such tasks remain unsupported until the environment, rubric,
grader and original-source evidence exist. Independent LLM judges require
separate human calibration and a blind human review boundary; the evaluated
model never grades itself.

## Qualification and run

`capabilityReadiness()` checks workflow quotas, source-connected cluster roots,
support, original sources and two independent task-content-bound reviews. Each
workflow needs six qualified independent clusters in each requested split;
multiple tasks from one connected source count as one cluster.
Missing workflow/source/environment/review evidence keeps
`holdoutDatasetReady` (also `fullDatasetReady`) or `releaseDatasetReady` false.
Holdout and release dispatch select separate splits and are blocked before
model calls when their corresponding gate fails.
Fixture scores and a valid offline audit establish engineering behavior only.

```sh
pnpm evaluate prepare roc-e2e-research --fixture
pnpm evaluate prepare roc-e2e-research --fixture --scientific-snapshot /absolute/snapshot.json
pnpm evaluate check --suite roc-e2e-research --dataset /absolute/prepared-dataset
pnpm evaluate run --suite roc-e2e-research --dataset /absolute/prepared-dataset --profile full --fixture
pnpm evaluate source-import roc-e2e-research --spec /absolute/source-imports.json
```

The opt-in `scientific-application-runtime.test.mjs` regression accepts an
explicitly prepared original-PDF snapshot dataset and runs each of its six
literature tasks once. It checks actual scientific tool receipts, model-visible
quotes, report artifacts, unchanged source bytes, original-location recovery,
missing evidence, a consistently rehashed report, and a real prohibited extra
file write. Controlled replies establish engineering behavior; this regression
does not replace the unified runner's full selection and three repeats.
It also requires successful native summary calls and actual transcript recovery
at the default production threshold.

All attempts, failures, source exclusions, tool/checkpoint/host execution
evidence and resource unknowns remain in the report. Matched comparisons and
safe resume use the shared contracts, not a second workflow runner. See the
[evaluation guide](../../README.md) for interfaces and data preparation, and
[validation methods](../../README.md#验证方法) for required evidence and acceptance
boundaries.

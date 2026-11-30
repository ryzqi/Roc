# QASPER trusted Development evaluation

Status: Draft / agent-reviewed. Task and acceptance thresholds have not been
independently reviewed by the user. This is a controller workflow over the
existing QASPER Task, not a new dataset or official benchmark.

## Request and visible input

Run a predeclared Roc-adapted official QASPER v0.3 development selection through
the real production Agent, text file tools and native QASPER grader. The agent
sees only the selected public paper and question. Hidden answers, source
qualification, plan, verifier, pricing and model credentials stay host-only.

Use the exact source and text adaptation in [QASPER Task](../qasper/Task.md).
Smoke selects one task once; fast selects at most five tasks once; full selects
at most fifty tasks three times. Preserve original IDs, paper clusters, order,
all exclusions, task bytes and visible input bytes. No task filter or alternate
dataset, split, judge, provider, fixture, experiment or resume override is
allowed for this workflow.

## Environment and frozen plan

The spec explicitly identifies the official prepared dataset, read-only Roc
configuration root, complete actual configured model identity, profile,
provider input/request/task limits, concurrency and every request/token/cost/
duration ceiling. USD prices have a version and a unique exact provider/model
binding. Native scoring uses judge `none`; no LLM judge is added.

`development create` makes zero inference requests. It checks official source
qualification and current complete source identity, uses the normal runner's
selection/scoring/policy helpers, builds the production application worker,
then freezes these observations into an exclusively created plan. Its worker
build is disposable. Create defers current model configuration verification
to validate and run.

`development validate` makes zero inference requests. It checks input
identity before opening the privileged model host, compares the raw actual
host identity before building the worker, compares the complete worker/native
tool manifest, then checks inputs again. It closes the host on every path.

Plan/spec storage must be regular, Git ignored or external, free of links and
source overlap. A scored run requires an externally approved exact plan-file
SHA256. This identifies approved bytes and is not an authorization or
signature by itself. Drift in source commit/dirty/files/lock/runtime, data,
model, limits or worker fails before dispatch. Runs require fresh isolated
output and preserve the original workspace identity.

## Verifier and reports

The controller discovers exactly one run from its owned scratch directory;
worker stdout or return values cannot select an alternate run. It verifies
the run seal and derived summary, original official data and frozen trial
plan, every trial's verified/graded journal bindings and original runtime
workspace path/device/inode, checkpoint/terminal response and tool effects.
It independently re-executes the native QASPER grader without model calls.

Reported usage is reconstructed from original durable reservation/dispatch/
settlement/completion transactions and each graded trial's journal prefix.
Each reservation is bound one-to-one to the independently verified native
request/response, frozen trial/trace, purpose and model call. Original request
bytes determine admission estimates; original response usage determines measured
tokens and frozen prices determine cost. Host admission/completion markers must
match the same request and its original usage. Each request must fall between
the trial's dispatch and completion, before verification and grading. Initialization
and every budget sampling time must lie between the preceding original journal
timestamp and its own append timestamp. Consistently rebuilt accounting journals,
checkpoints, grades and seals cannot substitute these native records or clocks.
Unknown usage remains unknown. Latency must be a nonnegative measured integer
whose start falls between adjacent original journal entries at admission and
whose capture falls between the original verified and graded events. Run
duration is bounded by its unique final `run_finished` event.

Only fully verified evidence is copied byte-for-byte, including hidden seals,
to artifacts. Inspection does not admit requests or resume a sealed run.
Archives preserve original paths and inode identity; downloaded historical
copies cannot claim fresh verification in their new location. Failed scratch
evidence stays local, unverified uploads are omitted, and errors/Markdown
are bounded and escaped.

The report lists actual native quality metrics, requests/tokens/cost with
unknown counts, observed P95 latency and original evidence identities. Each
verified archive also produces `failures.json` and `failures.md` through the
existing sealed-observation classifier; unsupported causes stay `needs_review`.
Step Summary reports its failed, classified and review counts. No
CPU, memory, energy or scientific PDF-to-RAG measurement is inferred. A
complete run alone is not a model improvement or release decision; retain
`releaseEligible:false` and the existing matched-comparison/holdout gates.

## Trusted scheduling

The opt-in workflow runs only from main on the trusted Apple Silicon runner
and protected `roc-evaluation-development` environment. Daily smoke/fast and
weekly full plans have separate external paths and approved SHA pins; weekly
never falls back to daily. Plan, dataset, Roc configuration and output roots
remain outside checkout. Validate and execute use the same pin.

Ordinary PR engineering checks have no model credentials. Scheduling makes no
remote comment, automatic baseline change, adoption, merge or deployment.
Step Summary and complete verified artifacts are retained for ninety days.
Runner temporary scratch identity may disappear after cleanup.

## Checks and open decisions

Pure plan/controller/workflow tests exercise original-ID selection, complete
identity drift, zero-inference ordering, exact SHA and override rejection,
exclusive/link/source-overlap storage, forged evidence paths, failed uploads,
archive byte preservation, clock/accounting tampering and trusted triggers.
A controlled local HTTP transport must separately exercise the real configured
model factory, production Agent/file/checkpoint path, native regrade and
original-location archive verification. These responses are engineering
fixtures, never a live model-quality baseline.

Before a real scored run, the operator must approve the actual model, selected
trial count, native judge, timeouts and maximum expected cost. Current model
availability, human review, fixed matched baseline/candidate comparisons,
holdout/release evidence and product performance thresholds remain separate
decisions. See [evaluation README](../../README.md) for exact commands and
configuration fields.

# Task: generated scientific Wiki evidence and scoring

**Status:** Draft — agent-reviewed, unreviewed by the user.

This component observes actual production Wiki synthesis and independently
scores the persisted `scientificExplanation.statements[].text`. It supplies
engineering checks and arithmetic over complete independent human judgments.
Every result remains `scientificBaselineReady:false`; this Draft establishes no
scientific quality baseline, qualified corpus or approved release gate.

## Purpose and evidence

The controller must rewrite selected stale assistant sections of an existing
scientific topic page from the current published scientific knowledge. The
result must use current original sources and preserve all human sections,
unselected sections and prior immutable revisions.

[Production synthesizer](../../../src/main/plugins/research/wiki-synthesis.ts)
uses three structured calls: reference planning, explanatory drafting, and a
support suggestion. [Production publication](../../../src/main/plugins/research/wiki-repository.ts)
rechecks original PDF/IR bytes and current source generations after inference,
then publishes selected sections with revision and basis fences.

The important failure is generated prose that omits or changes a value, unit,
subject or condition, cites a wrong source, or adds an unsupported conclusion.
The production host appends complete factual data to section `body`; checking
that appendix can conceal incorrect or empty model explanations. Therefore the
scorer inventories and examines every persisted model statement independently.
The host body, `source_validated`, and the producer model's `semanticSupport`
suggestion never supply truth.

The existing [scientific Wiki Task](../scientific-wiki/Task.md) and
`public-scientific-wiki.ts` source-copy component remain separate. This Task
adds actual explanatory generation evidence; it does not extend their scores
to model quality or to a complete PDF ingestion workflow.

## Agent input

The controller calls:

```ts
captureGeneratedScientificWiki({
  db,
  repository,
  factory,
  caseId,
  fixtureId,
  projectId,
  pageId,
  sectionIds,
  signal
})
```

The repository is disposable and owns the current scientific source provider.
The controller selects one to three stale assistant sections. Production
`wiki.readCurrent` supplies the expected revision and basis; the production
synthesizer supplies its own prompts, structured schemas and fitted evidence.
The model first chooses offered references and goals, then drafts explanations
against those choices, then supplies a support suggestion for each complete
statement. No expected fact inventory, accepted variants, human judgments or
reviewer rubric enter capture inputs.

This is a production service component, not an Agent tool-loop/E2E Task. No
synthetic natural-language instruction is added ahead of the production prompts.

## Relevant agent conditions

[Capture](../../runtime/generated-scientific-wiki.ts) wraps the supplied model
factory transparently. It retains the production model options, prompts,
schemas, context fitting, signal and 60-second publication deadline. It records
the exact serialized structured requests and parsed responses, schema/request/
response SHA-256 hashes, model-stamp hashes, local call durations and real
processing events. Parsed responses do not prove provider wire traffic or
actual provider token usage.

There must be no unrelated concurrent operation against the disposable
repository while capture replaces its processing-event sink. The sink is
restored in `finally`. The configured synthesizer belongs to that disposable
repository for the remainder of its lifetime.

The provided regression factory is deterministic and performs no inference or
network requests. Real model calls and broker accounting require a separately
authorized frozen run plan; model credentials remain host-only. This Task adds
no model or provider configuration and performs no production-profile writes.

## Environment

Each integration case uses a fresh temporary library root, project, in-memory
production repository and original generated PDF. The reused
`scientificSearchFixture` invokes `parseResearchDocument`, then replaces
parser blocks, a table, equations and visual objects with controlled fixtures.
`scientificWikiFixture` manually claims and publishes extraction candidates
without extraction inference. It creates a topic page, an old assistant
explanation, a human note and retained historical revisions, then publishes a
new extraction generation to make the selected assistant section stale.

These differences are intentional engineering boundaries. This environment
does not prove original-PDF table/unit fidelity, extraction model quality,
automatic reparsing, full ingestion, source supersession or crash recovery.
The controlled unit `%` comes from the fixture table header; independent
original-PDF semantic quality remains unmeasured.

After actual production synthesis, SQLite backup writes a disposable file
inside the case root. The host
[adapter](../../adapters/scientific-generated-wiki.mjs) opens it read-only with
`query_only=ON`, reads immutable revisions and current publication rows inside
a read transaction, and reads original PDF/IR files under an independently
provided library root. It rejects escaping paths, symlinks inside source paths,
nonregular files, unexpected hard links, oversized source files, wrong current
document identity and archived/missing project membership.

The model sees only the production-fitted current evidence and normal source
projections. Reference facts, fixtures' accepted variants, human annotations,
the verifier and this control-plane Task stay host-side. Source text and model
text are untrusted data.

Cleanup stops the scientific extraction, Paper Card and Wiki owners, closes
databases and removes only the case-created temporary root. The test API bundle
is disposed. No existing project or default `~/.roc` data participates.

Relevant world knowledge is
[Roc evaluation boundaries](../../../.agents/skills/roc-world/SKILL.md):
production components remain distinct from Agent/E2E evidence, fixture runs
cannot qualify model quality, unknown usage is null, and human review needs
independent reviewers and adjudication.

## Verification

Pass iff the independent evidence binds a completed production-generated
revision to all actual model statements and current original source references,
preserves every protected section and historical revision, and, when a
complete closed engineering fixture is supplied, accurately matches all fixture
facts with no unmatched or duplicate output statements.

| ID | Result or boundary | Independent evidence and exact check |
| --- | --- | --- |
| G1 | Actual generated output | Raw persisted before/after revision SHA pins; three ordered structured calls with schema/request/response hashes; targets, selected references, draft and review evidence correspond; persisted text/kind/references equal actual draft output. |
| G2 | Source integrity | Host-read original source byte hash and IR receipt; current document/project/index/extraction identities; independently resolved text spans, table cells, objects and metadata; complete expected `sourceRefs`, with index identity distinct from extraction identity. |
| G3 | Published fact correspondence | Raw immutable candidate/publication hashes and recomputed input/result digests; candidate evidence and entity/fact/relation ID mapping; original numerical result cell/row, printed unit/column and stored conditions; relational row and fact-evidence inventory correspondence. These checks do not establish entailment. |
| G4 | Closed fixture observations | Every independent reference anchor resolves to the original captured IR text. Accepted complete statement variants match only persisted generated text, never host body. Coverage denominator is the entire fixture fact inventory; extra and duplicate output cannot increase it. Literal subject/value/unit/condition mentions are separate observations. |
| G5 | Protected state | All prior revision SHA pins are retained, history is contiguous, section inventory is unchanged, and every human/unselected section remains deeply equal. Selected sections begin as stale assistant sections and end current. |
| G6 | Real completion | Production processing `wiki_compile` started/ready events share a span and bind the project and selected-section counts; actual immutable publication and revision increment are also required. A ready event alone is insufficient. |
| G7 | Failed generation | Failure retains one attempted-generation denominator, records a sanitized failure code, preserves the complete old revision and supplies no generated statement inventory or success-shaped semantic score. |
| G8 | Human judgment arithmetic | A `human_reference` and complete output-bound annotations are required; two distinct nonproducer reviewers, content/judgment hashes, every statement and every gold fact, third independent arbiter on disagreement. A covered fact requires supported whole-text and citation judgments, plus accurate applicable value/unit/condition dimensions. Independent citation-integrity failures cannot be overruled. |

Closed variants accept the two independently declared fixture forms and reject
changed numbers/units/subjects/conditions, negation and unsupported additions.
This intentionally bounded engineering check is not a general scientific
semantic judge. A scientifically equivalent unlisted explanation is unmatched
in a closed fixture and has no automatic quality judgment.

For human review, `supported` means all material claims in the full statement,
including added clauses, are supported by the independently examined original
sources. Every extra statement remains in the denominator. The scorer does not
infer that verdict from text matching. A `covered` gold fact must be represented
accurately with all required conditions; necessary dimensions cannot be hidden
as `not_applicable`. Any unresolved `uncertain` judgment leaves its metric null.
These are calculations over supplied judgments, not authentication of real
reviewer identities, calibration or corpus completeness.

The report always includes its engineering scope, all statement texts/hashes,
source references, controlled-match/literal observations, null reasons and
limitations. Without complete independent human judgments, Fact Coverage,
Factual Support, Numeric/Unit/Condition Accuracy and Generated Citation Validity
remain null. Incremental quality, invalidation, full ingestion and recovery
remain null even with such judgments. Provider usage and cost remain null.

Missing/corrupt hashes, calls, revisions, source files or contradictory review
bindings are invalid evidence. Consistency checks throw named
`generated_wiki_*` errors; schema/filesystem/database errors remain explicit.
Setup, environment and verifier errors do not become an agent quality score.
`engineeringPass` is an engineering result; it is never semantic acceptance or
release qualification.

## Checks and retained evidence

Run from the repository root:

```bash
node --test evaluation/tests/scientific-generated-wiki-scoring.test.mjs
pnpm typecheck
node --check evaluation/adapters/scientific-generated-wiki.mjs
node --check evaluation/tests/scientific-generated-wiki-runtime.test.mjs
```

The calculator regression covers known-good, valid alternative, realistic
wrong result, body/self-review shortcut, collateral changes and missing/corrupt
evidence. Its raw shapes are independent limited observation fixtures; they do
not claim to be full production IR validation or model execution.

Run the production integration against the same source revision:

```bash
node --test evaluation/tests/scientific-generated-wiki-runtime.test.mjs
```

The integration exercises six controlled production generations in four test
cases: valid alternatives, generic/wrong-unit body shortcuts, rejected numeric
draft and independent evidence corruption boundaries. Read the complete three
model phases, actual persisted revisions, processing events, source identities
and cleanup when auditing the run.

A historical run recorded 26 passing calculator cases, TypeScript static checks,
and four passing integration tests covering six controlled production captures
and both successful and rejected generations. Its local log was
`.runtime/evaluation-continuous-scientific-verified.log`; its availability and source
identity must be checked before using it as evidence. Re-run the relevant commands
to establish the working tree's result. These controlled captures do not establish
a live-model pilot, scientific score or performance baseline.

## Open decisions

- Freeze an independently reviewed, complete original-PDF atomic fact inventory
  for each real Wiki task, including values, units, conditions and all material
  extra claims; existing query/structure annotations are insufficient.
- Audit actual reviewer identity/provenance, original-PDF citation support,
  ambiguity and adjudication. Calibrate known-good, alternate, wrong, shortcut,
  collateral and missing-evidence cases before semantic quality use.
- Add exact broker/model/prompt/runtime identity, provider request/response
  evidence, usage, pricing, timeouts, budgets and an authorized live-model run.
- Declare affected and unaffected sections before a real asynchronous source
  reparse/supersession scenario; add complete ingestion and interrupted recovery
  observations independently of the existing controlled stale-page setup.
- Register and qualify any eventual full quality task through the existing
  evaluation lifecycle. This component alone cannot adopt an optimization,
  replace a baseline or make the empty scientific corpus ready.

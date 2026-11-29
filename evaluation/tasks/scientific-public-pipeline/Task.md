# Task: locked public PDF service pipeline and controlled index recovery

**Status:** Draft — agent-reviewed; independent human scientific review is absent.
This task measures production service behavior in isolated Node processes.
It creates no scientific quality, official benchmark, Electron startup or
release claim.

## Outcome and frozen inputs

Measure the actual original-PDF import → full-page production parser → persisted
Paper IR → production scientific and generic indexes → source-copy Paper Card →
source Wiki → Topic path. Retain selected failures in the denominator. Separately
measure preservation across a fresh service process and recovery from an actual
controlled Embedding failure through the production knowledge-job retry path.

Use `evaluation/corpora/scientific-rag/public-sources.lock.json`. Verify all 95
locked source files before and after execution, including the 45 original QASPER
PDFs. Selection is exactly `lock.qasper.pdfCohort.slice(0, limit)`, in locked
cohort order, for an integer `limit` from 1 to 45. The default is one paper;
the first is `1910.06592`. Declare and hash the selection before execution.
Never select by parser success, prior outcomes, answer text or question ID.
A limited run reports `partialCohort:true`; it cannot stand for all 45 papers.

Freeze both the source lock and selected original byte hashes, bundled production
source inputs, adapter and Task bytes, dependency lock, parser tier/device/page
range, controlled provider identities, process environment and timeout.
No QASPER answer or human scientific judgment is supplied to the parser,
indexer or source-copy generator.

## Production path and controlled dependencies

`evaluation/runtime/scientific-public-pipeline.ts` assembles the actual
`ResearchDocumentService`, `ResearchRepository`, `ScientificLibraryIndexService`,
`ResearchKnowledgeJobs`, `ResearchPaperCards`,
`ResearchLiteratureAcquisitionWiki` and Wiki/Evidence repositories.

1. Import each selected original locked PDF into a fresh isolated project and
   library via `documents.import`, with provided deterministic bibliography.
2. Call `documents.parseForBatch` exactly once per imported paper. The parser
   delegates unchanged to `parseResearchDocument` with `compact`, `cpu`,
   `pageRange:""` and `modelFiles:null`. Save its actual return value separately
   from production artifacts. Never synthesize, replace or rewrite parser
   blocks or IR to accommodate an unsupported page.
3. Start the production `knowledgeJobs` processor and run
   `ScientificLibraryIndexService.rebuild`. Actual IR and generic source plans
   drive index publication, FTS and vector storage.
4. Run the production Paper Card/Wiki outboxes. The controlled generator copies
   an offered original block, preferring the block's matching role and otherwise
   the first offered block, into each six-role template slot. The prefix is at
   most 900 UTF-16 characters; the production section boundary may trim it.
   This fallback proves source-copy fidelity only. It does not establish that
   the quotation belongs to the role or supports a scientific interpretation.
5. Capture actual immutable Evidence and persist an assistant source-copy probe
   through `evidence.capture` and `wiki.save`. The source page's probe uses its
   already selected Paper Card reference; capture does not enroll a new
   Evidence ID into that page. Independently bind the selected chunk to the
   captured Evidence, original text and immutable parse locator.
   Wake and await the capture-triggered source-page outbox before compiling the
   Topic or recording the initial ready state.
6. Persist one production acquisition Topic with the complete selected
   denominator. Membership may contain imported papers that are not ready;
   production readiness determines coverage.
7. Back up the actual SQLite state and launch the restart phase in a second
   fresh Node process using the same state and original files.

The Embedding client uses an in-process controlled transport, with configuration
`controlled-public-pipeline`, revision 1, model `sha256-vector4/1`, dimensions 4.
For SHA256 bytes `b` of the complete actual request text, the raw vector is
`[1, 1+b[0]/255, 1+b[1]/255, 1+b[2]/255]`. Production normalization, caching,
batching, jobs and index publication remain active. These vectors measure
engineering behavior, not semantic retrieval quality.

Paper Card derivation is explicitly `extractorVersion:controlled-source-copy/1`,
`promptVersion:source-copy-without-model/1`, `modelRevision:null`,
`outputSchemaVersion:1`. There is no generation model call, no API charge and
no inferred model quality or measured provider cost. Unexpected global fetch
or socket attempts are denied and recorded; a valid run has zero such attempts.

## Two separate scenarios

`--scenario both` is the default. Each scenario gets an independent fresh
project, research/agent database, library and workspace.

| Scenario | Initial process | Restart process | Evidence and denominator |
| --- | --- | --- | --- |
| `success` | Import, parse, index and source-copy publication with successful controlled Embedding responses. | Read the same ready content. No import, parser call, index rebuild, Embedding call, card regeneration or Topic reconciliation. | Compare exact ready source/parse/IR/index/card/Wiki identities and retained raw rows. Successful preservation is service-restart evidence; failure-recovery denominator is 0 and value is null. |
| `embedding-failure-recovery` | The first selected paper is fixed as the failure target before execution. Its actual Embedding requests return HTTP 422. Production indexing must record the failed rebuild/job and withhold ready index publication. Other selected papers remain in the same denominator. | Disable that controlled rejection, call `knowledgeJobs.retry` on the actual failed/blocked job with its original generation, and start the same production worker. Retain source bytes and parse/IR identity; do not reimport, reparse or download. | Recovery denominator is exactly 1 even if an earlier parser failure prevents injection. Credit requires actual HTTP 422, failed production rebuild and persisted failed job, successful production retry receipt with the original job identity, increased attempt count, and complete final pipeline. Missing failure/retry evidence earns 0 recovery credit. |

Both scenarios retain all selected papers. An unsupported native-text page,
empty body or other parse/index/Wiki failure is an observed pipeline failure.
Invalid source identity, corrupt evidence, execution failure, network attempt,
changed selection or verifier failure makes the run invalid; it is not an
agent-quality failure.

## Independent verifier and artifact contract

`evaluation/adapters/scientific-public-pipeline.mjs` launches the two processes
per scenario and independently reads original file bytes and read-only immutable
SQLite backups. It imports no production writer or production verifier helper.
PDF page count is independently obtained with pinned `pdf-lib`; no PDF is
rewritten and this read is not a substitute parser result.

Recheck:

- Locked originals, source/parse/IR identity and actual saved parser output;
  complete page count and contiguous full-page artifacts.
- Original generic parent/child UTF-16 intervals and semantic/source references.
- Scientific chunks and source locators bound to actual IR objects, spans and
  relations; independently reconstructed original serialization, section path
  and default chunk policy; complete scientific FTS membership.
- Full actual Embedding request/response bytes, deterministic raw response,
  persisted normalized vectors and cache inputs. Generic inputs include the
  actual title/role/section prefixes; scientific inputs use actual
  `embeddingText`. Retained vectors on restart bind to the first process's
  captured transport.
- Actual offered Paper Card blocks, generated source copies, published sections,
  Evidence source version and immutable captured parse locator.
- Source and Topic revisions, original-copy citations and preserved immutable
  Evidence/old Wiki history across processes.
- Original process execution/input/output receipts and different process
  identities; no restart import/parser work.

Artifacts are retained under a new run directory:

```text
invocation.json
code/                         # captured relevant source/Task/dependency bytes
runtime/pipeline.mjs
runtime/metafile.json
sources-after.json
scenarios/<scenario>/
  initial-request.json
  restart-request.json
  initial/
    research.sqlite
    parser-results/<paperId>.json
    observation.json
    stdout.txt
    stderr.txt
    execution.json
  restart/
    research.sqlite
    observation.json
    stdout.txt
    stderr.txt
    execution.json
  state/
    research.sqlite
    agent.sqlite
    library/
    workspace/
report.json
seal.json
```

A failed execution also retains `failure.json` and whatever raw evidence was
captured. Seals detect drift; they are not signatures. The verifier requires
the original locked sources and captured library files to remain readable.
Use the returned restart `databasePath`, `libraryRoot`, `projectId` and actual
index generation IDs when another component needs this real pipeline state;
copy them into that component's separate isolation.

## Metrics and acceptance boundary

Report initial/restart per-paper stages, real elapsed timings, source/parse/IR
and index generation IDs, imported/parsed/indexed/source-Wiki-ready counts,
pipeline completion numerator over the unchanged selected denominator, and
controlled failure/recovery counts.

Report Topic `ready`, `readySources`, `covered`, `total`, `missing` and
`complete` separately. A partial Topic may be ready while `covered < total`;
`complete` is true only when the ready Topic covers the whole selected cohort.

`verified-engineering-observations` requires all selected papers to complete
and every selected failure-recovery scenario to recover its one declared
failure. Otherwise a valid evidence capture reports
`captured-with-pipeline-failures`. A successful restart cannot contribute to
the failure-recovery numerator.

Always keep `scientificBaselineReady:false`, `releaseEligible:false` and
`scientificQualityMeasured:false`. Fact accuracy, evidence completeness, role
accuracy, generated answer quality, cross-paper scientific support, human
calibration and provider cost are unmeasured. Native-text warnings remain
visible; OCR, visual understanding, original-PDF answer alignment, Electron/
Finder startup, crash recovery and packaged historical startup are outside
this component.

## Commands and regression cases

From the repository root, use already prepared locked public sources:

```bash
node evaluation/adapters/scientific-public-pipeline.mjs --plan --limit 1 --scenario both
node evaluation/adapters/scientific-public-pipeline.mjs --limit 1 --scenario both
node evaluation/adapters/scientific-public-pipeline.mjs --verify "$ROC_PUBLIC_SCIENTIFIC_PIPELINE_RUN"
node --test evaluation/tests/scientific-public-pipeline.test.mjs
ROC_PUBLIC_SCIENTIFIC_PIPELINE_RUN="$ROC_PUBLIC_SCIENTIFIC_PIPELINE_RUN" \
  node --test evaluation/tests/scientific-public-pipeline-evidence.test.mjs
```

The run accepts `--source-root`, `--output` and `--timeout-ms` when explicit
locations or a different bounded per-process timeout are needed. Default timeout
is 600000 ms, allowed range 1000–3600000 ms. It never downloads missing sources.

The evidence regression consumes an explicitly supplied retained `both` run;
without that input it is skipped. It makes task-owned isolated copies, verifies
a valid relocated copy, and rejects omitted/substitute parser evidence, vectors
from another input, self-consistent but wrong IR locators, missing FTS, invented
offered card text, invented scientific Embedding metadata, altered historical
source-Wiki quotations, changed Topic denominator, reused process identity and
hidden restart parser work. Missing actual failure or retry receipts must yield zero
recovery credit. A rewritten report cannot manufacture recovery or scientific
qualification. Delete only the regression's disposable copies; keep the
original run and failed runtime evidence.

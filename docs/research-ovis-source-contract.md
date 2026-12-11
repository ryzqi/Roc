# Ovis page source boundary

[`ResearchToolchain`](../src/main/plugins/research/toolchain.ts) routes complete
PDF/image parsing through the verified, prequantized OvisOCR3 installation. The download
source lock currently selects 4-bit weights; each installation records its own model identity.
HTML uses the basic parser; compact parsing has its own model store. Installation,
selection, removal and crash recovery follow the
[installation lifecycle](research-ovis-lifecycle.md).

The production route preserves original output and source identity throughout
capture, collection, Paper IR, indexing and cited context. Generated content and
geometry remain unverified. Production availability does not establish model
quality. Quality claims require the applicable
[scientific evaluation inputs](scientific-rag/evaluation.md)
and independent evidence.

## Completion and source binding

[`ovis-document-adapter.ts`](../src/main/plugins/research/ovis-document-adapter.ts)
requires a verified installation identity, source hash, hash of the actual
inference image and measured page frame. The completion envelope must match
those values, bind the unmodified UTF-8 output by SHA-256 and retain generated
token IDs. Only a complete sequence ending in the official EOS is accepted.
Truncation, count mismatch, an earlier EOS, changed source/image/model, invalid
UTF-8, malformed JSON, duplicate keys (including escaped spellings), unknown
fields/categories or invalid coordinates reject the whole page. Output is not
repaired or coerced. The limits are 4 MiB of raw output, 4,096 regions and 16,384
generated tokens per page.

The shared [model identity](../src/shared/schemas/research-ovis.ts) binds the
pinned model revision, quantization, vision weights, Metal device, installation
receipt, inference source and task prompt. Acquisition and the Worker establish
this identity through file verification; a completion envelope alone cannot
prove installed bytes or model quality.

Identity validation checks metadata formats without listing individual repositories,
revisions or prompt hashes. The receipt, source manifest and selected identity must
agree on model metadata, prompt and payload hashes. Quantization determines the
model directory and displayed label. This accepts metadata changes without a new
compatibility branch; actual inference still requires the pinned OvisOCR3 runtime.

Each region retains its exact generated content, category, raw array index and
normalized box. Integer coordinates use the official `[0,1000)` basis and actual
image dimensions. For PDF input, the measured viewport projects candidate boxes
back to PDF user space, including CropBox, rotation and UserUnit. Boxes are not
clipped, stretched or rewritten. Spatial column/band ordering supplies output
order while preserving the raw index.

Every generated region has `verification: unverified`. `candidateRegion` exposes
proposed geometry for inspection; `citationLocations` contains the actual page
number with null geometry. Generated text, LaTeX, HTML and plausible boxes do not
become verified source evidence. Model image paths are retained as raw content
and never followed. Image crops come from captured source pixels. Multi-page
table stitching and cell/page evidence cannot be inferred from a generated table
string.

## Production processes and ownership

[`ovis-isolated-parser.ts`](../src/main/plugins/research/ovis-isolated-parser.ts)
orchestrates preparation, inference and finalization as independently admitted
sibling processes. Main does not decode source bytes, native text or raw model
output. One deadline and cancellation signal span the transaction; the verified
model lease remains held until it settles.

1. `prepare_ovis_source` renders the selected source pages and stages native
   evidence. Main validates the returned paths, hashes, page bindings and output
   directory identity using the [stage contract](../src/main/plugins/research/ovis-stage-contract.ts).
2. [`ovis-worker.ts`](../src/main/plugins/research/ovis-worker.ts) runs one private
   Python Worker for the document's pages. It loads the model once, decodes pages
   sequentially and streams raw text to its private output as it is generated.
   A fresh JSON Schema matcher constrains each page to the required block fields,
   categories and coordinate types. The independent raw-output and EOS checks
   still reject invalid results; no generated blocks are repaired or dropped by
   the parser. The Worker has no listening port or persistent model service.
3. After inference exits and releases its compute admission, `finish_ovis_source`
   obtains its own admission. It validates the entire requested page sequence and
   report identity, then consumes raw output and native evidence one page at a
   time. Only a fully validated capture receives its completion manifest and
   derived result.
4. Before returning, the orchestrator rechecks the original source hash. Result
   collection and publication also receive the caller's cancellation signal.

The Worker hashes the receipt and inference source before launch. Its isolated
bootstrap rechecks those bindings and verifies runtime/model bytes before
importing MLX. Python uses the explicit private runtime with `-I -S -B`; request
values travel through JSON stdin. Supervision provides parse/GPU admission,
network denial, cancellation, timeout, process-group cleanup and a monitored
6 GiB RSS ceiling. MLX has a 4 GiB memory guideline and a 64 MiB cache limit;
Apple compiler-service memory is outside Worker RSS monitoring. Metal compilation
uses a private Darwin cache with narrowly scoped access.

The selected model generation and its original receipt stay immutable. Acquisition
verifies that inventory, then uses the parser shipped with the current application.
Status and acquisition bind the current parser bytes through `inferenceSha256`, so
parser fixes apply to existing installations and invalidate cached parse identities
without downloading model weights again. The bootstrap verifies the current parser
hash as well as the original installed inventory before execution.

Before cleaning an exited failed Worker, Main reads only its bounded, source-bound
report metadata. `research.ovis.worker_failed` records the exit code, actual source
page numbers and fixed validation codes. Invalid structure and token truncation have
distinct failure codes. Raw output, parser exception text and document fragments do
not enter that log; unavailable or untrusted reports retain the process failure.

Ordinary failures and confirmed cancellation remove only transaction-owned
output, guarded by directory identity checks. Existing or replaced directories
are not deleted. If process exit cannot be proved, inputs, diagnostic output and
the model lease remain reserved. Nested causes and aggregate errors retain this
state. Durable recovery belongs to the installation lifecycle; restarting Roc
alone does not prove an orphaned process has exited.

Production uses [the isolated parser](../src/main/plugins/research/ovis-isolated-parser.ts).
[OCR fixtures](../tests/unit/fixtures/ovis-document-parser.ts) can compose the real
capture and result boundaries with injected inference; that direct helper is not
an application entry point.

## Source capture

[`ovis-source-artifact.ts`](../src/main/plugins/research/ovis-source-artifact.ts)
renders selected actual PDF pages through the bounded PDF.js path and binds each
PNG hash and measured rotation/CropBox/UserUnit frame to the source hash. Native
text/items stay separate from generated content. Matching words or plausible
boxes do not verify a generated region.

Images use the shared [`research-raster.ts`](../src/main/plugins/research/research-raster.ts)
codec for PNG, JPEG, BMP, WebP and multi-page TIFF. It consumes source bytes
already pinned by the capture, preserving measured pixels and actual page
numbers. Image decoding does not initialize Paddle. Image evidence has an image
coordinate frame and no native PDF text layer.

The capture retains exact raw output, tokens, input rasters, model identity,
candidate geometry and source pages. Figure/table crops come from captured
rasters, with outward-rounded crop rectangles stored separately from unchanged
candidate boxes. Crops remain unverified and citations remain page-only.

The output directory is created exclusively. `manifest.json` is the final atomic
completion marker; source changes, incomplete output and cancellation prevent
publication. Rasters, crops, evidence and temporary native files all count toward
[`researchDocumentLimits`](../src/shared/schemas/research-production.ts), including
the 512 MiB total artifact budget.

PDF native evidence is staged per page under `native/`, read with its pinned hash
while finalizing that page, and removed after consumption. The directory is
removed before publication. Preparation releases source decoder state before
inference starts. Source loading and final Paper IR assembly still have their own
memory costs; these boundaries do not imply a measured sustained-memory result.

## Paper IR and collection

Current parse and parser versions are defined in
[`research-production.ts`](../src/shared/schemas/research-production.ts); Paper IR
versions and locations are defined in
[`research-paper-ir-v2.ts`](../src/shared/schemas/research-paper-ir-v2.ts).
Page-only locations use null coordinates and origin together. A spatial location
requires a finite, positive-area rectangle and its origin. No zero-box conversion
supplies missing geometry.

Object and relation locations must match their source object/block. Unknown
source geometry cannot become cell rectangles, precise caption positions,
equation-number adjacency, native/OCR overlap or spatial paragraph continuation.
Explicit LaTeX tags and original text remain available. The reader opens the
actual page and displays its page-only notice without drawing a region. Evidence
and scientific Wiki retain captured source identity and reject changed locations.

[`ovis-paper-content.ts`](../src/main/plugins/research/ovis-paper-content.ts)
reads only a completed capture with the caller-pinned manifest hash, source hash
and model identity. Every raster, raw-evidence file and crop must match its exact
generated path, size and hash. Missing markers, changed files, symlinks,
duplicate/out-of-range pages, mismatched crops and incomplete tokens reject
assembly. Saved derived blocks are ignored; the adapter rebuilds them from raw
output.

Prose and LaTeX retain their generated text. Tables retain raw HTML and mechanical
cell text; invalid structures remain explicit invalid objects. Only source raster
crops become image assets. Geometry may suggest caption/reference relations, but
these remain candidates with page-only locations and do not assign exact object
numbers. Native-area coverage uses captured PDF text quadrilaterals projected
through the viewport. OCR-area coverage and reading-order quality remain unknown;
overall quality is `review` with an unverified-content warning. A capture cannot
mix PDF and image frames, and images cannot claim native PDF observations.

[`ovis-parsed-document.ts`](../src/main/plugins/research/ovis-parsed-document.ts)
reconstructs the application result and exclusively creates middle JSON,
Markdown and structured JSON beside the capture. A failed derived-artifact write
removes only its owned artifacts directory; it leaves the original capture
available. The result explicitly identifies `ovisocr3-mlx`, complete/ocr/Metal,
the pinned model/runtime and source capture. Parser fingerprints include these
identities and the content derivation version.

Collection rechecks raw output, EOS, model, images, crops and page frames, then
rebuilds scientific objects. The full result and derived bytes must equal this
reconstruction; identical forged copies are not evidence. Asset reads remain
bound to verified hashes/sizes, and the coordinate artifact to the structured
hash. Stored results replace image paths with asset IDs while preserving model
and capture identity. Raw capture evidence remains available for inspection.

## Publication and retrieval

The document service publishes the collected result through the existing SQLite
and immutable Paper IR repositories. Table cells, complete LaTeX, captured images
and page-only locators survive publication. Candidate captions remain unverified
and independently searchable. Figures without attributable retrieval text remain
in IR and structured cards; non-retrievable chunks are excluded consistently from
object, FTS and dense retrieval.

Project indexing retains the verified Ovis capture, validates its staged copy
before publication and rechecks evidence during reuse and IR reads. Artifact
identity binds the complete parsed result, including source, parser and capture.
Different output therefore creates a separate immutable artifact. Reparse retires
previous active indexes while retaining old IR and Wiki revisions. Failed
indexing, changed capture bytes and cancellation preserve the previous successful
publication. See the [index and retrieval contract](scientific-rag/retrieval.md).

## Verification entry points

Run focused boundary and publication regressions from the repository root:

```sh
node --test tests/unit/research-ovis-document-adapter.test.mjs \
  tests/unit/research-ovis-source-stages.test.mjs \
  tests/unit/research-ovis-worker.test.mjs \
  tests/unit/research-ovis-paper-content.test.mjs \
  tests/unit/research-ovis-parsed-document.test.mjs \
  tests/unit/research-ovis-downstream.test.mjs \
  tests/unit/research-ovis-project-index.test.mjs
```

These regressions use controlled OCR, embedding and generation responses. They
verify source integrity, rejection, cleanup and downstream preservation without
establishing live model quality.

The production functional harness requires explicit model/interpreter roots, an
actual source with text and a new output directory. Use the project Electron
runtime so worker processes use the application's runtime and native ABI:

```sh
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  scripts/research/verify-ovis-production.mjs \
  --models /absolute/models-root \
  --python /absolute/python-root \
  --source /absolute/source.pdf \
  --output /absolute/new-verification-directory
```

It parses one page through the production route, collects source content and
checks nonempty OCR output, model identity and temporary cleanup. It builds the
toolchain and its adjacent worker into a temporary bundle. Optional `--install` downloads the
pinned model when absent; the installation remains available to Roc. This is a
functional check without a reference-quality or backend comparison.

Additional harnesses require their actual inputs and a new `--output` path:

| Harness | Inputs and scope |
| --- | --- |
| [Source adapter replay](../scripts/research/verify-ovis-source-adapter.mjs) | `--inference`: completed saved inference. Checks raw-content and source-binding adaptation without rerunning inference. |
| [Worker](../scripts/research/verify-ovis-worker.mjs) | `--installation`, `--reference-inference`: verified qualification installation and frozen reference inputs for real supervised inference. |
| [Paper content](../scripts/research/verify-ovis-paper-content.mjs), [document storage](../scripts/research/verify-ovis-document-storage.mjs) | `--capture`: verified actual capture for reconstruction and, for storage, SQLite/Paper IR publication and readback. |
| [Structural replay](../scripts/research/verify-ovis-structural-replay.mjs) | `--inference`: completed saved 8-bit output; `--config`: its independently retained identity contract. Synthetic capture envelopes test structural preservation; they do not qualify inference equivalence, original source binding or gold quality. |

Structural replay requires an explicit JSON identity contract with
`modelRevision`, `installationReceiptSha256`, `inferenceScriptSha256` and
`settings.promptSha256`. It checks these against the saved report and records
the supplied configuration hash. Optional `--candidate` validates a committed
candidate contract and its diagnostic receipt through a separate contract module.
These inputs must come from the original run; the repository provides no default
archived configuration. Replay never supplies a gold quality score.

Qualification installations use the read-only `OvisModelStore`; they do not own
application model mutation. This store requires a receipt hash from the trusted
preparation transaction, rather than trusting a local receipt's self-declared
hash. Inspection checks the recorded inventory, modes, hashes, sizes, links,
interpreter and model/inference identity; missing or extra entries and unexpected
external links are refused. Inspection starts no package import, inference or
download. Its leases reserve verified installations until explicitly released.

Runtime results must state their actual input, configuration and scope. A
successful harness exit does not establish complete
scientific acceptance or performance on another host.

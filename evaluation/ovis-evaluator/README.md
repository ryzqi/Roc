# OvisOCR historical evaluation records

The historical OmniDocBench scorer, its scoring/calibration/re-audit entry points
and its Python requirements have been removed. This directory retains frozen
contracts and findings. It no longer provides an installable scorer or commands
to reproduce historical scores. The scorer required Python `>=3.10,<3.12` with
NumPy 1.24.4 and SciPy 1.10.1; Roc uses one uv-managed Python version, 3.14.10.
Current OCR installation and inference follow the
[production lifecycle](../../docs/research-ovis-lifecycle.md).

Existing corpora, results and receipts are outside the scorer removal scope.
The `.artifacts/research-toolchain-p3/` and `.artifacts/dependency-upgrade/` paths
below identify historical output locations; neither directory is present in
this checkout at cleanup time. This document records prior observations, not a
new verification of those outputs. Reproducing an old score would require its
original source revision, complete inputs, environment and receipts. The retained
JSON files alone cannot supply that evidence or establish current quality.

## Retained contracts

| Record | Purpose |
| --- | --- |
| [environment.lock.json](environment.lock.json) | Historical interpreter, official evaluator, native/TeX packages and offline-resource identities. It is retained metadata, not an installation manifest supported by this checkout. |
| [paired-inference.json](paired-inference.json) | Frozen 347-page inputs, model identities, generation settings and failure policy. Current OCR verification and structural replay still read this file. |
| [scoring.json](scoring.json) | Historical independent CER/WER, official CDM/TEDS and geometry measurement definitions. |
| [backend-inputs-v2.json](backend-inputs-v2.json) | Original three-page independent backend input associations. |
| [acceptance-v2.json](acceptance-v2.json), [acceptance protocol](#historical-quality-acceptance-v2) | Historical quality margins and source-localization protocol, including its limitations. |
| [pdf-pairing-findings.json](pdf-pairing-findings.json) | PDF/image content mismatch and text-layer exceptions. |
| [Decoder experiment records](../ovis-decoder/README.md) | Frozen repetition-penalty samples and formula-region measurement history. |

The JSON bytes remain unchanged. Paths and hashes for removed scorer code inside
these records identify historical implementations; they are not executable entry
points and must not be rewritten to make a new implementation appear equivalent.

[`run_paired.py`](run_paired.py) remains as a separate inference collector. It
checks the committed configuration, runs MLX BF16 followed by MLX 8-bit with one
model worker, verifies settings and completed page identities/order, and preserves
invalid or partial output. It requires the actual frozen inputs and a verified
model installation. It does not score output or grant quality acceptance. Current
functional checks are listed in the
[production source contract](../../docs/research-ovis-source-contract.md#verification-entry-points).

## Historical scorer and calibration

The experiment used the unmodified OmniDocBench scorer at commit
`0ff4f3cfbcd45636cc6d9933a551036893f0d83c`. CDM rendered colored LaTeX glyphs through
pdfTeX, ImageMagick and Ghostscript; TEDS used the official table tree
implementation. No approximate formula metric was labeled CDM.

The retained environment lock describes the CPython archive, upstream evaluator
archive and 94 executable/configuration source files, 93 native package
URLs/builds/hashes, 155 TeX package revisions/checksums and cached
BLEU/METEOR/NLTK resources. The last recorded macOS arm64 refresh used CPython
3.11.18 from python-build-standalone build 20261124, TeX Live 2026/pdfTeX 1.40.29,
ImageMagick 7.1.2-31 and Ghostscript 10.08.0. It was a calibrated macOS variant;
equivalence to the upstream Linux/Python 3.10/Ghostscript 9.55.0 reference was
not established. The dedicated local installations are retired.

Earlier result receipts reference environment-lock SHA-256
`07660824ae0ac1ab548fc3dc388152808a1b2f3e833a763d3dd7fbbaf6cf5153` and Python-lock
SHA-256 `d4871cc92a0dc8ad3fc71098c1be34ab686fd21d062b8fb4238d4a8862b6f219`.
Later dependency calibration did not relabel those scores. The refresh retained
the official NumPy/SciPy pins and used PyArrow 25.0.1; the original preflight had
rejected PyArrow requiring NumPy 2 and Ghostscript 9.56.1 without the required
`png16malpha` device. Those failures were not treated as model scores.

The 2026-12-01 record reports 30 evaluator regressions, 24 repeated direct
CDM/TEDS cases, three full-pipeline fixtures and offline BLEU/METEOR checks
passing under network denial. Its output locations were
`.artifacts/dependency-upgrade/evaluator-pbs20261124-calibration/` and
`.artifacts/dependency-upgrade/evaluator-pbs20261124-pipeline/`, with a separate
35,042-entry runtime receipt. These were scorer checks, not a new model acceptance
run. The 2026-11-25 PDF geometry checks also covered cropped pages rotated
0/90/180/270 degrees, using the exact 200/72 DPI scale without changing PDF bytes.

Identical calibration fixtures scored CDM/TEDS 1; changed formula/table content
scored 0/0.8. An absent page scored 0/0, retained its denominator and had text edit
distance 1. Empty gold or an unavailable renderer invalidated the evaluator run.
These fixtures were synthetic, never corpus gold. **Reading-order qualification
remained open:** the perfect table fixture produced gold order `[1,2,3]` and
predicted order `[1,2]`, with edit distance 1/3, because the upstream scorer omitted
the table from predicted order. BLEU and METEOR offline checks returned 1 and
0.9976851851851852 respectively; blocked NLTK index attempts did not supply data.

## Historical PDF pairing findings

All 210 frozen slices were readable, unencrypted single-page PDFs. They required
no parser repair, had rotation 0, matched image/annotation dimensions at 200 DPI
and had no annotation polygons outside the image. 207 had non-whitespace native
text; three did not. Missing native text alone did not prove a scientific scan.

Estimated translation offsets were zero. Median unshifted SSIM was about 0.99849;
209 pages were at least 0.98155. One actual content mismatch remained:
`scihub_c2gc35284b.pdf_6.jpg` had Table 1's body blanked in the frozen image, while
the PDF rendered the full table. The image gold had no table-body annotation.
Those inputs were not interchangeable complete-page gold. The implementing agent
visually inspected the mismatch; no independent human review was established.
The 210-page denominator was retained.

The historical render PNGs, native text, normalized polygons, transforms, source
hashes and page diagnostics were recorded under
`.artifacts/research-toolchain-p3/pdf-slices-audit/`. The retained findings JSON
records the mismatch and exceptions, but does not replace those source artifacts.

No complete scientific-PDF qualification, original-paper identity count,
cross-page table gold, independent reviewer attestation or verified training
holdout was established. On 2026-11-25 the user skipped additional scientific-scan,
cross-page-gold and independent-review work; those categories remain unverified.

## Historical inference and quality interpretation

The 347-page comparison used two MLX arms. Agreement between them could not
establish independent official PyTorch implementation parity. Other builds and
tests ran on the same host, so latency and peak-memory observations reflected
mixed load and did not qualify an exclusive-host P95 performance gate.

The scoring protocol distinguished independent CER/WER from official normalized
`Edit_dist`, whose denominator is the longer of gold and prediction. Independent
text scoring retained all mapped nonempty gold text, including captions, headers,
footers, footnotes and page numbers. It used one-to-one raw-character edit-cost
matching within explicit families, with unmatched predictions counted as
insertions. Only Unicode NFC and whitespace collapse normalized independent
text; punctuation, case, Markdown and inline LaTeX remained literal. Chinese
whitespace-token WER was not segmented-language WER.

All 347 pages remained in reports, with invalid model output treated as empty
prediction and all gold deletions retained. Geometry used maximum-IoU matching
within families at IoU >= 0.5. Unmatched predictions were diagnostic evidence,
not proof of hallucination. 669 text blocks lacked explicit order; no synthetic
order was invented. Missing gold identities, rendering failures, scorer errors,
timeout fallbacks or changed denominators invalidated official acceptance.

The empty-prediction baseline recorded 2,240 official text identities, 597 formula
identities on 56 pages and 323 table identities on 227 pages, with nonempty gold
glyph rendering and CDM/TEDS zero. These were applicable scorer rows, not every
raw annotation. The original long-running baseline loaded an earlier runner;
its completion hash could not identify that in-memory implementation after the
file changed. A separate historical re-audit recorded source drift and reported
`qualified-gold-denominator`; the original evidence was not rewritten.

V2 required both original three-page official-PyTorch-versus-MLX comparisons and
the complete 347-page quantization comparison. It bound original decoded pixels,
raw outputs and gold identities. Formula identity audits also bound exact gold
string hashes and multiplicities because the upstream matcher changed index
spaces. These safeguards and the margins in [the acceptance protocol](#historical-quality-acceptance-v2) remain
historical protocol definitions. They do not provide a current scoring gate,
automatically enable parsing or establish new model qualification.

## Historical quality acceptance v2

The user explicitly approved replacing the agent's stricter literal-content
gate with the original plan's quality margins and source-localization checks.
This decision was made after observing v1's one-of-three exact-parity failure.
The v1 contract, failed result and pixel diagnostic are preserved unchanged.
Passing v2 must not be reported as passing v1. The retained contract is
[`acceptance-v2.json`](acceptance-v2.json), committed before computing its scores.

There are two complementary comparisons. The three originally frozen pages
compare official PyTorch MPS BF16 against both MLX BF16 and MLX 8-bit, using the
same upstream gold. The full 347-page cohort compares MLX BF16 against MLX
8-bit. Both retain all pages, invalid-output deletions and extra predictions.
The three-page check is a limited independent implementation sample; it does
not become a 347-page independent official reference or a training holdout.

For every comparison, CER may increase at most 0.005; official CDM and TEDS may
decrease at most 0.01. Existing scorer normalization and matching remain frozen.
CER uses the gold denominator and counts insertions; upstream normalized edit
distance is not substituted. Missing gold identities, renderer failure or
scorer timeout invalidate a run. Absolute gold scores and WER remain visible.

Location checks retain the existing maximum-IoU family assignment at IoU >= 0.5.
They compare recall and precision overall and for formula, table, visual and
caption families (maximum 0.01 decrease). Mean signed center offset must remain
within 0.01 of page width/height, with at most 0.002 change relative to reference.
Missing regions remain in denominators; no clipping or offset correction is
allowed. Families with gold and no matches fail. These statistics do not certify
every generated block as a precise quotation: P4 must keep source-region
verification explicit and refuse unsupported precision claims.

Reading order uses pairwise inversions of geometry-matched blocks with explicit
numeric gold order, including formulas and tables. Tied gold orders are not
ordered artificially. Inversion rate may increase at most 0.01 and explicit-order
coverage may decrease at most 0.01. Empty denominators cannot pass. The official
reading-order metric remains diagnostic because its perfect table fixture fails.

All three comparisons must pass before quality qualification. Worker lifecycle,
PDF/source mapping and P4 provenance are additional requirements. V2 does not
authorize automatic model adoption or claim isolated performance. The skipped
scan/cross-page/manual-review coverage and known PDF/image content mismatch
remain explicit limitations. The historical protocol operated on frozen inference
outputs without modifying them. Removing its scorer does not change the current
OCR model installation or inference lifecycle, and does not requalify any prior
result.

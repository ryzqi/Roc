# Ovis 8-bit decoder experiment records

This directory retains frozen decoder experiment contracts and historical
findings. The official scorer and candidate/sample/backend scoring entry points
have been removed; this checkout cannot rerun their quality comparisons. Existing
corpora, saved inference, results and receipts are outside this cleanup scope.
Their historical paths do not imply that the artifacts are present in a given
checkout. See the [evaluation record index](../ovis-evaluator/README.md).

The JSON files retain their original bytes, including hashes and paths of removed
scorer implementations. Those references identify historical evidence and are
not current execution instructions. Production OCR remains on its existing
[installation and inference lifecycle](../../docs/research-ovis-lifecycle.md).

## Twenty-page 1.03 sample

[`sample-20-1.03.json`](sample-20-1.03.json) superseded the interrupted 347-page
[`candidate-1.03.json`](candidate-1.03.json) run at the user's request. Its seven
anchors cover the three independent backend inputs, both caption regressions,
formula-number separation and repeated output. Thirteen other pages were
selected by fixed SHA256 ordering before inspecting new sample results. No page
substitution or omission was permitted. This was an observed regression sample,
not a held-out or full-cohort qualification.

The historical protocol compared saved BF16 output with the 8-bit candidate on
exactly those twenty pages, using v3 semantic formula regions and unchanged
CER/CDM/TEDS, source and order thresholds. Its backend comparison reused three
pages from the sample. Original denominator audits and failed results remained
part of the record. The formula-region policy is described in
[FORMULA-REGIONS.md](FORMULA-REGIONS.md).

## Full-cohort 1.05 experiment

The original 347-page 8-bit evaluation failed. Its outputs and acceptance contract
were retained. [`candidate-1.05.json`](candidate-1.05.json) defined a separate
full-cohort run with a 1.05 repetition penalty and unchanged 20-token repetition
context. A known failure page and three exploratory controls informed that
setting; it was not a held-out quality result. The historical full-cohort run
completed, but completion alone did not establish quality acceptance.

The protocol compared every candidate page with the original BF16 reference,
retaining invalid pages as empty predictions. Changing the decoder also required
comparison with independent official PyTorch MPS output.
[`backend-1.05.json`](backend-1.05.json) pinned the original three-page backend
cohort, reference score, source-image associations and unchanged v2 margins.

Backend pages came from the complete 347-page candidate run in original order
(`scientific-006`, `scientific-005`, `scientific-001`). Settings, completion
accounting and hashes were verified before selection. Original PNG reference
images and candidate JPEG images had to decode to identical RGB pixels. Raw
output drift invalidated the run; model failures stayed in the denominator and
exploratory controls could not replace pages. Evaluator/runtime/input failures
were distinct from model quality scores.

Both candidate comparisons, source provenance and actual resource qualification
were prerequisites in the historical protocol. They did not automatically enable
the application parser. The prior exact-content failure and full-cohort failures
remain part of the recorded findings. Scientific-scan, cross-page gold and device
coverage were not established. Current structural replay can validate saved
candidate output without loading the retired scorer; it does not re-establish
these quality measurements.

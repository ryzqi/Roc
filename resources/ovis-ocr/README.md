# OvisOCR3 production model

Production downloads prequantized `fwgpiyawudk/OvisOCR3-mlx-8bit` at revision
`702a71f233a208be050b12779ee29fdd1eb2dab3`, using `prequantized.lock.json`.
It does not run local conversion. Roc’s model settings own installation, progress,
cancellation and removal; the installed model is separate from the application.
Only `parse.py`, `prequantized.lock.json`, `requirements.in` and `requirements.lock`
are packaged. The current pinned wheels require Apple Silicon and macOS 15+.
See the [installation contract](../../docs/research-ovis-lifecycle.md) and
[production installation and functional evidence](../../docs/research-ovis-adaptation.md)
for the scope of the recorded checks.

## Development and evaluation

- [Pinned distribution and hashes](prequantized.lock.json)
- [OCR source and geometry contract](../../docs/research-ovis-source-contract.md)
- [Evaluation protocol and retained artifacts](../../evaluation/ovis-evaluator/README.md)

The earlier local conversion and paired BF16/8-bit experiment are documented at the
[baseline commit](https://github.com/ryzqi/Roc/blob/240fea6d1808acfd9a9c1151cec4b9f13aed1de4/resources/ovis-ocr/README.md#historical-local-conversion-experiment).

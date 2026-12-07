# OvisOCR3 production model

Production downloads the public prequantized `arlenecc/OvisOCR3-0.8B-MLX-4bit` at revision
`e322b68bca200f40d50147678e6ce6a00e01b700`, using `prequantized.lock.json`.
This source supports anonymous download, with official prompts and BF16 vision tensors.
Model metadata comes from the source lock and each installation's receipt, with no
repository or revision whitelist. File hashes and metadata agreement remain required.
Model changes do not transfer historical quality scores to the new weights.
It does not run local conversion. Roc’s model settings own installation, progress,
cancellation and removal; the installed model is separate from the application.
Only `parse.py`, `prequantized.lock.json`, `requirements.in` and `requirements.lock`
are packaged. The current pinned wheels require Apple Silicon and macOS 15+.
See the [installation contract](../../docs/research-ovis-lifecycle.md) and
[production source boundary and verification entry points](../../docs/research-ovis-source-contract.md).

## Development and evaluation

- [Pinned distribution and hashes](prequantized.lock.json)
- [OCR source and geometry contract](../../docs/research-ovis-source-contract.md)
- [Historical evaluation records](../../evaluation/ovis-evaluator/README.md)

The historical official scorer and its dedicated dependencies have been removed.
Frozen JSON contracts remain available to inference and structural replay;
existing corpora and result evidence are outside that cleanup scope. Historical
quality scores cannot be recomputed with the current checkout. Production OCR
continues to use its uv-managed Python 3.14.10 installation.

The earlier local conversion and paired BF16/8-bit experiment are documented at the
[baseline commit](https://github.com/ryzqi/Roc/blob/240fea6d1808acfd9a9c1151cec4b9f13aed1de4/resources/ovis-ocr/README.md#historical-local-conversion-experiment).

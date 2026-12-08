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
- [OCR corpus preparation and qualification](../../evaluation/corpora/ovis-ocr/README.md)

Production OCR uses its uv-managed Python 3.14.10 installation. Functional
verification checks source integrity and parsing behavior; model quality requires
independent scientific evaluation with qualified inputs.

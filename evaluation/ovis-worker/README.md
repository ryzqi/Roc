# Ovis worker qualification and decode experiments

The P3 probe and full-inference records below are historical. Their scripts require
the original full installation (`source/`, `model-8bit/`, `runtime/`) and the exact
receipt frozen by `evaluation/ovis-pytorch-reference/parity.json`. Set
`OVIS_LEGACY_INSTALLATION` to that preserved installation. The current production
prequantized generation has a different contract; see [the source
contract](../../docs/research-ovis-source-contract.md) and
[lifecycle](../../docs/research-ovis-lifecycle.md). Do not replace historical pins
with a current receipt to make a replay pass.

The [decode comparison](#single-model-decode-comparison) and
[installation verification](#full-installation-verification) below target the current
installation contract. Commands run from the repository root; recorded results are
observations from the stated experiment, not fresh checks of the working tree.

## Historical P3 isolation probe

This probe uses the production `runResearchProcess` supervisor, process resource
admission and deny-default Seatbelt profile. It does not register a parser, enable
full parsing or qualify model accuracy.

```sh
node evaluation/ovis-worker/probe.mjs \
  "$OVIS_LEGACY_INSTALLATION" \
  .artifacts/research-toolchain-p3/worker-sandbox-first.json
```

The installation receipt is bound to the already frozen three-page reference
configuration. The probe verifies the entire installed MLX runtime file set,
modes, hashes and link targets, the base interpreter and its shared library. It
compares the complete Python code tree before/after execution. Python starts
with `-I -S -B`; only the pinned runtime site-packages directory is added
explicitly, without executing site startup hooks.

Only the runtime, base Python, macOS system libraries and a private job directory
are readable. Only the private job directory is writable. A real readable
outside fixture and listening loopback socket establish that refusal is due to
the sandbox, rather than a missing file or unavailable server. Outside file
read/write, network, an unapproved executable, `setsid` and `setpgid` must all
fail with an access error. The same MLX computation must fail without the GPU
grant and succeed with it, using the existing three IOKit user client classes.
No ordinary Python experiment permission is changed.

On the tested M1 Pro / 32 GiB / macOS 27.2.1 machine all checks passed. MLX 0.32.5
performed an actual Metal reduction with the expected result. The receipt at
`.artifacts/research-toolchain-p3/worker-sandbox-first.json` records the runtime
code hash, resource samples and admission times. This small computation is not
evidence that a complete model invocation fits within this sandbox or memory
budget. Full model, cancellation and repeated-load qualification remain separate.

MLX 0.32.5 documents `set_memory_limit` as a **guideline**, not a hard allocation
limit. The probe records this explicitly. Process RSS and CPU are separately
monitored by Roc. Temporary jobs and denial fixtures are removed on completion;
the evidence JSON is retained and cannot be overwritten by the command.

## Historical complete 8-bit inference

```sh
node evaluation/ovis-worker/infer.mjs \
  "$OVIS_LEGACY_INSTALLATION" \
  .artifacts/research-toolchain-p3/worker-full-scoped-cache
```

The complete model initially failed because Metal dynamically compiles kernels
through Apple's MTLCompilerService, whose module cache is outside the job.
`MTL_SHADER_CACHE_PATH` and `CLANG_MODULE_CACHE_PATH` did not redirect that cache
on the tested machine. The worker now selects a private Darwin cache suffix
before importing MLX. The supervisor permits compiler read/write extensions
only for that explicitly writable cache and only for GPU jobs. Other writable
paths and ordinary experiment jobs cannot issue extensions. The existing
file/byte limits cover the cache. Its sole permitted symlink form is Metal's
transient `com.apple.metalfe/.../*.pcm.lock` pointing to a hexadecimal lock name
in the same directory; the auditor never follows the target.

All four real model scenarios passed on this machine: two identical pages in
one model load with identical raw hashes and EOS, cancellation after generated
bytes, termination at a monitored 128 MiB RSS boundary, and successful restart
after both failures. Every worker exited. The pinned inference script, receipt
and runtime code hash were unchanged. The private job and cache were removed;
outputs and the report remain under the command's output directory.

The first successful pair took 36.29 / 25.49 seconds per page, with 1.41 seconds
for model loading and sampled peak process RSS of 1,775,419,392 bytes. These are
mixed-host-load observations, not performance qualification. The 4 GiB MLX
allocation guideline and 6 GiB monitored worker RSS limit do not bound the
system compiler service or establish support for lower-memory Macs. This
one-page repeated fixture qualifies the worker lifecycle, not corpus accuracy.

Checks from the repository root:

```sh
pnpm build
node --test tests/integration/research-metal-compiler.test.mjs
node --test tests/integration/research-process-resources.test.mjs \
  tests/integration/research-process-guard.test.mjs \
  tests/unit/research-compute-policy.test.mjs
```

Build passed; native Metal tests passed 3/3; supervisor regressions passed 29/29.
The native tests directly check extension refusal, compile and execute a real
32-element Metal kernel, and reject lock targets outside the cache and output
symlinks. A separate MLX custom-kernel probe also passed alongside filesystem,
network, executable and process-group denial checks. Evidence is retained in
`metal-compiler-tests-final.log`, `metal-cache-supervisor-regressions.log`,
`build-metal-cache.log` and `metal-cache-lock-scoped.json` under the P3 artifacts.

## Single-model decode comparison

Run from the repository root on an Apple Silicon Mac with the prepared Ovis 8-bit
installation. Each command creates a new output directory. The installation uses
its pinned Python, MLX and model files. The worker verifies the installation and
fixture hashes, denies network access and writes the Metal compiler cache under a
private Darwin cache suffix.

```sh
pnpm python -B evaluation/ovis-worker/compare_decode.py "$OVIS_INSTALLATION" /private/tmp/ovis-pair --batch-size 2
pnpm python -B evaluation/ovis-worker/compare_decode.py "$OVIS_INSTALLATION" /private/tmp/ovis-pair-equal-size --batch-size 2 --same-shape
pnpm python -B evaluation/ovis-worker/compare_decode.py "$OVIS_INSTALLATION" /private/tmp/ovis-single --batch-size 1
pnpm python -I -B -m unittest discover -s evaluation/ovis-worker -p 'test_compare_decode.py'
```

Set `OVIS_INSTALLATION` to the active generation directory containing `receipt.json`,
`model-8bit/` and `runtime/`, as selected by `ovisocr3/active.json`; do not pass the
model-store parent directory. The probe loads the model once. It compares the production
`stream_generate` call with the pinned low-level `BatchGenerator` using greedy
decoding and `compute_logprobs=False`. Both use the same formatted prompt, 16,384
token budget, EOS set, pixel limits and repetition penalty. Each candidate row
gets the image's own vision embeddings, attention mask, positional inputs,
penalty state and detokenizer. A row UID identifies its original page through
completion. With two rows, `--prefill-size 1` tests serial prefills followed by
concurrent decoding. `--same-shape` pads the short page with white margins for
an equal-resolution comparison.

The two fixed synthetic PNGs contain short prose and a small table. Each pair of
measured runs follows a warmup for each mode. Alternate rounds reverse the
order of the pages and the modes. The report records first token and completion
times from the start of the pair, MLX peak bytes, sampled worker RSS, fixture and
runtime identities, and warm pair throughput. The output directories retain
each row's UTF-8 and full token IDs including EOS. Exit status 2 records a
baseline validity, repeatability or candidate equivalence failure. The
`comparison.json` file and per-page outputs remain available for inspection.

On 2026-12-02, an M1 Pro with 32 GiB, macOS build 26B131, MLX 0.32.5 and
mlx-vlm 0.8.1 produced the following results for the original mixed-size pages.
The first stream pair included cold Metal execution and took 13.26 seconds.
All three stream runs agreed on every token and raw byte.

| Decode mode | Page-pair seconds | First title box on the table page |
| --- | --- | --- |
| Production stream, warm | 8.21, 8.29 | `[41, 48, 543, 86]` |
| Two-row prefill and decode, forward and reverse page order | 8.47, 7.89 | `[40, 48, 546, 87]` |
| Single-row prefill, two-row decode | 7.88 | `[40, 48, 546, 87]` |

The short page matched on all 187 tokens. On the 426-token table page, both
two-row modes changed token 15 from ID 16 to ID 15. Both retained the official
EOS 248046 and produced valid JSON. Several block coordinates changed. With two-row
prefill the table page's raw SHA-256 was
`87575ab98351018119197a9c5831a8f396f0432a39af124729c2046e32e964c9` in
both orders. The stream produced
`86a436b01fb63c8aebb420bf9ce488b49bbdd168332319ab40b2ee62b46d1c4e`.
This rules out transparently selecting this candidate for mixed-size pages on
the tested installation. The timings describe this pair under the observed host
load. The same backend's single-row candidate preserved the outputs on both
pages and measured 90.6–91.8 output tokens per second during decoding, compared
with 104.5–105.9 for the production stream.

In the equal-resolution rerun, each 880 × 1100 image produced 1,264 prompt
tokens. All three stream runs agreed. All three two-row runs reproduced the
same title-box change on the table page, starting at token 15, including after
reversing the row order. The candidate raw hash for this page was
`2185dd2f162f3e6175be6cf84e30829113cf0b895dd0d557c53bdd3a949c1309`.
Across two warm pairs per mode, median pair time fell from 6.494 to 6.094
seconds, a 6.57% increase in throughput. With the short page submitted first
its completion time rose from 2.398 to 3.804 seconds. Peak MLX allocations rose
from 2.12 to 2.24 GiB. Equal input dimensions and prompt lengths still changed
the recovered layout on this model and machine.

## Full installation verification

From the repository root, run the following read-only comparison against the selected local installation. Set `ROC_OVIS_VERIFY_MODELS` if the model root differs from `~/.roc/research-models`. It compiles the previous verifier and the working tree in memory. The first two inspections warm both versions. The remaining eight run in ABBA and BAAB order, with the OS file cache warm.

```sh
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {build} from 'esbuild';
const source = 'src/main/plugins/research/ovis-model-store.ts';
const previous = execFileSync('git', ['show', '46822f654ebc5b2b945e7dc381c52d4e60338ce4:' + source], {encoding: 'utf8'});
async function verifier(contents) {
  const result = await build({stdin: {contents, loader: 'ts', resolveDir: dirname(resolve(source))},
    bundle: true, platform: 'node', format: 'esm', target: 'node22', write: false});
  const module = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
  return module.inspectOvisInstallation;
}
const inspect = {A: await verifier(previous), B: await verifier(await readFile(source, 'utf8'))};
const models = process.env.ROC_OVIS_VERIFY_MODELS ?? join(homedir(), '.roc', 'research-models');
const store = resolve(models, 'ovisocr3'), selector = join(store, 'active.json');
const selection = await readFile(selector, 'utf8'), {generation, pythonBase, identity} = JSON.parse(selection);
const root = join(store, generation), input = {root, pythonBase, identity, inferenceScript: join(root, 'spec', 'parse.py')};
let reference;
for (const mode of 'ABABBABAAB') {
  const signal = new AbortController().signal, cpuStart = process.cpuUsage(), start = performance.now();
  const result = await inspect[mode](input, signal);
  const wallMs = performance.now() - start, cpu = process.cpuUsage(cpuStart);
  reference ??= result;
  assert.deepEqual(result, reference);
  assert.equal(await readFile(selector, 'utf8'), selection);
  console.log({mode, wallMs, cpuMs: (cpu.user + cpu.system) / 1000, entries: result.entries, bytes: result.bytes});
}
JS
```

On an M1 Pro with 32 GiB, macOS 27.2.1 (26B131), Electron 45.5.0 and Node 24.22.3, the installation contained 16,591 entries and 1,737,793,431 recorded file bytes. Of its 14,556 regular files, 13,768 were at most 64 KiB. The four measured inspections per version had median wall times of 3.057 s and 2.106 s, and process CPU times of 5.093 s and 2.171 s. Each inspection returned the same model identity, paths, inventory count and byte count. The timed call ends before model loading and PDF inference.

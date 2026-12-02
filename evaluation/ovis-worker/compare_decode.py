"""Compare the pinned Ovis stream with per-row token evidence from BatchGenerator."""

from __future__ import annotations

import argparse
import ctypes
from dataclasses import dataclass, field
import hashlib
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import tempfile
import time
from typing import Any

HERE = Path(__file__).resolve().parent
PARSER = HERE.parents[1] / "resources/ovis-ocr/parse.py"
FIXTURES = {
    "short": "76849665722c45b654bf42dc31107345f30aa35f5c3cdeca1f34cd107bc457b8",
    "dense": "f837b1b414c1c4c54bde2673a9f342783b26d81cdf5fded895b01127e49ae3e7",
}


@dataclass
class PageResult:
    ids: list[int]
    raw: str
    reason: str
    prompt_tokens: int
    first: float
    end: float


@dataclass
class BatchRow:
    page: Path
    decoder: Any
    prompt_tokens: int
    ids: list[int] = field(default_factory=list)
    segments: list[str] = field(default_factory=list)
    first: float | None = None


def stream_page(model, processor, prompt, page, settings, start):
    from mlx_vlm.generate import stream_generate

    segments = []
    first = None
    last = None
    for step in stream_generate(model, processor, prompt, image=[str(page)], **settings):
        if first is None:
            first = time.perf_counter() - start
        segments.append(step.text)
        last = step
    if last is None or last.generation_tokens != len(last.token_ids):
        raise ValueError("Missing stream token evidence")
    return {page: PageResult(last.token_ids, "".join(segments), last.finish_reason,
                             last.prompt_tokens, first, time.perf_counter() - start)}


def batch_pages(model, processor, prompt, pages, settings, eos, prefill_size, start):
    from mlx_vlm.generate import BatchGenerator
    from mlx_vlm.generate.ar import make_logits_processors
    from mlx_vlm.generate.dispatch import _prepare_generation_inputs
    from mlx_vlm.tokenizer_utils import make_streaming_detokenizer

    gen = BatchGenerator(model.language_model, processor, stop_tokens=set(eos), greedy_sampling=True,
                         prefill_batch_size=prefill_size, completion_batch_size=len(pages), compute_logprobs=False)
    rows, complete = {}, {}
    try:
        for page in pages:
            pixels = {key: settings[key] for key in ("min_pixels", "max_pixels")}
            ids, values, mask, extra = _prepare_generation_inputs(model, processor, prompt, [str(page)], None, None, pixels)
            embeddings = model.get_input_embeddings(ids, values, mask=mask, **extra)
            inputs = {**extra, **{key: value for key, value in embeddings.to_dict().items() if value is not None}}
            penalties = make_logits_processors(repetition_penalty=settings["repetition_penalty"],
                                               repetition_context_size=settings["repetition_context_size"])
            uid, = gen.insert(ids, settings["max_tokens"], prompt_kwargs=[inputs],
                              logits_processors=[penalties], attention_mask=mask)
            rows[uid] = BatchRow(page, make_streaming_detokenizer(processor), ids.size)
        while gen.has_work:
            _, responses = gen.next()
            for response in responses:
                row = rows[response.uid]
                if row.first is None:
                    row.first = time.perf_counter() - start
                row.ids.append(response.token)
                if response.finish_reason != "stop":
                    row.decoder.add_token(response.token, skip_special_token_ids=[])
                    row.segments.append(row.decoder.last_segment)
                if response.finish_reason is not None:
                    row.decoder.finalize()
                    row.segments.append(row.decoder.last_segment)
                    complete[row.page] = PageResult(row.ids, "".join(row.segments), response.finish_reason,
                                                    row.prompt_tokens, row.first, time.perf_counter() - start)
                    del rows[response.uid]
        if rows or set(complete) != set(pages):
            raise ValueError("Batch did not finish every inserted row")
        return complete
    finally:
        gen.close()


def first_difference(expected, actual):
    for index, (left, right) in enumerate(zip(expected, actual)):
        if left != right:
            return {"offset": index, "expected": left, "actual": right}
    if len(expected) != len(actual):
        index = min(len(expected), len(actual))
        return {"offset": index, "expected": expected[index] if index < len(expected) else None,
                "actual": actual[index] if index < len(actual) else None}
    return None


def compare_page(ovis, directory, page, result, expected, eos):
    _, errors = ovis.validate_document(result.raw)
    stop = ovis.termination(result.reason, result.ids, len(result.ids), eos)
    errors.extend(stop["errors"])
    token_path = directory / f"{page.stem}.tokens.json"
    raw_path = directory / f"{page.stem}.raw.txt"
    ovis.write_json(token_path, result.ids)
    raw_path.write_bytes(result.raw.encode("utf-8"))
    difference = first_difference(expected.ids, result.ids)
    matches = (difference is None and expected.raw == result.raw and expected.reason == result.reason
               and expected.prompt_tokens == result.prompt_tokens and not errors)
    decode_seconds = result.end - result.first
    return {"page": page.stem, "matchesBaseline": matches, "firstTokenDifference": difference,
            "errors": errors, "termination": stop, "rawSha256": ovis.digest(raw_path),
            "tokenFileSha256": ovis.digest(token_path), "generationTokens": len(result.ids),
            "promptTokens": result.prompt_tokens, "firstTokenSeconds": result.first, "completedSeconds": result.end,
            "postFirstTokenRate": (len(result.ids) - 1) / decode_seconds if decode_seconds > 0 else None}


def fixture_pages(ovis, output, same_shape):
    from PIL import Image

    pages = [HERE / "fixtures" / f"{name}.png" for name in FIXTURES]
    for page in pages:
        if ovis.digest(page) != FIXTURES[page.stem]:
            raise ValueError(f"Fixture bytes changed: {page.name}")
    if same_shape:
        # Keep the pixels and origin of the short-page content, adding white margins.
        with Image.open(pages[0]) as short, Image.open(pages[1]) as dense:
            padded = Image.new("RGB", dense.size, "white")
            padded.paste(short)
            pages[0] = output / "short-padded.png"
            padded.save(pages[0])
    images = []
    for page in pages:
        with Image.open(page) as image:
            images.append({"page": page.stem, "sha256": ovis.digest(page), "dimensions": image.size})
    return pages, images


def worker(args):
    sys.path.insert(0, str(PARSER.parent))
    sys.path.append(str(args.installation / "runtime/lib/python3.14/site-packages"))
    import parse as ovis

    ovis.require_offline()
    model_path, prompt, receipt = ovis.verify_installation(args.installation)
    libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    libc._set_user_dir_suffix.argtypes = [ctypes.c_char_p]
    if libc._set_user_dir_suffix(args.metal_suffix.encode()) != 1:
        raise RuntimeError("Could not select private Metal compiler cache")
    import mlx.core as mx
    from mlx_vlm import load
    from mlx_vlm.prompt_utils import apply_chat_template

    pages, images = fixture_pages(ovis, args.output, args.same_shape)
    mx.set_default_device(mx.gpu)
    mx.set_memory_limit(4 * 1024**3)
    mx.set_cache_limit(64 * 1024**2)
    mx.random.seed(0)
    start = time.perf_counter()
    model, processor = load(str(model_path), strict=True, lazy=False, trust_remote_code=False, local_files_only=True)
    mx.synchronize()
    load_seconds = time.perf_counter() - start
    eos = ovis.strict_json((model_path / "generation_config.json").read_text())["eos_token_id"]
    if eos != [248044, 248046]:
        raise ValueError("Official EOS IDs changed")
    processor.tokenizer.stopping_criteria.eos_token_ids = eos.copy()
    formatted = apply_chat_template(processor, model.config, prompt, num_images=1, enable_thinking=False, add_generation_prompt=True)
    settings = dict(temperature=0.0, max_tokens=ovis.MAX_TOKENS, enable_thinking=False, min_pixels=ovis.MIN_PIXELS,
                    max_pixels=ovis.MAX_PIXELS, skip_special_tokens=False, repetition_penalty=1.03, repetition_context_size=20)
    schedule = [("stream", pages, True), ("candidate", pages, True)]
    for index in range(args.rounds):
        if index % 2 == 0:
            schedule.extend((("stream", pages, False), ("candidate", pages, False)))
        else:
            schedule.extend((("candidate", pages[::-1], False), ("stream", pages[::-1], False)))
    baseline, samples = {}, []
    for index, (mode, order, warmup) in enumerate(schedule):
        if any(ovis.digest(page) != image["sha256"] for page, image in zip(pages, images)):
            raise ValueError("Input bytes changed during comparison")
        directory = args.output / f"{index:02d}-{mode}"
        directory.mkdir()
        width = 1 if mode == "stream" else args.batch_size
        result = {}
        mx.synchronize()
        mx.clear_cache()
        mx.reset_peak_memory()
        start = time.perf_counter()
        with ovis.RssSampler() as rss:
            for offset in range(0, len(order), width):
                group = order[offset:offset + width]
                mx.clear_cache()
                mx.random.seed(0)
                if mode == "stream":
                    result.update(stream_page(model, processor, formatted, group[0], settings, start))
                else:
                    result.update(batch_pages(model, processor, formatted, group, settings, eos, args.prefill_size, start))
                mx.synchronize()
        elapsed = time.perf_counter() - start
        if not baseline:
            baseline = result.copy()
        details = [compare_page(ovis, directory, page, result[page], baseline[page], eos) for page in order]
        sample = {"mode": mode, "warmup": warmup, "seconds": elapsed, "peakMlxBytes": mx.get_peak_memory(),
                  **rss.report(), "pages": details}
        ovis.write_json(directory / "result.json", sample)
        samples.append(sample)
        equal = all(page["matchesBaseline"] for page in details)
        print(f"{directory.name} {elapsed:.3f}s, matches baseline: {equal}", flush=True)

    medians = {mode: statistics.median(item["seconds"] for item in samples if item["mode"] == mode and not item["warmup"])
               for mode in ("stream", "candidate")}
    matches = {mode: all(page["matchesBaseline"] for item in samples if item["mode"] == mode for page in item["pages"])
               for mode in ("stream", "candidate")}
    report = {"schemaVersion": 1, "hardware": subprocess.check_output(["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
              "unifiedMemoryBytes": int(subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"], text=True)),
              "osBuild": subprocess.check_output(["/usr/bin/sw_vers", "-buildVersion"], text=True).strip(),
              "modelRevision": ovis.REVISION, "installationReceiptSha256": ovis.digest(args.installation / "receipt.json"),
              "dependencies": receipt["dependencies"], "probeSha256": ovis.digest(Path(__file__)),
              "parserSha256": ovis.digest(PARSER), "formattedPromptSha256": hashlib.sha256(formatted.encode()).hexdigest(),
              "settings": settings, "seed": 0, "batchSize": args.batch_size, "prefillSize": args.prefill_size,
              "images": images, "loadSeconds": load_seconds, "samples": samples, "medianWarmPairSeconds": medians,
              "medianWarmThroughputChangePercent": 100 * (medians["stream"] / medians["candidate"] - 1),
              "baselineValidAndRepeatable": matches["stream"], "candidateMatchesBaseline": matches["candidate"]}
    ovis.write_json(args.output / "comparison.json", report)
    return 0 if all(matches.values()) else 2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("installation", type=Path)
    parser.add_argument("output", type=Path, help="new directory for raw UTF-8, token IDs and comparison.json")
    parser.add_argument("--batch-size", type=int, choices=(1, 2), default=2)
    parser.add_argument("--prefill-size", type=int, choices=(1, 2), help="defaults to batch size")
    parser.add_argument("--same-shape", action="store_true", help="pad the short page to the table page's dimensions")
    parser.add_argument("--rounds", type=int, default=2, help="measured paired rounds following warmups")
    parser.add_argument("--metal-suffix", help=argparse.SUPPRESS)
    args = parser.parse_args()
    args.installation = args.installation.resolve(strict=True)
    if args.output.is_symlink():
        parser.error("Choose a new output directory without an existing symlink")
    args.output = args.output.resolve()
    if args.output.is_relative_to(args.installation):
        parser.error("Choose an output directory outside the installation")
    args.prefill_size = args.prefill_size or args.batch_size
    if args.rounds < 1 or args.prefill_size > args.batch_size:
        parser.error("At least one round is required and prefill size must fit the batch")
    if args.metal_suffix:
        return worker(args)
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("The locked MLX backend requires Apple Silicon macOS")
    args.output.mkdir(mode=0o700)
    cache_parent = subprocess.check_output(["/usr/bin/getconf", "DARWIN_USER_CACHE_DIR"], text=True).strip()
    with (tempfile.TemporaryDirectory(prefix="roc-ovis-decode-", dir=cache_parent) as cache,
          tempfile.TemporaryDirectory(prefix="cache-", dir=args.output) as scratch):
        profile = '(version 1)(allow default)(deny network*)(deny file-write* (subpath (param "INSTALLATION")))'
        command = ["/usr/bin/sandbox-exec", "-D", f"INSTALLATION={args.installation}", "-p", profile,
                   str(args.installation / "runtime/bin/python"), "-I", "-S", "-B", "-X", "utf8", str(Path(__file__).resolve()),
                   str(args.installation), str(args.output), "--batch-size", str(args.batch_size),
                   "--prefill-size", str(args.prefill_size), "--rounds", str(args.rounds), "--metal-suffix", Path(cache).name]
        if args.same_shape:
            command.append("--same-shape")
        env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8", "HOME": scratch, "TMPDIR": scratch,
               "HF_HOME": scratch, "XDG_CACHE_HOME": scratch, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
               "HF_HUB_DISABLE_TELEMETRY": "1", "TOKENIZERS_PARALLELISM": "false"}
        return subprocess.run(command, cwd=scratch, env=env, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())

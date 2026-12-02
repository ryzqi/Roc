"""Verify parser integrity and streaming evidence without loading a model."""

import argparse
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("ovis_parse", Path(__file__).with_name("parse.py"))
parser = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parser)


class BeforeModelLoad(Exception):
    pass


class PageStreamTests(unittest.TestCase):
    def event(self, text, count, **extra):
        return SimpleNamespace(text=text, generation_tokens=count, prompt_tokens=100, prompt_tps=50, **extra)

    def test_text_is_visible_immediately_and_duplicate_final_count_does_not_extend_decode(self):
        end = self.event("]", 4, token_ids=[1, 2, 3, 4], finish_reason="length")
        events = [self.event("", 1), self.event("[", 2), self.event("中", 3), self.event("文", 4), end]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "page.raw.txt"
            with path.open("x", encoding="utf-8") as output:
                def stream():
                    yield events[0]
                    yield events[1]
                    self.assertEqual(path.read_text(encoding="utf-8"), "[")
                    yield events[2]
                    self.assertEqual(path.read_text(encoding="utf-8"), "[中")
                    yield events[3]
                    self.assertEqual(path.read_text(encoding="utf-8"), "[中文")
                    yield end

                with patch.object(parser.time, "perf_counter", side_effect=[1, 1.02, 1.04, 1.2]):
                    last, timing = parser.write_page_stream(stream(), output, 0.25)
            self.assertEqual(path.read_text(encoding="utf-8"), "[中文]")
        self.assertIs(last, end)
        self.assertEqual(timing["firstTokenSeconds"], 0.75)
        self.assertEqual(timing["backendPromptSeconds"], 2)
        self.assertAlmostEqual(timing["decodeSeconds"], 0.2)
        self.assertAlmostEqual(timing["decodeTokensPerSecond"], 15)

    def test_first_token_can_be_eos_or_no_token_can_be_generated(self):
        with patch.object(parser.time, "perf_counter", return_value=2):
            end = self.event("", 1, token_ids=[248046], finish_reason="stop")
            last, timing = parser.write_page_stream(iter([end]), Mock(), 1.5)
            self.assertIs(last, end)
            self.assertEqual((timing["firstTokenSeconds"], timing["decodeSeconds"], timing["decodeTokensPerSecond"]),
                             (0.5, 0, 0))
            empty = self.event("", 0, token_ids=[], finish_reason="length")
            empty.prompt_tps = 0
            last, timing = parser.write_page_stream(iter([empty]), Mock(), 1.5)
            self.assertIs(last, empty)
            self.assertTrue(all(value is None for value in timing.values()))
            with self.assertRaisesRegex(ValueError, "no token evidence"):
                parser.write_page_stream(iter(()), Mock(), 1.5)

    def test_cancellation_preserves_every_delivered_segment(self):
        def cancelled():
            yield self.event("[", 1)
            yield self.event("剩余", 2)
            raise KeyboardInterrupt()

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "partial.raw.txt"
            with path.open("x", encoding="utf-8") as output, \
                    patch.object(parser.time, "perf_counter", side_effect=[1, 1.01]), self.assertRaises(KeyboardInterrupt):
                parser.write_page_stream(cancelled(), output, 0.0)
            self.assertEqual(path.read_text(encoding="utf-8"), "[剩余")


class InstallationInventoryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        for area in ("runtime", "model-8bit", "spec"):
            (self.root / area).mkdir()
        executable = self.root / "runtime/python"
        executable.write_bytes(b"python")
        (self.root / "model-8bit/weights").write_bytes(b"weights")
        prompt = self.root / "model-8bit/prompts/document_structured.txt"
        prompt.parent.mkdir()
        prompt.write_text("prompt", encoding="utf-8")
        (self.root / "spec/prequantized.lock.json").write_text(
            json.dumps({"model": {"revision": parser.REVISION}}), encoding="utf-8")
        files = {}
        for folder, directories, names in os.walk(self.root):
            for name in directories + names:
                path = Path(folder) / name
                files[path.relative_to(self.root).as_posix()] = (
                    {"type": "directory"} if path.is_dir()
                    else {"type": "file", "sha256": parser.digest(path)})
        self.receipt = {"schemaVersion": 2, "status": "installed", "files": files,
                        "python": {"executableSha256": parser.digest(executable)}}
        self.write_receipt()
        for target, name, value in ((parser.platform, "python_version", lambda: "3.14.10"),
                                    (parser.sys, "prefix", str(self.root / "runtime")),
                                    (parser.sys, "executable", str(executable)),
                                    (parser, "PROMPT_SHA256", parser.digest(prompt))):
            self.enterContext(patch.object(target, name, value))
        self.enterContext(patch.object(parser.importlib.metadata, "version",
                                       side_effect=lambda name: {"mlx": "0.32.5", "mlx-vlm": "0.8.1"}[name]))

    def write_receipt(self):
        (self.root / "receipt.json").write_text(json.dumps(self.receipt), encoding="utf-8")

    def test_unrecorded_finder_metadata_preserves_verified_inventory(self):
        for area in ("", "runtime", "model-8bit", "model-8bit/prompts", "spec"):
            (self.root / area / ".DS_Store").write_bytes(b"Finder metadata")
        model, prompt, receipt = parser.verify_installation(self.root)
        self.assertEqual(model, self.root / "model-8bit")
        self.assertEqual(prompt, "prompt")
        self.assertEqual(receipt, self.receipt)

    def test_metadata_name_does_not_exempt_directories_links_or_other_files(self):
        for kind in ("directory", "symlink", "other"):
            with self.subTest(kind=kind):
                path = self.root / "runtime" / ("extra.py" if kind == "other" else ".DS_Store")
                if kind == "directory":
                    path.mkdir()
                elif kind == "symlink":
                    path.symlink_to(self.root / "runtime/python")
                else:
                    path.write_bytes(b"pass")
                try:
                    with self.assertRaisesRegex(ValueError, "Installation file set changed"):
                        parser.verify_installation(self.root)
                finally:
                    path.rmdir() if kind == "directory" else path.unlink()

    def test_recorded_metadata_and_payload_remain_hash_checked(self):
        metadata = self.root / "runtime/.DS_Store"
        metadata.write_bytes(b"pinned metadata")
        self.receipt["files"]["runtime/.DS_Store"] = {"type": "file", "sha256": parser.digest(metadata)}
        self.write_receipt()
        parser.verify_installation(self.root)
        metadata.write_bytes(b"changed metadata")
        with self.assertRaisesRegex(ValueError, "Installation file changed"):
            parser.verify_installation(self.root)
        metadata.write_bytes(b"pinned metadata")
        (self.root / "model-8bit/weights").write_bytes(b"changed weights")
        with self.assertRaisesRegex(ValueError, "Installation file changed"):
            parser.verify_installation(self.root)


class VerificationHandoffTests(unittest.TestCase):
    def test_bootstrap_result_is_consumed_once_and_direct_entry_still_verifies(self):
        root = Path("/installation")
        verified = (root / "model-8bit", "prompt", {})
        args = argparse.Namespace(installation=root, pages=Path("/pages.json"), output=Mock())
        args.output.mkdir.side_effect = BeforeModelLoad
        with patch.object(parser, "require_offline"), patch.object(parser, "read_pages", return_value=[]), \
                patch.object(parser, "verify_installation", return_value=verified) as verify:
            # Bootstrap validates before importing installed packages, then passes its result in-process.
            value = parser.verify_installation(root)
            with self.assertRaises(BeforeModelLoad):
                parser.parse_document(args, value, 0.25)
            self.assertEqual(verify.call_count, 1)
            verify.reset_mock()
            with self.assertRaises(BeforeModelLoad):
                parser.parse_document(args)
            verify.assert_called_once_with(root)

    def test_handoff_is_bound_to_root_and_cannot_be_requested_by_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            argv = ["parse.py", "--installation", str(root), "--pages", str(root / "pages.json"),
                    "--output", str(root / "out"), "--offline-worker"]
            verified = (root / "model-8bit", "prompt", {})
            with patch.object(parser.sys, "argv", argv), patch.object(parser.platform, "system", return_value="Darwin"), \
                    patch.object(parser.platform, "machine", return_value="arm64"), \
                    patch.object(parser, "parse_document", return_value=0) as parse, \
                    patch.object(parser.signal, "signal"), patch.object(parser.sys, "stderr"):
                self.assertEqual(parser.main_with_verified_installation(root, verified, 0.25), 0)
                self.assertIs(parse.call_args.args[1], verified)
                self.assertEqual(parse.call_args.args[2], 0.25)
                parse.reset_mock()
                with self.assertRaises(SystemExit):
                    parser.main_with_verified_installation(root / "other", verified, 0.25)
                parse.assert_not_called()
                with patch.object(parser.sys, "argv", [*argv, "--skip-verification"]):
                    with self.assertRaises(SystemExit):
                        parser.main()
                parse.assert_not_called()


if __name__ == "__main__":
    unittest.main()

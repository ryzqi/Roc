"""Verify parser integrity and streaming evidence without loading a model."""

import argparse
import copy
import hashlib
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

spec = importlib.util.spec_from_file_location("ovis_parse", Path(__file__).with_name("parse.py"))
assert spec is not None and spec.loader is not None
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
        self.prepare_installation()

    def prepare_installation(self, *, repository="Example_Org/document-model.v2", revision="a" * 40,
                             bits=4, group_size=64, vision_dtype="bfloat16", prompt="prompt"):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.model_name = f"model-{bits}bit"
        for area in ("runtime", self.model_name, "spec"):
            (self.root / area).mkdir()
        executable = self.root / "runtime/python"
        executable.write_bytes(b"python")
        model = self.root / self.model_name
        (model / "weights").write_bytes(b"weights")
        (model / "generation_config.json").write_text(json.dumps({"eos_token_id": [248044, 248046]}), encoding="utf-8")
        prompt_path = model / "prompts/document_structured.txt"
        prompt_path.parent.mkdir()
        prompt_path.write_bytes(prompt.encode("utf-8"))
        metadata = {"repository": repository, "revision": revision,
                    "quantization": {"bits": bits, "group_size": group_size, "mode": "affine"},
                    "visionDtype": vision_dtype}
        self.manifest = {"schemaVersion": 1, "model": {**copy.deepcopy(metadata), "files": [
            {"path": path, "size": (model / path).stat().st_size, "sha256": parser.digest(model / path)}
            for path in ("weights", "generation_config.json", "prompts/document_structured.txt")]}}
        (self.root / "spec/prequantized.lock.json").write_text(
            json.dumps(self.manifest), encoding="utf-8")
        files = {}
        for folder, directories, names in os.walk(self.root):
            for name in directories + names:
                path = Path(folder) / name
                files[path.relative_to(self.root).as_posix()] = (
                    {"type": "directory"} if path.is_dir()
                    else self.file_record(path))
        self.receipt = {"schemaVersion": 2, "status": "installed", "files": files,
                        "model": metadata, "dependencies": {"mlx": "0.32.5", "mlx-vlm": "0.8.1"},
                        "python": {"executableSha256": parser.digest(executable)}}
        self.write_receipt()
        for target, name, value in ((parser.platform, "python_version", lambda: "3.14.10"),
                                    (parser.sys, "prefix", str(self.root / "runtime")),
                                    (parser.sys, "executable", str(executable))):
            context = patch.object(target, name, value)
            context.start()
            self.addCleanup(context.stop)
        versions = patch.object(parser.importlib.metadata, "version",
                                side_effect=lambda name: {"mlx": "0.32.5", "mlx-vlm": "0.8.1"}[name])
        versions.start()
        self.addCleanup(versions.stop)

    def file_record(self, path):
        return {"type": "file", "size": path.stat().st_size, "sha256": parser.digest(path)}

    def write_receipt(self):
        (self.root / "receipt.json").write_text(json.dumps(self.receipt), encoding="utf-8")

    def write_manifest(self):
        path = self.root / "spec/prequantized.lock.json"
        path.write_text(json.dumps(self.manifest), encoding="utf-8")
        self.receipt["files"]["spec/prequantized.lock.json"] = self.file_record(path)
        self.write_receipt()

    def test_alternative_model_metadata_and_prompt_are_accepted(self):
        for bits, group_size, vision_dtype in ((1, 1, "bfloat16"), (6, 128, "float16"), (16, 32, "float32")):
            with self.subTest(bits=bits, group_size=group_size, vision_dtype=vision_dtype):
                task_prompt = f"结构化文档 {bits}\r\nReturn document blocks.\r\n"
                self.prepare_installation(repository="Different.Owner_2/new-model.v3", revision="c" * 40,
                                          bits=bits, group_size=group_size, vision_dtype=vision_dtype,
                                          prompt=task_prompt)
                model, prompt, receipt = parser.verify_installation(self.root)
                self.assertEqual(model, self.root / f"model-{bits}bit")
                self.assertEqual(prompt, task_prompt)
                self.assertEqual(receipt, self.receipt)

    def test_informational_metadata_and_recorded_auxiliary_files_are_accepted(self):
        self.receipt["model"]["license"] = "receipt information"
        self.manifest["model"]["license"] = "source information"
        self.receipt["model"]["quantization"]["description"] = "installed"
        self.manifest["model"]["quantization"]["description"] = "source"
        self.manifest["model"]["files"][0]["description"] = "source weights"
        auxiliary = self.root / self.model_name / "auxiliary.txt"
        auxiliary.write_bytes(b"installed auxiliary data")
        self.receipt["files"][f"{self.model_name}/auxiliary.txt"] = self.file_record(auxiliary)
        self.write_manifest()
        self.assertEqual(parser.verify_installation(self.root)[2], self.receipt)

    def test_receipt_and_manifest_model_identity_must_agree(self):
        original = copy.deepcopy(self.receipt["model"])
        for field, value in (("repository", "Another_Owner/another-model"), ("revision", "d" * 40),
                             ("bits", 8), ("group_size", 128), ("visionDtype", "float16")):
            with self.subTest(field=field):
                self.receipt["model"] = copy.deepcopy(original)
                metadata = self.receipt["model"]
                (metadata["quantization"] if field in ("bits", "group_size") else metadata)[field] = value
                self.write_receipt()
                with self.assertRaisesRegex(ValueError, "Receipt and source model metadata disagree"):
                    parser.verify_installation(self.root)

    def test_model_metadata_is_validated_on_both_sides(self):
        invalid = {
            "repository": (None, "", "owner", "owner/model/extra", "../model", "owner/..", "./model",
                           "owner/.", "/owner/model", "owner\\model", "owner/model name", "owner/%2e%2e",
                           ".owner/model", "-owner/model", "owner/.model", "owner/-model"),
            "revision": (None, "a" * 39, "a" * 41, "A" * 40, "g" * 40, 1),
            "quantization": (None, [], "4bit"),
            "bits": (None, True, False, 0, 17, -1, 4.0, "4"),
            "group_size": (None, True, False, 0, -1, 64.0, "64"),
            "mode": (None, "symmetric", True),
            "visionDtype": (None, "int8", "Float16", []),
        }
        original_receipt = copy.deepcopy(self.receipt["model"])
        original_source = copy.deepcopy(self.manifest["model"])
        for side in ("receipt", "manifest"):
            for field, values in invalid.items():
                for value in values:
                    with self.subTest(side=side, field=field, value=value):
                        self.receipt["model"] = copy.deepcopy(original_receipt)
                        self.manifest["model"] = copy.deepcopy(original_source)
                        metadata = (self.receipt if side == "receipt" else self.manifest)["model"]
                        target = metadata["quantization"] if field in ("bits", "group_size", "mode") else metadata
                        target[field] = value
                        self.write_manifest()
                        with self.assertRaisesRegex(ValueError, "Invalid model"):
                            parser.verify_installation(self.root)

    def test_model_metadata_and_prompt_record_are_required(self):
        for side in (self.receipt, self.manifest):
            metadata = side.pop("model")
            self.write_manifest()
            with self.assertRaisesRegex(ValueError, "Invalid model metadata"):
                parser.verify_installation(self.root)
            side["model"] = metadata
        self.manifest["model"]["files"] = [entry for entry in self.manifest["model"]["files"]
                                             if entry["path"] != "prompts/document_structured.txt"]
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, "Source model requires prompts/document_structured.txt"):
            parser.verify_installation(self.root)

    def test_source_file_records_require_safe_unique_paths_sizes_and_hashes(self):
        original = copy.deepcopy(self.manifest["model"]["files"])
        invalid = {
            "path": (None, "", "../weights", "/weights", "./weights", "weights/../weights",
                     "prompts//document_structured.txt", "weights/", "prompts\\file.txt", "weights\0",
                     "weights file", "权重", "weights%20", "weights:part", "weights\n"),
            "size": (None, True, -1, 7.0, "7", 2 * 1024 ** 3 + 1),
            "sha256": (None, "a" * 63, "A" * 64, "g" * 64),
        }
        for field, values in invalid.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.manifest["model"]["files"] = copy.deepcopy(original)
                    self.manifest["model"]["files"][0][field] = value
                    self.write_manifest()
                    with self.assertRaisesRegex(ValueError, "Invalid source model file"):
                        parser.verify_installation(self.root)
        for records in (None, {}, [], [None], [{}], [*original, original[0]],
                        [*original, {**original[0], "path": "WEIGHTS"}]):
            with self.subTest(records=records):
                self.manifest["model"]["files"] = records
                self.write_manifest()
                with self.assertRaisesRegex(ValueError, "Source model requires 1..128 file records|Invalid source model|Duplicate source model"):
                    parser.verify_installation(self.root)

    def test_source_file_count_and_size_boundaries(self):
        # Exercise the schema boundary without creating 2 GiB fixture files.
        records = [{"path": f"model.parts/_weights+{index:03d}-.bin", "size": 2 * 1024 ** 3,
                    "sha256": "a" * 64} for index in range(127)]
        records.append({"path": "prompts/document_structured.txt", "size": 0, "sha256": "b" * 64})
        self.assertEqual(len(parser.source_file_records(records)), 128)
        with self.assertRaisesRegex(ValueError, "Source model requires 1..128 file records"):
            parser.source_file_records([*records, {**records[0], "path": "extra.bin"}])

    def test_underscore_repository_and_safe_ascii_file_names_are_accepted(self):
        self.prepare_installation(repository="_Owner/_Model.v1-2")
        path = self.root / self.model_name / ".weights+_part-2.bin"
        path.write_bytes(b"")
        self.manifest["model"]["files"].append({"path": path.name, "size": 0, "sha256": parser.digest(path)})
        self.receipt["files"][f"{self.model_name}/{path.name}"] = self.file_record(path)
        self.write_manifest()
        self.assertEqual(parser.verify_installation(self.root)[2], self.receipt)

    def test_source_file_records_must_agree_with_receipt_inventory(self):
        original_records = copy.deepcopy(self.manifest["model"]["files"])
        original_inventory = copy.deepcopy(self.receipt["files"])
        for side, field, value in (("manifest", "size", 1), ("manifest", "sha256", "f" * 64),
                                   ("receipt", "size", 1), ("receipt", "size", True),
                                   ("receipt", "sha256", "f" * 64), ("receipt", "type", "symlink")):
            with self.subTest(side=side, field=field, value=value):
                self.manifest["model"]["files"] = copy.deepcopy(original_records)
                self.receipt["files"] = copy.deepcopy(original_inventory)
                record = (self.manifest["model"]["files"][0] if side == "manifest"
                          else self.receipt["files"][f"{self.model_name}/weights"])
                record[field] = value
                self.write_manifest()
                with self.assertRaisesRegex(ValueError, "Source model file disagrees with receipt: weights"):
                    parser.verify_installation(self.root)
        self.receipt["files"] = original_inventory
        del self.receipt["files"][f"{self.model_name}/weights"]
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, "Source model file disagrees with receipt: weights"):
            parser.verify_installation(self.root)

    def test_prompt_changes_cannot_be_hidden_by_updating_only_the_receipt(self):
        prompt = self.root / self.model_name / "prompts/document_structured.txt"
        prompt.write_bytes(b"tamper")  # Same size as the original prompt; the hash must catch it.
        with self.assertRaisesRegex(ValueError, "Installation file changed"):
            parser.verify_installation(self.root)
        self.receipt["files"][f"{self.model_name}/prompts/document_structured.txt"] = self.file_record(prompt)
        self.write_receipt()
        with self.assertRaisesRegex(ValueError, "Source model file disagrees with receipt: prompts/document_structured.txt"):
            parser.verify_installation(self.root)

    def test_prompt_bytes_are_checked_again_before_handoff(self):
        prompt = self.root / self.model_name / "prompts/document_structured.txt"
        original_digest = parser.digest

        def change_prompt_after_digest(path):
            result = original_digest(path)
            if path == prompt:
                path.write_bytes(b"tamper")
            return result

        with patch.object(parser, "digest", side_effect=change_prompt_after_digest), \
                self.assertRaisesRegex(ValueError, "Source document_structured prompt changed"):
            parser.verify_installation(self.root)

    def test_consistent_recorded_size_still_has_to_match_actual_bytes(self):
        self.manifest["model"]["files"][0]["size"] += 1
        self.receipt["files"][f"{self.model_name}/weights"]["size"] += 1
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, "Installation file changed"):
            parser.verify_installation(self.root)

    def test_runtime_checks_remain_required(self):
        for version, prefix in (("3.14.9", str(self.root / "runtime")), ("3.14.10", "/elsewhere")):
            with self.subTest(version=version, prefix=prefix), \
                    patch.object(parser.platform, "python_version", return_value=version), \
                    patch.object(parser.sys, "prefix", prefix), self.assertRaisesRegex(ValueError, "CPython 3.14.10"):
                parser.verify_installation(self.root)
        with patch.object(parser.importlib.metadata, "version", return_value="0.0.0"), \
                self.assertRaisesRegex(ValueError, "Unexpected MLX runtime versions"):
            parser.verify_installation(self.root)
        (self.root / "runtime/python").write_bytes(b"tampered interpreter")
        with self.assertRaisesRegex(ValueError, "Interpreter bytes changed"):
            parser.verify_installation(self.root)

    def test_report_and_generation_use_verified_model_and_prompt(self):
        task_prompt = "新文档任务\r\nReturn blocks.\r\n"
        self.prepare_installation(bits=6, group_size=128, vision_dtype="float32", prompt=task_prompt)
        verified = parser.verify_installation(self.root)
        pages = self.root / "pages.json"
        pages.write_text(json.dumps({"schemaVersion": 1, "pages": []}), encoding="utf-8")
        args = argparse.Namespace(installation=self.root, pages=pages, output=self.root / "out")
        mx, load, template = Mock(), Mock(), Mock(return_value="formatted prompt")
        model = SimpleNamespace(config={})
        processor = SimpleNamespace(tokenizer=SimpleNamespace(stopping_criteria=SimpleNamespace()))
        load.return_value = (model, processor)
        modules = {"mlx": SimpleNamespace(core=mx), "mlx.core": mx,
                   "mlx_vlm": SimpleNamespace(load=load), "mlx_vlm.generate": SimpleNamespace(stream_generate=Mock()),
                   "mlx_vlm.structured": SimpleNamespace(build_json_schema_logits_processor=Mock()),
                   "mlx_vlm.prompt_utils": SimpleNamespace(apply_chat_template=template), "PIL": SimpleNamespace(Image=Mock())}
        with patch.dict(parser.sys.modules, modules), patch.dict(parser.os.environ), \
                patch.object(parser, "require_offline") as offline, \
                patch.object(parser, "read_pages", return_value=[]), patch.object(parser, "verify_installation") as verify:
            self.assertEqual(parser.parse_document(args, verified, 0.25), 0)
            offline.assert_called_once_with()
            verify.assert_not_called()
        report = json.loads((args.output / "report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["revision"], self.receipt["model"]["revision"])
        self.assertEqual(report["variant"], "6bit")
        self.assertEqual(report["promptSha256"], hashlib.sha256(task_prompt.encode("utf-8")).hexdigest())
        self.assertEqual(report["promptSha256"], self.manifest["model"]["files"][-1]["sha256"])
        self.assertEqual(report["installationVerificationSeconds"], 0.25)
        self.assertEqual((args.output / "prompt.txt").read_bytes(), task_prompt.encode("utf-8"))
        self.assertEqual(report["eosTokenIds"], [248044, 248046])
        self.assertEqual(processor.tokenizer.stopping_criteria.eos_token_ids, [248044, 248046])
        load.assert_called_once_with(str(self.root / "model-6bit"), strict=True, lazy=False,
                                     trust_remote_code=False, local_files_only=True)
        template.assert_called_once_with(processor, model.config, task_prompt, num_images=1,
                                         enable_thinking=False, add_generation_prompt=True)

    def test_each_page_has_fresh_schema_constraints_and_invalid_model_output_is_still_rejected(self):
        verified = parser.verify_installation(self.root)
        valid = [{"bbox": [1, 2, 30, 40], "category": "footer", "content": "11"}]
        for malformed in (False, True):
            with self.subTest(malformed=malformed):
                pages = []
                for index in range(2):
                    image = self.root / f"page-{index}.png"
                    image.write_bytes(b"synthetic raster")
                    pages.append({"id": f"page-{index + 1}", "image": str(image), "sha256": parser.digest(image)})
                manifest = self.root / "pages.json"
                manifest.write_text(json.dumps({"schemaVersion": 1, "pages": pages}), encoding="utf-8")
                args = argparse.Namespace(installation=self.root, pages=manifest, output=self.root / f"out-{malformed}")
                mx = Mock()
                mx.get_peak_memory.return_value = 0
                model = SimpleNamespace(config={})
                processor = SimpleNamespace(tokenizer=SimpleNamespace(stopping_criteria=SimpleNamespace()))
                constraints = [object(), object()]
                build_constraint = Mock(side_effect=constraints)
                def generate(*_args, malformed_output=malformed, **_kwargs):
                    raw = json.dumps([{"footer": "11"}] if malformed_output else valid)
                    return iter([SimpleNamespace(text=raw, generation_tokens=2, token_ids=[10, 248046],
                        finish_reason="stop", prompt_tokens=100, prompt_tps=50)])
                stream = Mock(side_effect=generate)
                image_context = MagicMock()
                image_context.__enter__.return_value.size = (100, 200)
                sampler = MagicMock()
                sampler.__enter__.return_value.report.return_value = {}
                modules = {"mlx": SimpleNamespace(core=mx), "mlx.core": mx,
                    "mlx_vlm": SimpleNamespace(load=Mock(return_value=(model, processor))),
                    "mlx_vlm.generate": SimpleNamespace(stream_generate=stream),
                    "mlx_vlm.structured": SimpleNamespace(build_json_schema_logits_processor=build_constraint),
                    "mlx_vlm.prompt_utils": SimpleNamespace(apply_chat_template=Mock(return_value="verified prompt")),
                    "PIL": SimpleNamespace(Image=SimpleNamespace(open=Mock(return_value=image_context)))}
                with patch.dict(parser.sys.modules, modules), patch.dict(parser.os.environ), \
                        patch.object(parser, "require_offline"), patch.object(parser, "RssSampler", return_value=sampler):
                    self.assertEqual(parser.parse_document(args, verified), 2 if malformed else 0)
                self.assertEqual(build_constraint.call_count, 2)
                for index, call in enumerate(stream.call_args_list):
                    self.assertEqual(call.kwargs["logits_processors"], [constraints[index]])
                    self.assertIs(build_constraint.call_args_list[index].args[0], processor.tokenizer)
                    schema = build_constraint.call_args_list[index].args[1]
                    block = schema["items"]
                    self.assertEqual(schema["type"], "array")
                    self.assertEqual(set(block["required"]), {"bbox", "category", "content"})
                    self.assertEqual(set(block["properties"]), set(block["required"]))
                    self.assertFalse(block["additionalProperties"])
                    self.assertEqual(set(block["properties"]["category"]["enum"]), parser.CATEGORIES)
                    self.assertEqual(block["properties"]["bbox"], {"type": "array", "minItems": 4, "maxItems": 4,
                        "items": {"type": "integer", "minimum": 0, "maximum": 999}})
                report = json.loads((args.output / "report.json").read_text(encoding="utf-8"))
                self.assertEqual(report["settings"]["structuredOutput"], "ovis-document-json-schema/v1")
                self.assertEqual(report["status"], "invalid-output" if malformed else "completed")
                self.assertEqual(report["pages"][0]["errors"], ["block[0]:exact_fields_required"] if malformed else [])

    def test_unrecorded_finder_metadata_preserves_verified_inventory(self):
        for area in ("", "runtime", self.model_name, f"{self.model_name}/prompts", "spec"):
            (self.root / area / ".DS_Store").write_bytes(b"Finder metadata")
        model, prompt, receipt = parser.verify_installation(self.root)
        self.assertEqual(model, self.root / self.model_name)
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
        self.receipt["files"]["runtime/.DS_Store"] = self.file_record(metadata)
        self.write_receipt()
        parser.verify_installation(self.root)
        metadata.write_bytes(b"changed metadata")
        with self.assertRaisesRegex(ValueError, "Installation file changed"):
            parser.verify_installation(self.root)
        metadata.write_bytes(b"pinned metadata")
        (self.root / f"{self.model_name}/weights").write_bytes(b"changed weights")
        with self.assertRaisesRegex(ValueError, "Installation file changed"):
            parser.verify_installation(self.root)


class VerificationHandoffTests(unittest.TestCase):
    def test_bootstrap_result_is_consumed_once_and_direct_entry_still_verifies(self):
        root = Path("/installation")
        verified = (root / "model-6bit", "prompt", {})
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
            verified = (root / "model-6bit", "prompt", {})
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

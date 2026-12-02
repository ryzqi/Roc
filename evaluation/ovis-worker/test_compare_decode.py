"""Offline checks for decode comparison and preserving evidence under interleaving."""

from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import compare_decode as probe

sys.path.insert(0, str(probe.PARSER.parent))
import parse as ovis


class DecodeEvidenceTest(unittest.TestCase):
    def test_structurally_valid_drift_and_changed_eos_fail(self):
        raw = '[{"bbox":[41,48,543,86],"category":"text","content":"test"}]'
        eos = [248044, 248046]
        baseline = probe.PageResult([16, 248046], raw, "stop", 10, 0.1, 1)
        cases = (
            (baseline, True),
            (probe.PageResult([15, 248046], raw.replace("41", "40"), "stop", 10, 0.1, 1), False),
            (probe.PageResult([16, 248046], raw + "\n", "stop", 10, 0.1, 1), False),
            (probe.PageResult([16], raw, "stop", 10, 0.1, 1), False),
            (probe.PageResult([16, 248046], raw, "length", 10, 0.1, 1), False),
        )
        for candidate, expected in cases:
            with self.subTest(candidate=candidate), tempfile.TemporaryDirectory() as temp:
                result = probe.compare_page(ovis, Path(temp), Path("page.png"), candidate, baseline, eos)
                self.assertEqual(result["matchesBaseline"], expected)
                if candidate.ids[0] == 15:
                    self.assertEqual(result["firstTokenDifference"], {"offset": 0, "expected": 16, "actual": 15})
                    self.assertEqual(result["errors"], [])
                if len(candidate.ids) == 1:
                    self.assertEqual(result["firstTokenDifference"], {"offset": 1, "expected": 248046, "actual": None})
                self.assertEqual((Path(temp) / "page.raw.txt").read_bytes(), candidate.raw.encode())

    def test_interleaved_rows_keep_independent_text_ids_and_termination(self):
        pages = [Path("one.png"), Path("two.png")]
        settings = dict(min_pixels=1, max_pixels=2, max_tokens=16, repetition_penalty=1.03, repetition_context_size=20)
        eos = [248044, 248046]
        prepared = []
        def inputs(_model, _processor, _prompt, images, _audio, _video, pixels):
            prepared.append(images)
            return SimpleNamespace(size=11), object(), object(), {}
        class Decoder:
            def add_token(self, token, **_kwargs):
                self.last_segment = chr(token)
            def finalize(self):
                self.last_segment = "!"
        def step(uid, token, reason=None):
            return SimpleNamespace(uid=uid, token=token, finish_reason=reason)
        turns = [[step(8, 65), step(2, 66)], [step(2, eos[0], "stop"), step(8, 67)], [step(8, eos[1], "stop")]]
        penalties = []
        class Generator:
            def __init__(self, *_args, **kwargs):
                self.kwargs = kwargs
            def insert(self, _ids, _limit, **kwargs):
                penalties.append(kwargs["logits_processors"][0])
                return [8 if len(penalties) == 1 else 2]
            @property
            def has_work(self):
                return bool(turns)
            def next(self):
                return [], turns.pop(0)
            def close(self):
                pass
        model = SimpleNamespace(language_model=object(), get_input_embeddings=lambda *args, **kwargs: SimpleNamespace(to_dict=lambda: {}))
        modules = {
            "mlx_vlm.generate": SimpleNamespace(BatchGenerator=Generator),
            "mlx_vlm.generate.ar": SimpleNamespace(make_logits_processors=lambda **kwargs: object()),
            "mlx_vlm.generate.dispatch": SimpleNamespace(_prepare_generation_inputs=inputs),
            "mlx_vlm.tokenizer_utils": SimpleNamespace(make_streaming_detokenizer=lambda _processor: Decoder()),
        }
        with patch.dict(sys.modules, modules):
            result = probe.batch_pages(model, object(), "fixed", pages, settings, eos, 2, time.perf_counter())
        self.assertEqual(prepared, [["one.png"], ["two.png"]])
        self.assertIsNot(penalties[0], penalties[1])
        self.assertEqual(result[pages[0]].ids, [65, 67, eos[1]])
        self.assertEqual(result[pages[1]].ids, [66, eos[0]])
        self.assertEqual((result[pages[0]].raw, result[pages[1]].raw), ("AC!", "B!"))
        self.assertEqual((result[pages[0]].reason, result[pages[1]].reason), ("stop", "stop"))


if __name__ == "__main__":
    unittest.main()

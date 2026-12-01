import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from snapshot_runtime import inventory, runtime_areas


class RuntimeSnapshotTests(unittest.TestCase):
    def test_historical_receipt_verifies_its_original_tex_tree_and_detects_changes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            areas = runtime_areas(2025)
            for area in areas:
                (root / area).mkdir(parents=True)
            content = root / "texlive/2025/known.tex"
            content.write_text("historical source", encoding="utf-8")
            receipt = root / "receipt.json"
            receipt.write_text(json.dumps({"schemaVersion": 1, "areas": areas,
                                           "files": inventory(root, areas=areas)}), encoding="utf-8")
            command = [sys.executable, "-B", str(Path(__file__).with_name("snapshot_runtime.py")),
                       "--runtime", str(root), "--receipt", str(receipt), "--verify"]
            checked = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(checked.returncode, 0, checked.stderr)
            content.write_text("changed source", encoding="utf-8")
            changed = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(changed.returncode, 0)
            self.assertIn("runtime file identity changed", changed.stderr)

    def test_receipt_cannot_omit_areas_or_expand_its_scope(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for areas in ([], runtime_areas(2025)[:-1], ["../outside"]):
                with self.subTest(areas=areas), self.assertRaisesRegex(ValueError, "unsupported runtime receipt areas"):
                    inventory(root, areas=areas)
        with self.assertRaisesRegex(ValueError, "unsupported TeX Live runtime year"):
            runtime_areas(2027)


if __name__ == "__main__":
    unittest.main()

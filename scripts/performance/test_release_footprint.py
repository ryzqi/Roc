"""Run: python3 -B -m unittest discover -s scripts/performance -p test_release_footprint.py"""

import json
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from measure_release_footprint import PACKAGED, measure


class FootprintTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name, "Roc-release.zip")
        with ZipFile(self.path, "w", compression=ZIP_DEFLATED) as archive:
            for name in sorted(PACKAGED):
                archive.writestr(name, b"123")
            archive.writestr("Roc.app/Contents/Frameworks/Electron", b"x" * 700)
            archive.writestr("Roc.app/Contents/Resources/builtin-skills/s.tar.gz", bytes(40))
            archive.writestr("__MACOSX/Roc.app/Contents/._Info.plist", bytes(100))
            archive.writestr("Roc.app/Contents/Resources/empty/", b"")
            link = ZipInfo("Roc.app/Contents/Frameworks/Current")
            link.create_system, link.external_attr = 3, (stat.S_IFLNK | 0o777) << 16
            archive.writestr(link, b"Electron")

    def cli(self, *args):
        script = Path(__file__).with_name("measure_release_footprint.py")
        return subprocess.run([sys.executable, script, self.path, *args], capture_output=True, text=True)

    def test_counts_regular_payload_not_zip_or_aliases(self):
        report = measure(self.path)
        self.assertEqual(report["downloadBytes"], self.path.stat().st_size)
        self.assertEqual(report["appPayloadBytes"], 749)
        self.assertEqual(report["excludedSymlinks"], 1)
        self.assertEqual(report["excludedMacMetadataEntries"], 1)
        groups = report["components"]
        self.assertEqual({key: row["payloadBytes"] for key, row in groups.items()},
                         {"frameworks": 700, "builtin-skills": 40, "appShell": 6, "app.asar": 3})
        self.assertLess(groups["frameworks"]["compressedBytes"], groups["frameworks"]["payloadBytes"])

    def test_budgets_are_inclusive_and_independent(self):
        size = self.path.stat().st_size
        self.assertEqual(self.cli("--max-download-bytes", str(size), "--max-app-payload-bytes", "749").returncode, 0)
        result = self.cli("--max-download-bytes", str(size - 1), "--max-app-payload-bytes", "749")
        self.assertEqual((result.returncode, json.loads(result.stdout)["exceededBudgets"]), (1, ["downloadBytes"]))
        result = self.cli("--max-app-payload-bytes", "0")
        self.assertEqual((result.returncode, json.loads(result.stdout)["exceededBudgets"]), (1, ["appPayloadBytes"]))
        self.assertEqual(self.cli("--max-download-bytes", "-1").returncode, 2)

    def test_source_archive_and_bad_zip_do_not_produce_a_green_budget(self):
        with ZipFile(self.path, "w") as archive:
            archive.writestr("Roc.app/Contents/Info.plist", b"example")
        self.assertEqual(self.cli().returncode, 2)
        self.path.write_bytes(b"not a zip")
        self.assertEqual(self.cli().returncode, 2)


if __name__ == "__main__":
    unittest.main()

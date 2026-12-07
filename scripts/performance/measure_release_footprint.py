"""Measure a Roc release ZIP, without extracting, executing, or reading its payload.

python3 scripts/performance/measure_release_footprint.py ROC_MAC_ARM64.zip
Optional CI ceilings (inclusive, bytes): --max-download-bytes / --max-app-payload-bytes.
Exit 0: within budgets; 1: budget exceeded; 2: bad input. JSON is written to stdout.
"""

import argparse
import json
import os
from pathlib import Path
import stat
import sys
from zipfile import BadZipFile, ZipFile


PACKAGED = {"Roc.app/Contents/Info.plist", "Roc.app/Contents/MacOS/Roc",
            "Roc.app/Contents/Resources/app.asar"}
RESOURCES = {"app.asar", "app.asar.unpacked", "research-toolchain", "builtin-skills",
             "ovis-ocr", "rtk-binaries", "ripgrep-binaries"}


def component(parts):
    if parts[1:3] == ["Contents", "Frameworks"]:
        return "frameworks"
    if parts[1:3] == ["Contents", "Resources"]:
        return parts[3] if len(parts) > 3 and parts[3] in RESOURCES else "otherResources"
    return "appShell"


def measure(path):
    groups, files = {}, set()
    links = metadata = 0
    with path.open("rb") as source, ZipFile(source) as archive:
        download = os.fstat(source.fileno()).st_size
        for entry in archive.infolist():
            parts = entry.filename.removesuffix("/").split("/")
            if any(part in ("", ".", "..") for part in parts):
                raise ValueError(f"non-canonical archive entry: {entry.filename!r}")
            if parts[0] == "__MACOSX":
                metadata += 1
                continue
            if parts[0] != "Roc.app":
                raise ValueError(f"unexpected archive root: {parts[0]!r}")
            kind = stat.S_IFMT(entry.external_attr >> 16) if entry.create_system == 3 else 0
            if entry.is_dir() or kind == stat.S_IFDIR:
                continue
            if entry.filename in files:
                raise ValueError(f"duplicate app entry: {entry.filename!r}")
            files.add(entry.filename)
            if kind == stat.S_IFLNK:
                links += 1
                if entry.filename in PACKAGED:
                    raise ValueError(f"expected a regular file: {entry.filename!r}")
                continue
            if kind not in (0, stat.S_IFREG):
                raise ValueError(f"unsupported entry type: {entry.filename!r}")
            group = groups.setdefault(component(parts), {"files": 0, "payloadBytes": 0, "compressedBytes": 0})
            group["files"] += 1
            group["payloadBytes"] += entry.file_size
            group["compressedBytes"] += entry.compress_size
    if not PACKAGED.issubset(files):
        raise ValueError("not a packaged Roc.app: missing " + ", ".join(sorted(PACKAGED - files)))
    return {
        "schemaVersion": 1, "archive": path.name, "downloadBytes": download,
        "appPayloadBytes": sum(g["payloadBytes"] for g in groups.values()),
        "components": dict(sorted(groups.items(), key=lambda item: (-item[1]["payloadBytes"], item[0]))),
        "excludedSymlinks": links, "excludedMacMetadataEntries": metadata,
        "scope": "ZIP directory only; not a checksum or integrity check. App payload sums regular file data, "
                 "not APFS allocation, resource forks, first-run data, or optional downloads.",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--max-download-bytes", type=int)
    parser.add_argument("--max-app-payload-bytes", type=int)
    args = parser.parse_args()
    limits = {"downloadBytes": args.max_download_bytes, "appPayloadBytes": args.max_app_payload_bytes}
    if any(value is not None and value < 0 for value in limits.values()):
        parser.error("byte ceilings must be nonnegative")
    try:
        report = measure(args.archive)
    except (OSError, ValueError, BadZipFile) as error:
        parser.exit(2, f"cannot measure archive: {error}\n")
    report["budgets"] = {key: limit for key, limit in limits.items() if limit is not None}
    report["exceededBudgets"] = [key for key, limit in report["budgets"].items() if report[key] > limit]
    print(json.dumps(report, indent=2))
    return int(bool(report["exceededBudgets"]))


if __name__ == "__main__":
    sys.exit(main())

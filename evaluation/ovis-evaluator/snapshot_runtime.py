#!/usr/bin/env python3
"""Record or verify every private runtime file, link and directory; omit only writable caches."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import stat

from runtime import REVISION, environment_lock


def runtime_areas(year: int | None = None) -> list[str]:
    year = environment_lock()["texlive"]["year"] if year is None else year
    if year not in (2025, 2026):
        raise ValueError(f"unsupported TeX Live runtime year: {year}")
    return ["python", "venv", "native", f"texlive/{year}", f"OmniDocBench-{REVISION}"]


def inventory(root: Path, *, areas: list[str] | None = None) -> dict:
    areas = runtime_areas() if areas is None else areas
    if areas not in (runtime_areas(2025), runtime_areas(2026)):
        raise ValueError("unsupported runtime receipt areas")
    result = {}
    for area in areas:
        base = root / area
        if base.is_symlink() or not base.is_dir():
            raise ValueError(f"invalid runtime area: {area}")
        paths = [base]
        for folder, directories, files in os.walk(base, followlinks=False):
            paths.extend(Path(folder) / name for name in sorted(directories + files))
        for path in paths:
            relative = path.relative_to(root).as_posix()
            mode = stat.S_IMODE(path.lstat().st_mode)
            if path.is_symlink():
                result[relative] = {"type": "symlink", "target": os.readlink(path), "mode": mode}
            elif path.is_dir():
                result[relative] = {"type": "directory", "mode": mode}
            elif path.is_file():
                with path.open("rb") as stream:
                    digest = hashlib.file_digest(stream, "sha256").hexdigest()
                result[relative] = {"type": "file", "bytes": path.stat().st_size, "sha256": digest, "mode": mode}
            else:
                raise ValueError(f"unexpected special runtime file: {path}")
    return dict(sorted(result.items()))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", required=True, type=Path)
    parser.add_argument("--receipt", required=True, type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if args.verify:
        recorded = json.loads(args.receipt.read_text(encoding="utf-8"))
        files = inventory(args.runtime.absolute(), areas=recorded["areas"])
        expected = recorded["files"]
        changes = [p for p in sorted(set(expected) | set(files)) if expected.get(p) != files.get(p)]
        if changes:
            raise ValueError(f"runtime file identity changed ({len(changes)}): {changes[:10]}")
        print(f"Verified {len(files)} runtime entries")
    else:
        areas = runtime_areas()
        files = inventory(args.runtime.absolute(), areas=areas)
        receipt = {"schemaVersion": 1, "areas": areas, "excluded": ["task-private writable caches, downloads, installer staging"], "files": files}
        with args.receipt.open("x", encoding="utf-8") as stream:
            json.dump(receipt, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
        print(f"Recorded {len(files)} runtime entries")


if __name__ == "__main__":
    main()

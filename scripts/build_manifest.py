"""Write assets/research-ui/<version>/manifest.json (sha256 of every file) — run after editing the design system.

Usage: python3 scripts/build_manifest.py [v1|v2]   (default v2; v1 is the copy the US/KR repos still vendor)"""
import sys
import hashlib
import json
from pathlib import Path

BASE = Path(__file__).resolve().parents[1] / "assets" / "research-ui"
VERSION = sys.argv[1] if len(sys.argv) > 1 else "v2"
ROOT = BASE / VERSION


def manifest(root: Path = ROOT) -> dict:
    files = {}
    for p in sorted(root.rglob("*")):
        if p.is_file() and p.name != "manifest.json" and not p.name.startswith("."):
            files[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    css = "".join(files[k] for k in ("tokens.css", "base.css", "components.css", "charts.css"))
    return {"name": "research-ui", "version": root.name, "files": files,
            "css_hash": hashlib.sha256(css.encode()).hexdigest()[:16]}


if __name__ == "__main__":
    m = manifest()
    (ROOT / "manifest.json").write_text(json.dumps(m, indent=1) + "\n", encoding="utf-8")
    print(f"{len(m['files'])} files, css_hash {m['css_hash']}")

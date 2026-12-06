"""Write assets/research-ui/v1/manifest.json (sha256 of every file) — run after editing the design system."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "assets" / "research-ui" / "v1"


def manifest(root: Path = ROOT) -> dict:
    files = {}
    for p in sorted(root.rglob("*")):
        if p.is_file() and p.name != "manifest.json" and not p.name.startswith("."):
            files[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    css = "".join(files[k] for k in ("tokens.css", "base.css", "components.css", "charts.css"))
    return {"name": "research-ui", "version": "v1", "files": files,
            "css_hash": hashlib.sha256(css.encode()).hexdigest()[:16]}


if __name__ == "__main__":
    m = manifest()
    (ROOT / "manifest.json").write_text(json.dumps(m, indent=1) + "\n", encoding="utf-8")
    print(f"{len(m['files'])} files, css_hash {m['css_hash']}")

"""Compare the shared header/footer skeleton of several pages (RV-16).

Usage: python3 scripts/compare_shell.py <file-or-url> [<file-or-url> ...]
Every page must have the skeleton of assets/research-ui/v1/partials. Exit 1 on any difference."""
from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from shell_dom import fill_partials, skeleton  # noqa: E402

PARTIALS = Path(__file__).resolve().parents[1] / "assets/research-ui/v1/partials"


def reference() -> list:
    return skeleton(fill_partials((PARTIALS / "site-header.html").read_text(encoding="utf-8"),
                                  (PARTIALS / "site-footer.html").read_text(encoding="utf-8")))


def load(src: str) -> str:
    if src.startswith(("http://", "https://")):
        with urllib.request.urlopen(src, timeout=30) as r:  # noqa: S310 (own public pages)
            return r.read().decode("utf-8")
    return Path(src).read_text(encoding="utf-8")


def main(srcs: list[str]) -> int:
    ref, bad = reference(), 0
    for s in srcs:
        got = skeleton(load(s))
        same = got == ref
        bad += not same
        print(f"{'OK  ' if same else 'DIFF'} {s} ({len(got)} shell elements, reference {len(ref)})")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

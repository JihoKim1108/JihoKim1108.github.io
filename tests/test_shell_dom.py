"""RV-16: the hub page's header/footer skeleton equals the shared partials; drift is detected."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from compare_shell import main, reference  # noqa: E402
from shell_dom import skeleton  # noqa: E402


def test_hub_shell_matches_partials():
    assert skeleton((ROOT / "index.html").read_text(encoding="utf-8")) == reference()


def test_drift_is_detected(tmp_path):
    page = (ROOT / "index.html").read_text(encoding="utf-8")
    bad = tmp_path / "bad.html"
    bad.write_text(page.replace('class="ru-theme"', 'class="theme"'), encoding="utf-8")
    assert main([str(ROOT / "index.html")]) == 0
    assert main([str(bad)]) == 1

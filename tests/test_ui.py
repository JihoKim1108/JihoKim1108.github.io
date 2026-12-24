"""research-ui v1 behaviour (Playwright): theme toggle, footnote popover, TOC, copy, hub latest cards.

Run: <python with playwright> -m pytest tests/  (uses us-market-council/.venv in this workspace)."""
import functools
import http.server
import json
import os
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(Path.home() / "프로젝트/us-market-council/.venv/ms-playwright"))
from playwright.sync_api import sync_playwright  # noqa: E402


@pytest.fixture(scope="module")
def server():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    h.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}"
    srv.shutdown()


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def test_theme_default_dark_and_cycle(server, browser):
    pg = browser.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    assert pg.evaluate("document.documentElement.dataset.theme") == "dark"
    bg_dark = pg.evaluate("getComputedStyle(document.body).backgroundColor")
    pg.click("[data-theme-toggle]")
    assert pg.evaluate("document.documentElement.dataset.theme") == "light"
    assert pg.evaluate("getComputedStyle(document.body).backgroundColor") != bg_dark
    pg.reload()
    assert pg.evaluate("document.documentElement.dataset.theme") == "light"   # persisted
    pg.click("[data-theme-toggle]")
    assert pg.evaluate("document.documentElement.dataset.theme") == "system"
    pg.close()


def test_theme_survives_blocked_storage(server, browser):
    ctx = browser.new_context()
    ctx.add_init_script("Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked')}})")
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(server + "/tests/ui_fixture.html")
    pg.click("[data-theme-toggle]")
    assert pg.evaluate("document.documentElement.dataset.theme") == "light" and errors == []
    ctx.close()


def test_footnote_popover_click_escape_and_hidden_list(server, browser):
    pg = browser.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    assert not pg.is_visible(".ru-fn-list")           # JS on: list hidden, popover used instead
    # the popover must not break the paragraph (an <ol> inside <p> would close it in the parser)
    assert pg.evaluate("document.querySelectorAll('#a > p').length") == 1
    assert "다음 문장도 같은 문단이다" in pg.inner_text("#a > p")
    pg.click(".ru-fn-btn")
    assert pg.is_visible("#fn-1") and pg.get_attribute(".ru-fn-btn", "aria-expanded") == "true"
    pg.keyboard.press("Escape")
    assert not pg.is_visible("#fn-1") and pg.get_attribute(".ru-fn-btn", "aria-expanded") == "false"
    pg.emulate_media(media="print")
    assert pg.is_visible(".ru-fn-list")               # print: list at paragraph end
    pg.close()


def test_footnote_list_without_js(server, browser):
    ctx = browser.new_context(java_script_enabled=False)
    pg = ctx.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    assert pg.is_visible(".ru-fn-list") and not pg.is_visible("#fn-1")
    ctx.close()


def test_toc_collapses_on_mobile_and_highlights(server, browser):
    ctx = browser.new_context(viewport={"width": 360, "height": 800})
    pg = ctx.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    assert pg.get_attribute(".ru-toc", "open") is None
    ctx.close()
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    pg = ctx.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    assert pg.get_attribute(".ru-toc", "open") is not None
    pg.evaluate("document.getElementById('b').scrollIntoView()")
    pg.wait_for_timeout(300)
    assert pg.get_attribute(".ru-toc a[href='#b']", "aria-current") == "true"
    ctx.close()


def test_copy_summary(server, browser):
    ctx = browser.new_context(permissions=["clipboard-read", "clipboard-write"])
    pg = ctx.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    pg.click("[data-copy-target]")
    pg.wait_for_timeout(200)
    assert pg.text_content(".ru-status") in ("요약을 복사했습니다.",)
    assert pg.evaluate("navigator.clipboard.readText()") == "요약 본문"
    ctx.close()


LATEST = {"title": "금리 재상승 경계 속 중립", "date": "2026-12-12", "label": "미국 회차", "summary": "한 줄 요약",
          "url": "https://jihokim1108.github.io/us-market-council/"}


def test_hub_latest_cards_ok(server, browser):
    pg = browser.new_page()
    pg.route("**/latest.json", lambda r: r.fulfill(status=200, content_type="application/json",
                                                    body=json.dumps(LATEST, ensure_ascii=False)))
    pg.goto(server + "/index.html")
    pg.wait_for_selector("#latest-us[data-state=ok]")
    assert pg.text_content("#latest-us .ru-latest-title") == LATEST["title"]
    assert "2026-12-12" in pg.text_content("#latest-us .ru-latest-meta")
    pg.close()


@pytest.mark.parametrize("mode", ["abort", "404", "badjson"])
def test_hub_latest_cards_failure_injection(server, browser, mode):
    """RV-18: network blocked / missing file / malformed JSON → error state + direct link, never stuck loading."""
    pg = browser.new_page()
    if mode == "abort":
        pg.route("**/latest.json", lambda r: r.abort())
    elif mode == "404":
        pg.route("**/latest.json", lambda r: r.fulfill(status=404, body="no"))
    else:
        pg.route("**/latest.json", lambda r: r.fulfill(status=200, content_type="application/json", body="{\"x\":1}"))
    pg.goto(server + "/index.html")
    pg.wait_for_selector("#latest-kr[data-state=error]", timeout=10000)
    for card in ("#latest-us", "#latest-kr"):
        assert "불러오지 못했습니다" in pg.text_content(card + " .ru-latest-title")
        assert "불러오는 중" not in pg.text_content(card)
        assert pg.get_attribute(card + " .ru-latest-link", "href").startswith("https://jihokim1108.github.io/")
    pg.close()


def test_hub_links_work_without_js(server, browser):
    ctx = browser.new_context(java_script_enabled=False)
    pg = ctx.new_page()
    pg.goto(server + "/index.html")
    hrefs = pg.eval_on_selector_all(".ru-latest-link", "els => els.map(e => e.href)")
    assert hrefs == ["https://jihokim1108.github.io/us-market-council/", "https://jihokim1108.github.io/kr-analyst-weekly/"]
    assert "불러오는 중" not in pg.content()
    ctx.close()


def test_hub_is_built_from_partials():
    import subprocess
    import sys
    out = subprocess.run([sys.executable, str(ROOT / "scripts" / "build_hub.py")], capture_output=True, text=True)
    assert out.returncode == 0
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    assert 'id="site-header"' in html and 'id="site-footer"' in html and "{{" not in html


def test_published_pages_have_no_internal_text():
    for page in ("index.html", "apt/index.html"):
        html = (ROOT / page).read_text(encoding="utf-8")
        for bad in ("계산 필요", "ConnectionResetError", "Traceback", "E Fact", "{{", "개편안대로면", "재지정 결과에 따라"):
            assert bad not in html, (page, bad)


def test_home_loads_small_meta_not_market(server, browser):
    pg = browser.new_page()
    urls = []
    pg.on("request", lambda r: urls.append(r.url))
    pg.goto(server + "/index.html")
    pg.wait_for_function("document.getElementById('apt-when').textContent.includes('마지막 갱신')")
    assert "매일 갱신" in pg.text_content("#apt-when")
    assert any(u.endswith("/apt/data/meta.json") for u in urls) and not any("market.json" in u for u in urls)
    pg.close()


def _market(stale):
    m = json.loads((ROOT / "apt/data/market.json").read_text(encoding="utf-8"))
    m["meta"]["stale_regions"] = stale
    m["meta"]["warnings"] = [f"{c} 수집 실패, 지난 데이터 유지: ConnectionResetError(104, 'x')" for c in stale]
    return json.dumps(m, ensure_ascii=False)


@pytest.mark.parametrize("stale,loud,text", [("41430", False, "의왕시는"), ("11440", True, "마포구는")])
def test_apt_failed_region_is_named_and_raw_error_hidden(server, browser, stale, loud, text):
    pg = browser.new_page()
    body = _market([stale])
    pg.route("**/market.json", lambda r: r.fulfill(status=200, content_type="application/json", body=body))
    pg.goto(server + "/apt/index.html")
    pg.wait_for_function("document.getElementById('apt-data-when').textContent.includes('갱신')")
    assert pg.is_visible("#apt-warn") is loud
    where = "#apt-warn-text" if loud else "#apt-data-note"
    assert text in pg.text_content(where) and "이전 값을 표시합니다" in pg.text_content(where)
    assert "ConnectionResetError" not in pg.inner_text("body")
    pg.close()


@pytest.mark.parametrize("today,title", [("2027-05-01", None), ("2027-06-10", "곧 만료, 정책 확인 필요"), ("2027-07-02", "정책 정보가 오래됨")])
def test_apt_policy_expiry_notice(server, browser, today, title):
    ctx = browser.new_context()
    pg = ctx.new_page()
    pg.clock.set_fixed_time(today + "T03:00:00Z")
    pg.goto(server + "/apt/index.html")
    pg.wait_for_function("document.getElementById('apt-data-when').textContent.includes('갱신')")
    assert pg.is_visible("#apt-policy-warn") is bool(title)
    if title:
        assert title in pg.text_content("#apt-policy-warn")
    ctx.close()

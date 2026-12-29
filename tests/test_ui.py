"""research-ui v2 behaviour (Playwright): theme toggle, footnote popover, TOC, copy, hub latest cards.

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


def test_theme_follows_system_and_cycles(server, browser):
    ctx = browser.new_context(color_scheme="dark")
    pg = ctx.new_page()
    pg.goto(server + "/tests/ui_fixture.html")
    theme = lambda: pg.evaluate("document.documentElement.dataset.theme")  # noqa: E731
    bg = lambda: pg.evaluate("getComputedStyle(document.body).backgroundColor")  # noqa: E731
    assert theme() == "system"
    dark = bg()
    pg.click("[data-theme-toggle]")
    assert theme() == "light" and bg() != dark
    pg.reload()
    assert theme() == "light"   # persisted
    pg.click("[data-theme-toggle]")
    assert theme() == "dark" and bg() == dark
    pg.click("[data-theme-toggle]")
    assert theme() == "system"
    ctx.close()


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
    pg.wait_for_selector(".ru-toc a[href='#b'][aria-current=true]")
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
    assert hrefs == ["https://jihokim1108.github.io/portfolio/", "https://jihokim1108.github.io/kr-analyst-weekly/", "https://jihokim1108.github.io/us-market-council/"]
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
    for page in ("index.html",):
        html = (ROOT / page).read_text(encoding="utf-8")
        for bad in ("계산 필요", "ConnectionResetError", "Traceback", "E Fact", "{{", "개편안대로면", "재지정 결과에 따라"):
            assert bad not in html, (page, bad)


# The apartment card reads /apt/data/meta.json, which JihoKim1108/apt publishes. Same shape as that file.
APT_META = {"generated_at": "2026-12-27T20:15+09:00", "sample": False,
            "card": {"headline": "수도권 아파트 거래는 최근 12개월 동안 그 전 12개월보다 11% 늘었다",
                     "facts": [{"label": "12개월 거래", "value": "258,159건 (▲ +11.3%)"}, {"label": "1년 새 평당가가 오른 곳", "value": "67/82 지역"}],
                     "change": "10월 거래 20,358건, 9월보다 ▲ +25.3%"}}


def _apt_meta(pg):
    pg.route("**/apt/data/meta.json", lambda r: r.fulfill(status=200, content_type="application/json",
                                                          body=json.dumps(APT_META, ensure_ascii=False)))


def test_home_card_dates():
    """갱신 지연 표시: 예정일보다 2일 넘게 늦을 때만."""
    import subprocess
    js = """const H = require("./assets/hub.js"), a = require("node:assert/strict");
    a.equal(H.lastDue("weekly", "2026-12-24"), "2026-12-19"); a.equal(H.lastDue("weekly", "2026-12-26"), "2026-12-26");
    a.equal(H.overdue("weekly", "2026-12-12", "2026-12-21"), false); a.equal(H.overdue("weekly", "2026-12-12", "2026-12-22"), true);
    a.equal(H.overdue("weekly", "2026-12-18", "2026-12-24"), false);
    a.equal(H.overdue("daily", "2026-12-22T10:30+09:00", "2026-12-24"), false); a.equal(H.overdue("daily", "2026-12-21T10:30+09:00", "2026-12-24"), true);"""
    out = subprocess.run(["node", "-e", js], cwd=ROOT, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr


def test_home_loads_small_meta_not_market(server, browser):
    pg = browser.new_page()
    _apt_meta(pg)
    urls = []
    pg.on("request", lambda r: urls.append(r.url))
    pg.goto(server + "/index.html")
    pg.wait_for_function("document.getElementById('apt-when').textContent.includes('마지막 갱신')")
    assert "매일 갱신" in pg.text_content("#apt-when")
    assert any(u.endswith("/apt/data/meta.json") for u in urls) and not any("market.json" in u for u in urls)
    pg.close()


PHONE = {"viewport": {"width": 390, "height": 844}, "has_touch": True, "is_mobile": True}


@pytest.mark.parametrize("page", ["/index.html"])
def test_touch_targets_are_44px(server, browser, page):
    ctx = browser.new_context(**PHONE)
    pg = ctx.new_page()
    pg.goto(server + page)
    pg.wait_for_timeout(800)
    small = pg.evaluate("""() => [...document.querySelectorAll('button, .ru-btn, summary, select, input:not([type=radio]):not([type=checkbox]), nav a, .apt-tabs label')]
      .filter(e => e.offsetParent && !e.closest('.leaflet-container')).map(e => [e.textContent.trim().slice(0, 20) || e.name, e.getBoundingClientRect()])
      .filter(([t, r]) => r.height < 43.5 || r.width < 43.5).map(([t, r]) => t + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))""")
    assert small == []
    ctx.close()


def test_home_cards_show_facts_and_change(server, browser):
    ctx = browser.new_context(**PHONE)
    pg = ctx.new_page()
    d = {**LATEST, "headline": "주식은 중립이다", "facts": [{"label": "가", "value": "1"}, {"label": "나", "value": "2"}], "change": "현금 단기 확대→중립"}
    pg.route("**/latest.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(d, ensure_ascii=False)))
    _apt_meta(pg)
    pg.goto(server + "/index.html")
    pg.wait_for_selector("#latest-us[data-state=ok]")
    pg.wait_for_function("document.querySelector('#apt-card .ru-facts li')")
    for c in ("#latest-us", "#latest-kr", "#apt-card"):
        assert pg.locator(c + " .ru-facts li").count() == 2
        assert "직전 대비" in pg.inner_text(c + " .ru-hub-change")
    assert pg.inner_text("#latest-us .ru-latest-title") == "주식은 중립이다"
    assert pg.evaluate("document.querySelector('#latest-us .ru-latest-title').getBoundingClientRect().bottom") <= 844       # 카드 네 개 중 세 개의 결론이 첫 화면에
    ctx.close()


def test_print_opens_details(server, browser):
    pg = browser.new_page()
    pg.goto(server + "/index.html")
    pg.evaluate("window.dispatchEvent(new Event('beforeprint'))")
    assert pg.evaluate("[...document.querySelectorAll('details')].every(d => d.open)")
    pg.evaluate("window.dispatchEvent(new Event('afterprint'))")
    assert pg.evaluate("[...document.querySelectorAll('details')].every(d => !d.open)")
    pg.close()


DECISION = {"date": "2026-12-24", "target": {"kr": 12, "us": 36, "bond": 25, "gold": 7.5, "cash": 19.5}, "chip_share": 47.2,
            "episodes": [{"name": "금융위기", "from": "2007-10", "to": "2009-02", "kr": -41.6, "us": -15.7, "bond": 10, "gold": 94.9, "usd": 57}]}


def test_portfolio_computes_saves_and_clears(server, browser):
    ctx = browser.new_context(viewport={"width": 360, "height": 800})
    ctx.route("**/kr-analyst-weekly/decision.json", lambda r: r.fulfill(json=DECISION))
    pg = ctx.new_page()
    errors, sent = [], []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("request", lambda r: sent.append(r.url))
    pg.goto(server + "/portfolio/")
    pg.wait_for_selector("#pf-body tr")
    assert not pg.is_visible("#pf-result")
    pg.fill("#pf-rows li:nth-child(1) .pf-amt input", "3000")
    pg.fill("#pf-rows li:nth-child(2) .pf-amt input", "1000")
    assert "한국 주식이 목표보다" in pg.inner_text("#pf-say") and pg.locator("#pf-stress tr").count() == 1
    pg.fill("#pf-add", "100")
    assert pg.locator("#pf-add-out li").count() >= 2 and "한국 주식" not in pg.inner_text("#pf-add-out")
    assert pg.evaluate("document.documentElement.scrollWidth - innerWidth") <= 0
    pg.reload()
    pg.wait_for_selector("#pf-stress tr")
    assert pg.input_value("#pf-rows li:nth-child(1) .pf-amt input") == "3,000"
    assert not any("3000" in u for u in sent) and errors == []      # 금액은 밖으로 나가지 않는다
    pg.click("#pf-clear")
    assert pg.evaluate("localStorage.getItem('note.portfolio.v1')") is None and not pg.is_visible("#pf-result")
    ctx.close()


def test_portfolio_reports_missing_target(server, browser):
    ctx = browser.new_context()
    ctx.route("**/kr-analyst-weekly/decision.json", lambda r: r.fulfill(status=404, body=""))
    pg = ctx.new_page()
    pg.goto(server + "/portfolio/")
    pg.wait_for_function("document.getElementById('pf-answer').textContent.includes('불러오지 못했습니다')")
    ctx.close()


def test_portfolio_explains_the_decision(server, browser):
    ctx = browser.new_context()
    d = {**DECISION, "title": "한국 주식은 원래 몫의 절반만 담습니다", "answer": "이번 달 기준입니다.", "prev_target": DECISION["target"], "gap": {"kr": -20.7, "us": 1.2}, "prev_label": "지난달",
         "steps": [{"title": "가", "text": "나"}], "flips": [{"title": "다", "text": "라"}], "loss": "손실 중입니다.", "chip_text": ["마"], "chip_facts": [], "objections": []}
    ctx.route("**/kr-analyst-weekly/decision.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(d, ensure_ascii=False)))
    pg = ctx.new_page()
    pg.goto(server + "/portfolio/")
    pg.wait_for_function("document.querySelectorAll('#pf-mix tr').length === 5")
    assert pg.inner_text("#pf-title") == d["title"] and "−20.7%" in pg.inner_text("#pf-mix") and pg.is_visible("#pf-loss")
    assert not pg.is_visible("#sec-contra") and pg.locator(".ru-jump li:visible").count() == 0
    ctx.close()


XP = {"grids": {"m": {"month": "2020-01"}, "w": {"week": "2023-01-06"}}, "groups": ["가", "나"], "recess": [["2020-03-01", "2020-06-01"]],
      "sets": [{"id": "main", "name": "첫 묶음", "why": "이유", "panels": [{"title": "값", "ids": ["a"]}, {"title": "비율(%)", "ids": ["b", "none"]}]}, {"id": "two", "name": "둘째", "why": "", "panels": [{"title": "값", "ids": ["c"]}]}],
      "series": [{"id": "a", "n": "지수", "g": 0, "u": "", "d": 0, "src": "x", "f": "월", "x": "m", "k": "pct", "v": [100 + i for i in range(72)]},
                 {"id": "b", "n": "금리", "g": 1, "u": "%", "d": 2, "src": "x", "f": "월", "x": "m", "k": "abs", "v": [None, None] + [i / 10 - 2 for i in range(70)]},
                 {"id": "c", "n": "주간", "g": 1, "u": "%", "d": 1, "src": "x", "f": "주", "x": "w", "k": "abs", "v": [i % 5 for i in range(150)]}]}


def test_explorer_sets_ranges_and_custom_pick(server, browser):
    """경제지표 비교 차트: 묶음, 기간, 직접 고르기, 날짜별 값."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 1000})
    pg, errors = ctx.new_page(), []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    html = ('<!doctype html><html lang="ko"><body><main class="ru-wrap"><section id="xp"><div class="xp-sets"></div><div class="xp-range"></div><h2 class="xp-name"></h2><p class="xp-why"></p>'
            '<figure class="xp-fig"><svg></svg></figure><p class="xp-cap">침체</p><table class="xp-stat"><tbody></tbody></table></section><table id="xp-all"></table></main>'
            f'<script id="xp-data" type="application/json">{json.dumps(XP, ensure_ascii=False)}</script><script src="/assets/research-ui/v2/explorer.js"></script></body></html>')
    pg.route("**/xp-test.html*", lambda r: r.fulfill(status=200, content_type="text/html; charset=utf-8", body=html))
    pg.goto(server + "/xp-test.html")
    assert pg.inner_text(".xp-name") == "첫 묶음" and pg.locator(".xp-line").count() == 2 and pg.locator(".xp-stat tbody tr").count() == 2     # 없는 지표는 건너뛴다
    row = pg.inner_text(".xp-stat tbody tr:first-child")
    assert "171" in row and "+7.5%" in row                                       # 12개월 전 159 → 171
    assert not pg.is_visible(".xp-cap")
    pg.click("[data-y='0']")
    assert pg.locator(".xp-rec").count() == 2 and pg.is_visible(".xp-cap")
    pg.hover(".xp-fig svg")
    assert pg.locator(".xp-cur").count() == 1
    pg.click("#xp-all [data-id='c']")
    assert pg.inner_text(".xp-name") == "주간" and pg.url.endswith("?s=c")
    pg.click("#xp-all [data-id='b']")
    assert pg.locator(".xp-pt").count() == 1 and pg.locator(".xp-line").count() == 2     # 단위가 같으면 한 칸에
    pg.goto(server + "/xp-test.html?set=two")
    assert pg.inner_text(".xp-name") == "둘째" and errors == []
    ctx.close()

"""Compose index.html and portfolio/index.html from src/index.template.html + research-ui partials (single source of truth)."""
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "assets" / "research-ui" / "v2"

SOURCES = ("<p>FRED(미 세인트루이스 연준), 한국거래소(KRX OPEN API, 투자자별 거래는 ECOS 재수록본), 한국은행 ECOS, 관세청, 금융감독원 DART, "
           "FactSet Earnings Insight(S&amp;P 500 이익·밸류에이션), 국토교통부 실거래가 공개 API. 가공·해석은 본 사이트의 책임이며, 원천 데이터는 게시하지 않는다.</p>")
DISCLAIMER = ("<p>정보 제공용이며 투자 권유가 아니다. 특정 종목·상품의 매수·매도 의견이나 목표주가를 제시하지 않는다. "
              "AI가 생성한 해석은 틀릴 수 있다. 미국 에이전트 출력은 공개 저작 기반 프레임워크를 적용한 AI 생성물이며 해당 인물의 실제 견해가 아니다.</p>")
GENERATED = "<p>미국·한국 리포트는 매주 토요일 발행 예정이고 부동산은 매일 갱신한다. 카드는 각 보고서의 최신 회차를 바로 불러온다.</p>"


def partial(name: str, **kw: str) -> str:
    s = (UI / "partials" / name).read_text(encoding="utf-8").rstrip("\n")
    for k, v in kw.items():
        s = s.replace("{{" + k + "}}", v)
    return s


def compose(template: str, cur: str, sources: str, disclaimer: str, generated: str) -> str:
    t = (ROOT / "src" / template).read_text(encoding="utf-8")
    return (t.replace("{{HEAD}}", partial("head.html", ASSET="/assets/research-ui/v2/"))
             .replace("{{SITE_HEADER}}", partial("site-header.html", **{k: (' aria-current="page"' if k == cur else "") for k in ("CUR_HOME", "CUR_US", "CUR_KR", "CUR_APT")}))
             .replace("{{SITE_FOOTER}}", partial("site-footer.html", SOURCES=sources, DISCLAIMER=disclaimer, GENERATED=generated)))


def build() -> str:
    html = compose("index.template.html", "CUR_HOME", SOURCES, DISCLAIMER, GENERATED)
    h = hashlib.sha256((ROOT / "assets" / "hub.js").read_bytes()).hexdigest()[:8]
    return html.replace('"/assets/hub.js"', f'"/assets/hub.js?v={h}"')


PF_SOURCES = "<p>목표 비중과 과거 위기의 수익률은 한국 증시 페이지에서 계산한 값이다(한국은행 ECOS, 한국거래소, Shiller, datasets/gold-prices).</p>"
PF_DISCLAIMER = "<p>투자 참고 자료이며 투자 권유가 아니다. 세금, 수수료, 상품별 차이는 계산에 넣지 않는다.</p>"
PF_GENERATED = "<p>목표 비중은 한 달에 한 번 바뀐다.</p>"


def build_portfolio() -> str:
    html = compose("portfolio.template.html", "", PF_SOURCES, PF_DISCLAIMER, PF_GENERATED)
    h = hashlib.sha256((ROOT / "assets" / "portfolio.js").read_bytes()).hexdigest()[:8]
    return html.replace('"/assets/portfolio.js"', f'"/assets/portfolio.js?v={h}"')


if __name__ == "__main__":
    out = build()
    assert "{{" not in out, "unfilled placeholder in index.html"
    (ROOT / "index.html").write_text(out, encoding="utf-8")
    print("index.html written", len(out), "bytes")
    pf = build_portfolio()
    assert "{{" not in pf, "unfilled placeholder in portfolio/index.html"
    (ROOT / "portfolio").mkdir(exist_ok=True)
    (ROOT / "portfolio" / "index.html").write_text(pf, encoding="utf-8")
    print("portfolio/index.html written", len(pf), "bytes")

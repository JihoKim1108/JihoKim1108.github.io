"""Compose index.html from src/index.template.html + research-ui partials (single source of truth)."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "assets" / "research-ui" / "v1"

SOURCES = ("<p>FRED(미 세인트루이스 연준), 한국거래소(KRX OPEN API, 투자자별 거래는 ECOS 재수록본), 한국은행 ECOS, 관세청, 금융감독원 DART, "
           "FactSet Earnings Insight(S&amp;P 500 이익·밸류에이션). 가공·해석은 본 사이트의 책임이며, 원천 데이터는 게시하지 않는다.</p>")
DISCLAIMER = ("<p>정보 제공용이며 투자 권유가 아니다. 특정 종목·상품의 매수·매도 의견이나 목표주가를 제시하지 않는다. "
              "AI가 생성한 해석은 틀릴 수 있다. 미국 에이전트 출력은 공개 저작 기반 프레임워크를 적용한 AI 생성물이며 해당 인물의 실제 견해가 아니다.</p>")
GENERATED = "<p>정적 페이지. 최신 회차 카드는 각 보고서의 <code>latest.json</code>을 읽는다.</p>"


def partial(name: str, **kw: str) -> str:
    s = (UI / "partials" / name).read_text(encoding="utf-8").rstrip("\n")
    for k, v in kw.items():
        s = s.replace("{{" + k + "}}", v)
    return s


def build() -> str:
    t = (ROOT / "src" / "index.template.html").read_text(encoding="utf-8")
    return (t.replace("{{HEAD}}", partial("head.html", ASSET="/assets/research-ui/v1/"))
             .replace("{{SITE_HEADER}}", partial("site-header.html", CUR_HOME=' aria-current="page"', CUR_US="", CUR_KR=""))
             .replace("{{SITE_FOOTER}}", partial("site-footer.html", SOURCES=SOURCES, DISCLAIMER=DISCLAIMER, GENERATED=GENERATED)))


if __name__ == "__main__":
    out = build()
    assert "{{" not in out, "unfilled placeholder"
    (ROOT / "index.html").write_text(out, encoding="utf-8")
    print("index.html written", len(out), "bytes")

"""Compose index.html and apt/index.html from src/*.template.html + research-ui partials (single source of truth)."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "assets" / "research-ui" / "v1"

SOURCES = ("<p>FRED(미 세인트루이스 연준), 한국거래소(KRX OPEN API, 투자자별 거래는 ECOS 재수록본), 한국은행 ECOS, 관세청, 금융감독원 DART, "
           "FactSet Earnings Insight(S&amp;P 500 이익·밸류에이션). 가공·해석은 본 사이트의 책임이며, 원천 데이터는 게시하지 않는다.</p>")
DISCLAIMER = ("<p>정보 제공용이며 투자 권유가 아니다. 특정 종목·상품의 매수·매도 의견이나 목표주가를 제시하지 않는다. "
              "AI가 생성한 해석은 틀릴 수 있다. 미국 에이전트 출력은 공개 저작 기반 프레임워크를 적용한 AI 생성물이며 해당 인물의 실제 견해가 아니다.</p>")
GENERATED = "<p>정적 페이지. 최신 회차 카드는 각 보고서의 <code>latest.json</code>을 읽는다.</p>"

APT_SOURCES = ("<p>국토교통부 아파트 매매·전월세 실거래가 공개 API(공공데이터포털). 매물·호가는 수집하지 않는다. "
               "정책 표는 정부 발표를 보고 직접 갱신한다. 지도 경계는 통계청 SGIS 행정동 경계(공공누리 제1유형)를 vuski/admdongkor가 가공한 자료(CC BY 4.0)를 단순화해 쓰고, "
               "지도 라이브러리는 Leaflet(BSD-2)이다. 배경 지도 타일은 쓰지 않는다.</p>")
APT_DISCLAIMER = ("<p>정보 제공용이며 투자 권유가 아니다. 시세는 실거래 중위값이라 실제 호가와 다를 수 있고, 대출·세금은 일반 규칙으로 계산한 "
                  "추정치다. 급지 등급은 직접 만든 초안이다. 실제 거래 전에는 은행·세무사·구청에 확인해야 한다.</p>")
APT_GENERATED = ("<p>정적 페이지. 실거래 데이터는 GitHub Actions가 매주 갱신한다(<code>apt/data/market.json</code>). 수집을 켜기 전에는 예시 데이터가 들어 있다. "
                 "계산은 브라우저에서 한다.</p>")


def partial(name: str, **kw: str) -> str:
    s = (UI / "partials" / name).read_text(encoding="utf-8").rstrip("\n")
    for k, v in kw.items():
        s = s.replace("{{" + k + "}}", v)
    return s


def compose(template: str, cur_home: str, sources: str, disclaimer: str, generated: str) -> str:
    t = (ROOT / "src" / template).read_text(encoding="utf-8")
    return (t.replace("{{HEAD}}", partial("head.html", ASSET="/assets/research-ui/v1/"))
             .replace("{{SITE_HEADER}}", partial("site-header.html", CUR_HOME=cur_home, CUR_US="", CUR_KR=""))
             .replace("{{SITE_FOOTER}}", partial("site-footer.html", SOURCES=sources, DISCLAIMER=disclaimer, GENERATED=generated)))


def build() -> str:
    return compose("index.template.html", ' aria-current="page"', SOURCES, DISCLAIMER, GENERATED)


def build_apt() -> str:
    return compose("apt.template.html", "", APT_SOURCES, APT_DISCLAIMER, APT_GENERATED)


if __name__ == "__main__":
    for path, out in ((ROOT / "index.html", build()), (ROOT / "apt" / "index.html", build_apt())):
        assert "{{" not in out, f"unfilled placeholder in {path.name}"
        path.write_text(out, encoding="utf-8")
        print(path.relative_to(ROOT), "written", len(out), "bytes")

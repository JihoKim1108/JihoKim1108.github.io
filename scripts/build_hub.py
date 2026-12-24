"""Compose index.html and apt/index.html from src/*.template.html + research-ui partials (single source of truth)."""
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "assets" / "research-ui" / "v2"

SOURCES = ("<p>FRED(미 세인트루이스 연준), 한국거래소(KRX OPEN API, 투자자별 거래는 ECOS 재수록본), 한국은행 ECOS, 관세청, 금융감독원 DART, "
           "FactSet Earnings Insight(S&amp;P 500 이익·밸류에이션), 국토교통부 실거래가 공개 API. 가공·해석은 본 사이트의 책임이며, 원천 데이터는 게시하지 않는다.</p>")
DISCLAIMER = ("<p>정보 제공용이며 투자 권유가 아니다. 특정 종목·상품의 매수·매도 의견이나 목표주가를 제시하지 않는다. "
              "AI가 생성한 해석은 틀릴 수 있다. 미국 에이전트 출력은 공개 저작 기반 프레임워크를 적용한 AI 생성물이며 해당 인물의 실제 견해가 아니다.</p>")
GENERATED = "<p>미국·한국 리포트는 매주 토요일 발행 예정이고 부동산은 매일 갱신한다. 카드는 각 보고서의 최신 회차를 바로 불러온다.</p>"

APT_SOURCES = ("<p>국토교통부 아파트 매매·전월세 실거래가 공개 API(공공데이터포털). 매물·호가는 수집하지 않는다. "
               "정책 표는 정부 발표를 보고 직접 갱신한다. 지도 경계는 통계청 SGIS 행정동 경계(공공누리 제1유형)를 vuski/admdongkor가 가공한 자료(CC BY 4.0)를 단순화해 쓰고, "
               "지도 라이브러리는 Leaflet(BSD-2)이다. 확대했을 때 깔리는 배경 지도는 OpenStreetMap 표준 타일(© OpenStreetMap 기여자, ODbL)이다. 단지 세대수는 국토교통부 공동주택 단지 정보 API에서 가져온다. 단지 위치와 지하철 선로 모양은 OpenStreetMap(© OpenStreetMap 기여자, ODbL)에서 가져온다. 급지는 같은 실거래로 동마다 84㎡ 환산 중위가를 구해 고정 식으로 계산한다(식은 '계산 가정과 한계'에 있다).</p>")
APT_DISCLAIMER = ("<p>정보 제공용이며 투자 권유가 아니다. 시세는 실거래 중위값이라 실제 호가와 다를 수 있고, 대출·세금은 일반 규칙으로 계산한 "
                  "추정치다. 급지는 거래 가격만으로 정한 숫자라 교통·학군 같은 체감 평판과 다를 수 있다. 실제 거래 전에는 은행·세무사·구청에 확인해야 한다.</p>")
APT_GENERATED = ("<p>실거래 데이터는 매일 오전 10시 30분에 자동으로 갱신한다. "
                 "계산은 브라우저에서 하고, 입력값은 어디로도 보내지 않는다.</p>")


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


def bust(html: str, names=("apt.css", "calc.js", "search.js", "app.js", "fav.js", "map.js", "charthover.js")) -> str:
    """Pin /apt/ asset URLs to a content hash so a deploy reaches browsers that cached the old files."""
    for n in names:
        h = hashlib.sha256((ROOT / "apt" / n).read_bytes()).hexdigest()[:8]
        html = html.replace(f'"/apt/{n}"', f'"/apt/{n}?v={h}"')
    return html


def build_apt() -> str:
    return bust(compose("apt.template.html", "CUR_APT", APT_SOURCES, APT_DISCLAIMER, APT_GENERATED))


if __name__ == "__main__":
    for path, out in ((ROOT / "index.html", build()), (ROOT / "apt" / "index.html", build_apt())):
        assert "{{" not in out, f"unfilled placeholder in {path.name}"
        path.write_text(out, encoding="utf-8")
        print(path.relative_to(ROOT), "written", len(out), "bytes")

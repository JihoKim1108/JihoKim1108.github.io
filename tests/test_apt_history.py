"""apt_history: 과거 시세 채우기(가짜 API 응답, 네트워크 없음). python3 -m pytest tests/test_apt_history.py"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import apt_collect as ac  # noqa: E402
import apt_history as ah  # noqa: E402


def xml(items: list[str]) -> str:
    return ("<?xml version='1.0' encoding='UTF-8'?><response><header><resultCode>000</resultCode></header><body><items>"
            + "".join(items) + f"</items><totalCount>{len(items)}</totalCount></body></response>")


def trade(umd, name, area, price, ym, cancel="", direct=""):
    y, m = ym.split("-")
    return (f"<item><aptNm>{name}</aptNm><umdNm>{umd}</umdNm><excluUseAr>{area}</excluUseAr><dealAmount>{price:,}</dealAmount>"
            f"<dealYear>{y}</dealYear><dealMonth>{int(m)}</dealMonth><dealDay>5</dealDay><buildYear>2010</buildYear>"
            f"<cdealType>{cancel}</cdealType><dealingGbn>{direct}</dealingGbn></item>")


def rent(umd, name, area, dep, monthly, ym):
    y, m = ym.split("-")
    return (f"<item><aptNm>{name}</aptNm><umdNm>{umd}</umdNm><excluUseAr>{area}</excluUseAr><deposit>{dep:,}</deposit>"
            f"<monthlyRent>{monthly}</monthlyRent><dealYear>{y}</dealYear><dealMonth>{int(m)}</dealMonth></item>")


class Resp:
    def __init__(self, text, status=200):
        self.text, self.status_code = text, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


def setup(tmp_path, monkeypatch, cfg, market, limit=None):
    data = tmp_path / "data"
    (data / "geo").mkdir(parents=True, exist_ok=True)
    (data / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
    (data / "market.json").write_text(json.dumps(market), encoding="utf-8")
    monkeypatch.setattr(ac, "DATA", data)
    monkeypatch.setattr(ac, "OUT", data / "market.json")
    monkeypatch.setattr(ah, "OUT", data / "history.json")
    monkeypatch.setattr(ah.time, "sleep", lambda s: None)
    calls = {"n": 0}

    def get(self, url, params=None, timeout=None):
        calls["n"] += 1
        if limit is not None and calls["n"] > limit:
            return Resp("", 429)
        sgg, ym = params["LAWD_CD"], params["DEAL_YMD"]
        ym = ym[:4] + "-" + ym[4:]
        if "Rent" in url:
            return Resp(xml([rent("아현동", "마포 푸르지오", 84.9, 60000, 0, ym), rent("아현동", "마포 푸르지오", 84.9, 64000, 0, ym),
                             rent("아현동", "마포 푸르지오", 84.9, 10000, 150, ym)] if sgg == "11440" else []))
        if sgg == "11440":
            return Resp(xml([trade("아현동", "마포 푸르지오", 84.9, 100000, ym), trade("아현동", "마포 푸르지오", 84.9, 120000, ym),
                             trade("아현동", "마포 푸르지오", 84.9, 50000, ym, direct="직거래"),
                             trade("아현동", "마포 푸르지오", 84.9, 130000, ym, cancel="O")]))
        if sgg == "41590" and ym < "2026-02":  # 화성 분구 전: 옛 코드로 신고
            return Resp(xml([trade("반송동", "동탄 시범", 84.0, 70000, ym), trade("봉담읍 수영리", "봉담 자이", 59.0, 40000, ym)]))
        return Resp(xml([]))
    monkeypatch.setattr(ah.requests.Session, "get", get)
    return calls


CFG = {"show_months": 24, "regions": [{"code": "11440", "name": "마포구"}],
       "map_regions": [{"code": "41591", "name": "화성 만세구"}, {"code": "41597", "name": "화성 동탄구"}],
       "lawd_split": {"41590": ["41591", "41593", "41595", "41597"]}}
MARKET = {"dongs": [{"sgg": "41597", "umd": "반송동"}, {"sgg": "41591", "umd": "봉담읍 수영리"}], "complexes": []}


def test_backfill_months_regions_complexes_and_rent(tmp_path, monkeypatch):
    setup(tmp_path, monkeypatch, CFG, MARKET)
    h = ah.run("k", 100000, 100000, 5, end_ym="2026-12")
    months = h["meta"]
    assert months["to"] == "2024-12" and months["from"] == "2017-01" and months["filled_from"] == "2017-01"
    r = h["regions"]["11440"]["2020-03"]
    # 해제 1건은 건수에서 빼고 따로, 직거래·해제는 평당가에서 뺀다. 전세 평당가는 월세 낀 계약을 뺀다.
    assert r[0] == 3 and r[1] == 1
    assert r[2] == int((round(100000 / 84.9 * ac.PYEONG) + round(120000 / 84.9 * ac.PYEONG)) / 2)
    assert r[3] == int(round(62000 / 84.9 * ac.PYEONG))
    cx = h["cx"]["11440|아현동|마포푸르지오"]["84"]
    i = ah.mi("2020-03")
    assert [i, 110000, 2] in cx["t"] and [i, 62000, 2] in cx["j"]
    # 옛 화성 코드 거래는 법정동으로 새 구에 나눠 들어간다(지도 지역 지표만, 단지 집계 없음).
    assert h["regions"]["41597"]["2019-05"][0] == 1 and h["regions"]["41591"]["2019-05"][0] == 1
    assert "41597|반송동|동탄시범" not in h["cx"]


def test_backfill_stops_at_quota_and_resumes_newest_first(tmp_path, monkeypatch):
    calls = setup(tmp_path, monkeypatch, CFG, MARKET, limit=30)
    h = ah.run("k", 100000, 100000, 5, end_ym="2026-12")
    done = sorted(m for m, v in h["regions"]["11440"].items() if v[0] is not None)
    assert done and done[-1] == "2024-12" and done[0] > "2017-01"   # 최신 달부터 채움
    n1 = calls["n"]
    setup(tmp_path, monkeypatch, CFG, MARKET)
    h2 = ah.run("k", 100000, 100000, 5, end_ym="2026-12")
    assert h2["meta"]["filled_from"] == "2017-01"
    assert h2["regions"]["11440"]["2024-12"] == h["regions"]["11440"]["2024-12"] and n1 > 0


def test_budget_limits_calls(tmp_path, monkeypatch):
    calls = setup(tmp_path, monkeypatch, CFG, MARKET)
    ah.run("k", 12, 5, 5, end_ym="2026-12")
    assert calls["n"] <= 17


def test_region_promoted_to_detail_is_refilled(tmp_path, monkeypatch):
    """지역 지표만 받던 시군구를 단지 집계 지역으로 바꾸면 과거 단지 시세를 다시 채운다."""
    setup(tmp_path, monkeypatch, {**CFG, "regions": [], "map_regions": [{"code": "11440", "name": "마포구"}], "lawd_split": {}}, MARKET)
    h = ah.run("k", 100000, 100000, 5, end_ym="2026-12")
    assert not h["cx"]
    calls = setup(tmp_path, monkeypatch, {**CFG, "lawd_split": {}, "map_regions": []}, MARKET)
    h = ah.run("k", 100000, 100000, 5, end_ym="2026-12")
    assert h["cx"]["11440|아현동|마포푸르지오"]["84"]["t"] and h["meta"]["filled_from"] == "2017-01"
    n = calls["n"]
    ah.run("k", 100000, 100000, 5, end_ym="2026-12")
    assert calls["n"] == n                      # 다 채운 뒤에는 다시 부르지 않는다


def test_old_history_file_is_not_refetched():
    h = {"regions": {"11440": {"2024-12": [1, 0, 5, None]}, "11680": {"2024-12": [1, 0, 5, None]}}, "cx": {"11440|a|b": {}}}
    ah.init_cx_done(h)
    assert ah.trade_done(h, "11440", "2024-12", True) and not ah.trade_done(h, "11680", "2024-12", True)

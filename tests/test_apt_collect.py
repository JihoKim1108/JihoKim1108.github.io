"""apt_collect: XML 파싱과 집계(네트워크 없음). python3 -m pytest tests/test_apt_collect.py"""
import json
import sys
import urllib.parse
from pathlib import Path

import pytest
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import apt_collect as ac  # noqa: E402

TRADE_XML = """<?xml version="1.0" encoding="UTF-8"?><response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header>
<body><items>
<item><aptNm>마포 래미안푸르지오</aptNm><umdNm>아현동</umdNm><excluUseAr>84.59</excluUseAr><dealAmount>200,000</dealAmount>
<dealYear>2026</dealYear><dealMonth>10</dealMonth><dealDay>3</dealDay><buildYear>2014</buildYear><cdealType> </cdealType></item>
<item><aptNm>마포 래미안푸르지오</aptNm><umdNm>아현동</umdNm><excluUseAr>84.97</excluUseAr><dealAmount>210,000</dealAmount>
<dealYear>2026</dealYear><dealMonth>11</dealMonth><dealDay>9</dealDay><buildYear>2014</buildYear><cdealType>O</cdealType></item>
<item><aptNm>마포 래미안푸르지오</aptNm><umdNm>아현동</umdNm><excluUseAr>84.97</excluUseAr><dealAmount>190,000</dealAmount>
<dealYear>2025</dealYear><dealMonth>3</dealMonth><dealDay>9</dealDay><buildYear>2014</buildYear></item>
<item><aptNm>마포 래미안푸르지오</aptNm><umdNm>아현동</umdNm><excluUseAr>84.97</excluUseAr><dealAmount>120,000</dealAmount>
<dealYear>2026</dealYear><dealMonth>11</dealMonth><dealDay>20</dealDay><buildYear>2014</buildYear><dealingGbn>직거래</dealingGbn></item>
</items><numOfRows>1000</numOfRows><pageNo>1</pageNo><totalCount>4</totalCount></body></response>"""

CFG = {"trade_months": 24, "rent_months": 12, "median_months": 6, "volume_lag": 0,
       "benchmarks": [{"label": "마포래미안푸르지오", "sgg": "11440", "umd": "아현동", "match": ["마포래미안푸르지오"], "area": 84}]}


def test_parse_and_aggregate():
    items, total = ac.parse_items(TRADE_XML)
    assert total == 4
    trades = [ac.parse_trade(i, "11440") for i in items]
    assert trades[1]["cancel"] and not trades[0]["cancel"]
    assert trades[3]["direct"] and not trades[0]["direct"]
    rents = [{"sgg": "11440", "umd": "아현동", "name": "마포 래미안푸르지오", "area": 84.9, "deposit": 100000, "monthly": 0, "date": "2026-11-01"},
             {"sgg": "11440", "umd": "아현동", "name": "마포 래미안푸르지오", "area": 84.9, "deposit": 50000, "monthly": 200, "date": "2026-11-01"}]
    agg = ac.aggregate(trades, rents, "2026-12", CFG, ["11440"])
    (c,) = agg["complexes"]
    (s,) = c["sizes"]
    assert s["area"] == 84 and s["med"] == 200000 and s["n6"] == 1 and s["n24"] == 2  # 해제·직거래 제외
    assert c["recent"][0] == ["2026-11-20", 84, None, 120000, 1]                      # 직거래는 표시만
    assert s["jeonse"] == 100000 and s["jn"] == 1                                     # 월세 제외
    assert agg["benchmarks"] == {"마포래미안푸르지오": c["id"]}
    r = agg["regions"][0]
    assert r["newhigh_ratio"] == 1.0 and r["cancel_ratio"] == 0.333  # 직거래도 거래량에는 센다
    assert len(s["m"]) == 24 and s["m"][-3] == 200000
    (d,) = agg["dongs"]                                                                # 동 급지용 84㎡ 환산 중위가
    assert d["umd"] == "아현동" and d["n"] == 1 and d["win"] == 12 and d["n6"] == 1


def test_api_error_raises():
    bad = "<response><header><resultCode>30</resultCode><resultMsg>SERVICE KEY IS NOT REGISTERED</resultMsg></header></response>"
    with pytest.raises(RuntimeError):
        ac.parse_items(bad)


def test_months():
    assert ac.months_back("2026-02", 3) == ["2025-12", "2026-01", "2026-02"]


def test_map_regions_and_trends():
    t = lambda sgg, name, area, price, date, cancel=False, filler=False: {  # noqa: E731
        "sgg": sgg, "umd": "아현동", "name": name, "area": area, "price": price, "date": date, "built": 2014,
        "floor": 7, "cancel": cancel, "filler": filler}
    trades = [t("11440", "A", 84.9, 200000, "2026-11-02"), t("11440", "A", 84.9, 190000, "2025-11-02"),
              t("11440", "", 84.9, 150000, "2026-10-01", filler=True),
              t("11680", "B", 84.9, 300000, "2026-11-05"), t("11680", "B", 84.9, 250000, "2025-11-05")]
    agg = ac.aggregate(trades, [], "2026-12", CFG, ["11440", "11680"], ["11440"])
    assert [c["name"] for c in agg["complexes"]] == ["A"]            # 지도 전용 지역·예시 채움 거래는 단지에서 빠진다
    (s,) = agg["complexes"][0]["sizes"]
    assert sum(s["t"]) == 2 and s["t"][-2] == 1
    assert agg["complexes"][0]["recent"][0] == ["2026-11-02", 84, 7, 200000]
    gangnam = [r for r in agg["regions"] if r["code"] == "11680"][0]
    assert gangnam["detail"] is False and gangnam["n12"] == 1
    assert gangnam["ppp6"] == round(300000 / 84.9 * ac.PYEONG)
    assert gangnam["ppp_yoy"] == round(gangnam["ppp6"] / round(250000 / 84.9 * ac.PYEONG) - 1, 3)
    assert gangnam["monthly"][-2]["ppp"] == gangnam["ppp6"]


def test_volume_window_skips_unreported_months():
    t = lambda date, cancel=False: {"sgg": "11440", "umd": "아현동", "name": "A", "area": 84.9, "price": 100000,  # noqa: E731
                                    "date": date, "built": 2014, "floor": 3, "cancel": cancel}
    trades = [t("2026-12-01"), t("2026-11-01"), t("2026-10-01"), t("2026-10-02", True), t("2025-10-01"), t("2025-10-02")]
    cfg = dict(CFG, trade_months=26, show_months=24, volume_lag=2)
    agg = ac.aggregate(trades, [], "2026-12", cfg, ["11440"])
    (r,) = agg["regions"]
    assert agg["vol_window"] == ["2025-11", "2026-10"]
    assert r["n12"] == 1 and r["prev12"] == 2 and r["yoy"] == -0.5      # 11·12월(신고 기한 전)은 빼고 센다
    assert r["cancel_ratio"] == 0.5
    assert len(r["monthly"]) == 24 and r["monthly"][-1]["n"] == 1        # 월별 막대는 그대로 보여 준다


def test_merge_split_complex():
    t = lambda name, price, d: {"sgg": "11440", "umd": "아현동", "name": name, "area": 84.9, "price": price,
                                "date": d, "built": 2014, "floor": 5, "cancel": False, "direct": False}
    trades = [t("마포래미안푸르지오1단지", 250000, "2026-11-02"), t("마포래미안푸르지오3단지", 240000, "2026-11-10"),
              t("마포래미안푸르지오4단지", 260000, "2026-11-20")]
    cfg = dict(CFG, merge=[{"sgg": "11440", "umd": "아현동", "pattern": r"^마포래미안푸르지오\s*\d+단지$", "name": "마포래미안푸르지오"}])
    agg = ac.aggregate(trades, [], "2026-12", cfg, ["11440"])
    (c,) = agg["complexes"]
    assert c["name"] == "마포래미안푸르지오" and c["sizes"][0]["n6"] == 3 and c["sizes"][0]["med"] == 250000
    assert agg["benchmarks"] == {"마포래미안푸르지오": c["id"]}


def test_assign_split_moves_old_code_trades():
    def t(sgg, umd, price, date="2026-03-02"):
        return {"sgg": sgg, "umd": umd, "name": "A", "area": 84.0, "floor": 5, "date": date, "price": price, "cancel": False}
    new = [t("28290", "마전동", 50000, "2026-09-01"), t("28275", "청라동", 70000, "2026-09-01")]
    old = [t("28260", "마전동", 48000), t("28260", "청라동", 69000), t("28260", "불로동", 40000),
           t("28260", "없는동", 1), dict(t("28260", "청라동", 70000, "2026-09-01"))]
    geo = {"28290": ["불로대곡"], "28275": ["청라"]}
    moved, dropped = ac.assign_split(old, new, ["28275", "28290"], geo)
    got = {(m["umd"], m["sgg"]) for m in moved}
    assert got == {("마전동", "28290"), ("청라동", "28275"), ("불로동", "28290")}
    assert len(moved) == 3  # 새 코드에 이미 있는 같은 거래는 빼고
    assert dropped == 1
    assert ac.dkey("금호동4가") == "금호" and ac.dkey("불로대곡동") == "불로대곡"


def test_kapt_parse_and_match():
    js = '{"response":{"header":{"resultCode":"00","resultMsg":"OK"},"body":{"items":[{"kaptCode":"A1","kaptName":"마포래미안푸르지오","as3":"아현동"},{"kaptCode":"A2","kaptName":"공덕자이","as3":"공덕동"}],"totalCount":2}}}'
    assert [i["kaptCode"] for i in ac.kapt_items(js)] == ["A1", "A2"]
    one = '{"response":{"header":{"resultCode":"00"},"body":{"item":{"kaptCode":"A1","kaptdaCnt":"3885"}}}}'
    assert ac.kapt_items(one) == [{"kaptCode": "A1", "kaptdaCnt": "3885"}]
    xml = "<response><header><resultCode>00</resultCode></header><body><item><kaptCode>A1</kaptCode><kaptdaCnt>3885</kaptdaCnt></item></body></response>"
    assert ac.kapt_items(xml) == [{"kaptCode": "A1", "kaptdaCnt": "3885"}]
    with pytest.raises(RuntimeError):
        ac.kapt_items("<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>")
    lst = [{"code": "A1", "n": "마포래미안푸르지오", "umd": "아현동"}, {"code": "A3", "n": "래미안", "umd": "공덕동"}]
    assert ac.kapt_match({"name": "마포 래미안푸르지오", "umd": "아현동"}, lst) == ["A1"]
    assert ac.kapt_match({"name": "마포래미안푸르지오", "umd": "공덕동"}, lst) == []


def test_attach_households_caps_new_calls(tmp_path, monkeypatch):
    monkeypatch.setattr(ac, "KAPT", tmp_path / "kapt.json")
    lst = [{"kaptCode": f"K{i}", "kaptName": f"단지{i}호", "as3": "아현동"} for i in range(3)]
    seen = []

    def fake_get(sess, url, params):
        if url == ac.KAPT_LIST_URL:
            return lst
        seen.append(params["kaptCode"])
        return [{"kaptdaCnt": "100"}]

    monkeypatch.setattr(ac, "kapt_get", fake_get)
    cx = [{"id": str(i), "sgg": "11440", "name": f"단지{i}호", "umd": "아현동", "sizes": [{"n24": i}]} for i in range(3)]
    warn = []
    ac.attach_households("k", cx, warn, max_new=2)
    assert seen == ["K2", "K1"]          # 거래 많은 단지부터
    assert [c.get("hh") for c in cx] == [None, 100, 100]
    assert any("다음 실행" in w for w in warn)


def test_redact_hides_service_key_in_warnings():
    key = "abc/def+ghi=="
    msg = ("403 Client Error: Forbidden for url: https://apis.data.go.kr/x?serviceKey="
           + urllib.parse.quote(key, safe="") + "&sigunguCode=11170")
    out = ac.redact(msg, key)
    assert "serviceKey=***" in out and "abc" not in out and "11170" in out
    assert ac.redact(f"raw {key} end", key) == "raw *** end"


def test_attach_households_403_gives_plain_warning(monkeypatch, tmp_path):
    monkeypatch.setattr(ac, "KAPT", tmp_path / "kapt.json")
    resp = requests.Response()
    resp.status_code = 403

    def boom(*a, **k):
        raise requests.HTTPError("403 Client Error: Forbidden for url: https://x?serviceKey=SECRET", response=resp)

    monkeypatch.setattr(ac, "kapt_get", boom)
    warnings = []
    ac.attach_households("SECRET", [{"id": "a", "sgg": "11170", "sizes": []}], warnings)
    assert warnings == ["세대수: 공동주택 단지 목록 API 사용 승인이 아직 없어 세대수는 지난 값만 쓴다"]


def test_attach_households_skips_empty_answers_and_keeps_lists(tmp_path, monkeypatch):
    monkeypatch.setattr(ac, "KAPT", tmp_path / "kapt.json")
    monkeypatch.setattr(ac, "KAPT_EMPTY_STOP", 2)
    # 예전 실행이 빈 응답을 저장해 둔 항목은 다시 부른다
    (tmp_path / "kapt.json").write_text('{"info":{"K0":{"hh":null,"dong":null,"used":""}}}', encoding="utf-8")
    lst = [{"kaptCode": f"K{i}", "kaptName": f"단지{i}호", "as3": "아현동"} for i in range(4)]
    seen = []

    def fake_get(sess, url, params):
        if url == ac.KAPT_LIST_URL:
            return lst
        seen.append(params["kaptCode"])
        return [{"kaptdaCnt": "100"}] if params["kaptCode"] == "K3" else []

    monkeypatch.setattr(ac, "kapt_get", fake_get)
    cx = [{"id": str(i), "sgg": "11440", "name": f"단지{i}호", "umd": "아현동", "sizes": [{"n24": i}]} for i in range(4)]
    warn = []
    ac.attach_households("k", cx, warn, pause=0, backoff=0)
    assert seen == ["K3", "K2", "K1"]     # 빈 응답 두 번 이어지면 멈춘다
    assert [c.get("hh") for c in cx] == [None, None, None, 100]
    saved = json.loads((tmp_path / "kapt.json").read_text(encoding="utf-8"))
    assert list(saved["info"]) == ["K3"]   # 빈 응답은 저장하지 않는다
    assert saved["lists"]["11440"][0] == ["K0", "단지0호", "아현동"]
    assert any("빈 응답" in w for w in warn)

    # 목록 API가 막혀도 저장한 목록으로 다시 맞춘다
    def list_down(sess, url, params):
        if url == ac.KAPT_LIST_URL:
            raise RuntimeError("down")
        return [{"kaptdaCnt": "50"}]

    monkeypatch.setattr(ac, "kapt_get", list_down)
    cx2 = [{"id": "x", "sgg": "11440", "name": "단지1호", "umd": "아현동", "sizes": []}]
    ac.attach_households("k", cx2, [], pause=0, backoff=0)
    assert cx2[0]["hh"] == 50


def test_attach_households_backs_off_once_then_slows(tmp_path, monkeypatch):
    monkeypatch.setattr(ac, "KAPT", tmp_path / "kapt.json")
    lst = [{"kaptCode": f"K{i}", "kaptName": f"단지{i}호", "as3": "아현동"} for i in range(3)]
    answers = {"K2": [[{"kaptdaCnt": "100"}]], "K1": [[], [], [{"kaptdaCnt": "70"}]], "K0": [[{"kaptdaCnt": "40"}]]}
    slept = []

    def fake_get(sess, url, params):
        if url == ac.KAPT_LIST_URL:
            return lst
        return answers[params["kaptCode"]].pop(0)

    monkeypatch.setattr(ac, "kapt_get", fake_get)
    monkeypatch.setattr(ac.time, "sleep", lambda s: slept.append(s))
    cx = [{"id": str(i), "sgg": "11440", "name": f"단지{i}호", "umd": "아현동", "sizes": [{"n24": i}]} for i in range(3)]
    ac.attach_households("k", cx, [], pause=0, backoff=5)
    assert [c.get("hh") for c in cx] == [40, 70, 100]
    assert slept == [5, 1.0]             # 새 연결로 바로 한 번, 쉬고 한 번 더 불러 받은 뒤로는 1초 간격


def test_households_only_keeps_trades_and_skips_trade_api(tmp_path, monkeypatch):
    out = tmp_path / "market.json"
    out.write_text(json.dumps({"meta": {"sample": False, "warnings": ["세대수: 지난 경고", "다른 경고"]},
                               "complexes": [{"id": "a", "sgg": "11440", "sizes": [{"area": 84, "med": 1, "n24": 3, "m": [None, 5], "t": [0, 1], "j": [None, None], "jt": [0, 0]}],
                                              "recent": [["2026-12-01", 84, 3, 5]]}]}, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(ac, "OUT", out)
    monkeypatch.setenv("MOLIT_SERVICE_KEY", "k")
    monkeypatch.setattr(ac, "fetch_region", lambda *a, **k: pytest.fail("실거래 API를 부르면 안 된다"))

    def fake_attach(key, cx, warnings, **kw):
        cx[0]["hh"] = 120
        warnings.append("세대수: 새 경고")
    monkeypatch.setattr(ac, "attach_households", fake_attach)
    assert ac.main(["--households-only"]) == 0
    got = json.loads(out.read_text(encoding="utf-8"))
    c = got["complexes"][0]
    assert c["hh"] == 120 and "recent" not in c and "m" not in c["sizes"][0]   # 첫 화면 파일에는 요약만
    part = json.loads((tmp_path / "cx" / "11440.json").read_text(encoding="utf-8"))["cx"]["a"]
    assert part == {"recent": [["2026-12-01", 84, 3, 5]], "z": {"84": [[None, 5], [0, 1], [None, None], [0, 0]]}}
    assert ac.load_existing()["complexes"][0]["sizes"][0]["m"] == [None, 5]     # 다시 읽으면 붙는다
    assert got["meta"]["warnings"] == ["다른 경고", "세대수: 새 경고"]


def test_cx_change_matches_map_rule():
    z = {"area": 100, "m": [None] * 18 + [10000, None, None, 11000, None, None], "t": [0] * 18 + [3, 0, 0, 3, 0, 0]}
    assert ac.cx_change({"sizes": [z]})[0] is None                       # 그 전 6개월 거래가 없다
    z = {"area": 100, "m": [None] * 12 + [10000] + [None] * 5 + [11000] + [None] * 5, "t": [0] * 12 + [3] + [0] * 5 + [3] + [0] * 5}
    assert ac.cx_change({"sizes": [z]}) == [0.1, 3, 3]


def test_region_without_policy_stops_before_fetching(tmp_path, monkeypatch):
    (tmp_path / "config.json").write_text(json.dumps({"regions": [{"code": "99999", "name": "x"}]}), encoding="utf-8")
    (tmp_path / "policy.json").write_text(json.dumps({"regions": {}}), encoding="utf-8")
    monkeypatch.setattr(ac, "DATA", tmp_path)
    monkeypatch.setattr(ac, "fetch_region", lambda *a, **k: pytest.fail("정책이 없으면 부르지 않는다"))
    monkeypatch.setenv("MOLIT_SERVICE_KEY", "k")
    assert ac.main([]) == 1


def test_compact_warnings_uses_names_and_hides_raw_errors():
    names = {"11140": "중구", "11215": "광진구", "41430": "의왕시", "41820": "가평군"}
    raw = "41430 수집 실패, 지난 데이터 유지: 41430 2025-03: ('Connection aborted.', ConnectionResetError(104, 'Connection reset by peer'))"
    assert ac.compact_warnings([raw], names) == ["의왕시는 새 데이터를 받지 못해 이전 값을 표시합니다."]
    ws = [f"{c} 수집 실패, 지난 데이터 유지: {c} 2024-11: 429 Client Error: Too Many Requests for url: x" for c in ("11140", "11215")]
    ws += ["41820 수집 실패, 지난 데이터 유지: timeout", "41590(옛 코드) 수집 실패: HTTPError(500)", "세대수: 멈췄다"]
    got = ac.compact_warnings(ws, names)
    assert got == ["하루 호출 한도에 걸려 중구·광진구는 이전 값을 표시합니다. 다음 날 다시 받습니다.",
                   "가평군은 새 데이터를 받지 못해 이전 값을 표시합니다.",
                   "행정구역이 나뉘기 전 거래 일부를 받지 못했습니다.", "세대수: 멈췄다"]
    many = ac.compact_warnings([f"{c} 수집 실패, 지난 데이터 유지: x" for c in names], names)
    assert many == ["중구·광진구·의왕시 등 4곳은 새 데이터를 받지 못해 이전 값을 표시합니다."]
    assert ac.compact_warnings(["다른 경고"]) == ["다른 경고"]


def test_small_meta_file_matches_market():
    data = Path(ac.__file__).resolve().parents[1] / "apt" / "data"
    meta = json.loads((data / "meta.json").read_text(encoding="utf-8"))
    assert (data / "meta.json").stat().st_size < 2000
    assert {"generated_at", "sample", "stale_regions"} <= set(meta)


def test_short_reason_keeps_public_warnings_short():
    import requests
    to = requests.exceptions.ConnectTimeout("HTTPSConnectionPool(host='apis.data.go.kr'): url /x?serviceKey=abc timed out")
    assert ac.short_reason(to) == "공공데이터포털 서버가 응답하지 않음"
    err = requests.exceptions.HTTPError("429")
    err.response = type("R", (), {"status_code": 429})()
    assert ac.short_reason(err) == "하루 호출 한도 초과"
    assert "serviceKey" not in ac.short_reason(to)


def test_kapt_match_loose_strips_place_words_and_keeps_phase():
    lst = [{"code": "A1", "n": "수지현대", "umd": "풍덕천동"}, {"code": "A2", "n": "응봉대림1차", "umd": "응봉동"},
           {"code": "A3", "n": "응봉대림2차", "umd": "응봉동"}, {"code": "A4", "n": "고덕센트럴아이파크", "umd": "상일동"},
           {"code": "A5", "n": "금호벽산", "umd": "금호동1가"}, {"code": "A6", "n": "금호벽산(임대)", "umd": "금호동1가"}]
    def c(umd, name):
        return {"sgg": "x", "umd": umd, "name": name}
    assert ac.kapt_match(c("풍덕천동", "현대"), lst) == []
    assert ac.kapt_match_loose(c("풍덕천동", "현대"), lst) == ["A1"]
    assert ac.kapt_match_loose(c("응봉동", "대림(2차)"), lst) == ["A3"]
    assert ac.kapt_match_loose(c("상일동", "고덕센트럴IPARK"), lst) == ["A4"]
    assert ac.kapt_match_loose(c("금호동1가", "벽산"), lst) == ["A5"]
    assert ac.kapt_match_loose(c("다른동", "현대"), lst) == []


def test_home_card_numbers_come_from_the_regions():
    months = [{"ym": "2026-09", "n": 10}, {"ym": "2026-10", "n": 15}, {"ym": "2026-11", "n": 1}, {"ym": "2026-12", "n": 0}]
    m = {"meta": {"end_ym": "2026-12", "stale_regions": ["2"]}, "regions": [
        {"code": "1", "n12": 120, "prev12": 100, "ppp_yoy": 0.1, "monthly": months},
        {"code": "2", "n12": 999, "prev12": 1, "ppp_yoy": 0.1, "monthly": months}]}
    c = ac.home_card(m)
    assert "20% 늘었다" in c["headline"]
    assert c["facts"][0]["value"].startswith("120건") and c["facts"][1]["value"] == "1/1 지역"
    assert c["change"] == "10월 거래 15건, 9월보다 ▲ +50.0%"


# ── 재시도·포털 장애 ─────────────────────────────────────
ONE_XML = ("<response><header><resultCode>000</resultCode></header><body><items>"
           "<item><aptNm>가</aptNm></item></items><totalCount>1</totalCount></body></response>")


class FakeResp:
    def __init__(self, status=200, text=ONE_XML):
        self.status_code, self.text = status, text

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.exceptions.HTTPError(f"HTTP {self.status_code}", response=self)


class FakeSess:
    def __init__(self, answers):
        self.answers, self.calls, self.closed = list(answers), 0, 0

    def get(self, url, params=None, timeout=None):
        self.calls += 1
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a

    def close(self):
        self.closed += 1


@pytest.fixture(autouse=True)
def _no_wait(monkeypatch):
    ac._MONTH_CACHE.clear()
    monkeypatch.setattr(ac.time, "sleep", lambda s: None)
    yield
    ac._MONTH_CACHE.clear()


def test_fetch_month_retries_dropped_connections_and_caches():
    s = FakeSess([requests.exceptions.ConnectionError("Remote end closed connection without response"),
                  requests.exceptions.ConnectionError("Connection reset by peer"), FakeResp()])
    assert len(ac.fetch_month(s, ac.TRADE_URL, "k", "11440", "2026-11")) == 1
    assert s.calls == 3 and s.closed == 2                      # 끊긴 연결은 버리고 새로 맺는다
    assert len(ac.fetch_month(s, ac.TRADE_URL, "k", "11440", "2026-11")) == 1
    assert s.calls == 3                                        # 받은 달은 다시 부르지 않는다


def test_fetch_month_gives_up_after_five_connect_timeouts():
    s = FakeSess([requests.exceptions.ConnectTimeout("timed out")] * 6)
    with pytest.raises(ac.FetchError) as ei:
        ac.fetch_month(s, ac.TRADE_URL, "k", "11440", "2026-11")
    assert ei.value.net and s.calls == ac.FETCH_TRIES


def test_fetch_month_stops_at_once_on_daily_limit():
    s = FakeSess([FakeResp(429), FakeResp()])
    with pytest.raises(ac.QuotaError):
        ac.fetch_month(s, ac.TRADE_URL, "k", "11440", "2026-11")
    assert s.calls == 1
    limit = ("<response><header><resultCode>22</resultCode>"
             "<resultMsg>LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS ERROR.</resultMsg></header></response>")
    s = FakeSess([FakeResp(200, limit), FakeResp()])
    with pytest.raises(ac.QuotaError):
        ac.fetch_month(s, ac.TRADE_URL, "k", "11440", "2026-11")
    assert s.calls == 1


def test_fetch_month_does_not_hammer_on_api_errors():
    bad = "<response><header><resultCode>30</resultCode><resultMsg>SERVICE KEY IS NOT REGISTERED</resultMsg></header></response>"
    s = FakeSess([FakeResp(200, bad)] * 5)
    with pytest.raises(ac.FetchError) as ei:
        ac.fetch_month(s, ac.TRADE_URL, "k", "11440", "2026-11")
    assert not ei.value.net and s.calls == 3


def test_collect_regions_retries_failed_region_once_more(monkeypatch):
    tries = {}

    def fake_region(key, code, tm, rm):
        tries[code] = tries.get(code, 0) + 1
        if code == "41390" and tries[code] == 1:
            raise ac.FetchError("41390 2024-11: Remote end closed connection without response", net=True)
        return [{"sgg": code}], []

    monkeypatch.setattr(ac, "fetch_region", fake_region)
    got, failed = ac.collect_regions("k", ["11440", "41390", "11680"], ["11440"], ["2026-11"], ["2026-11"])
    assert set(got) == {"11440", "41390", "11680"} and not failed
    assert tries == {"11440": 1, "41390": 2, "11680": 1}


def test_collect_regions_waits_out_a_portal_outage_then_skips_the_rest(monkeypatch):
    calls = []

    def down(key, code, tm, rm):
        calls.append(code)
        raise ac.FetchError(f"{code} 2024-11: Connection to apis.data.go.kr timed out", net=True)

    probes = []
    monkeypatch.setattr(ac, "fetch_region", down)
    monkeypatch.setattr(ac, "portal_up", lambda *a: probes.append(1) or False)
    codes = [f"1{i:04d}" for i in range(10)]
    got, failed = ac.collect_regions("k", codes, [], ["2026-11"], [])
    assert not got and set(failed) == set(codes)
    assert calls == codes[:ac.OUTAGE_REGIONS]                  # 4곳에서 멈추고 남은 지역은 부르지 않는다
    assert len(probes) == ac.OUTAGE_WAIT // ac.PROBE_EVERY      # 기다리는 동안 5분마다 한 번씩만 확인


def test_collect_regions_resumes_when_the_portal_comes_back(monkeypatch):
    up = {"v": False}

    def flaky(key, code, tm, rm):
        if not up["v"]:
            raise ac.FetchError(f"{code}: timed out", net=True)
        return [{"sgg": code}], []

    def probe(*a):
        up["v"] = True
        return True

    monkeypatch.setattr(ac, "fetch_region", flaky)
    monkeypatch.setattr(ac, "portal_up", probe)
    codes = [f"1{i:04d}" for i in range(6)]
    got, failed = ac.collect_regions("k", codes, [], ["2026-11"], [])
    assert set(got) == set(codes) and not failed                # 처음 4곳은 두 번째 시도에서 받는다


def test_collect_regions_stops_calling_after_daily_limit(monkeypatch):
    calls = []

    def limited(key, code, tm, rm):
        calls.append(code)
        if code == "11200":
            raise ac.QuotaError("11200 2024-11: HTTP 429 Too Many Requests (하루 호출 한도)")
        return [], []

    monkeypatch.setattr(ac, "fetch_region", limited)
    got, failed = ac.collect_regions("k", ["11440", "11200", "11170", "11590"], [], ["2026-11"], [])
    assert calls == ["11440", "11200"] and set(failed) == {"11200", "11170", "11590"}
    ws = [f"{c} 수집 실패, 지난 데이터 유지: {e}" for c, e in failed.items()]
    assert ac.compact_warnings(ws)[0].startswith("하루 호출 한도")


def test_collect_due_only_reruns_when_the_last_collection_failed():
    now = ac.dt.datetime(2026, 12, 25, 21, 30, tzinfo=ac.KST)
    ok = {"generated_at": "2026-12-25T16:40+09:00", "sample": False, "stale_regions": ["41390"]}
    assert ac.collect_due(ok, now)[0] is False                  # 오늘 받았으면 예비 실행은 건너뛴다
    assert ac.collect_due({**ok, "generated_at": "2026-12-24T19:56+09:00"}, now)[0] is True
    assert ac.collect_due({**ok, "stale_regions": [str(i) for i in range(12)]}, now)[0] is True
    assert ac.collect_due({"generated_at": "x", "sample": False}, now)[0] is True
    assert ac.collect_due(None, now)[0] is True

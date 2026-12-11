"""apt_collect: XML 파싱과 집계(네트워크 없음). python3 -m pytest tests/test_apt_collect.py"""
import sys
from pathlib import Path

import pytest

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
</items><numOfRows>1000</numOfRows><pageNo>1</pageNo><totalCount>3</totalCount></body></response>"""

CFG = {"trade_months": 24, "rent_months": 12, "median_months": 6,
       "benchmarks": [{"label": "마포래미안푸르지오", "sgg": "11440", "umd": "아현동", "match": ["마포래미안푸르지오"], "area": 84}]}


def test_parse_and_aggregate():
    items, total = ac.parse_items(TRADE_XML)
    assert total == 3
    trades = [ac.parse_trade(i, "11440") for i in items]
    assert trades[1]["cancel"] and not trades[0]["cancel"]
    rents = [{"sgg": "11440", "umd": "아현동", "name": "마포 래미안푸르지오", "area": 84.9, "deposit": 100000, "monthly": 0, "date": "2026-11-01"},
             {"sgg": "11440", "umd": "아현동", "name": "마포 래미안푸르지오", "area": 84.9, "deposit": 50000, "monthly": 200, "date": "2026-11-01"}]
    agg = ac.aggregate(trades, rents, "2026-12", CFG, ["11440"])
    (c,) = agg["complexes"]
    (s,) = c["sizes"]
    assert s["area"] == 84 and s["med"] == 200000 and s["n6"] == 1 and s["n24"] == 2  # 해제 거래 제외
    assert s["jeonse"] == 100000 and s["jn"] == 1                                     # 월세 제외
    assert agg["benchmarks"] == {"마포래미안푸르지오": c["id"]}
    r = agg["regions"][0]
    assert r["newhigh_ratio"] == 1.0 and r["cancel_ratio"] == 0.5
    assert len(s["m"]) == 24 and s["m"][-3] == 200000


def test_api_error_raises():
    bad = "<response><header><resultCode>30</resultCode><resultMsg>SERVICE KEY IS NOT REGISTERED</resultMsg></header></response>"
    with pytest.raises(RuntimeError):
        ac.parse_items(bad)


def test_months():
    assert ac.months_back("2026-02", 3) == ["2025-12", "2026-01", "2026-02"]

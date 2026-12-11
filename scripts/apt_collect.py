"""아파트 실거래 수집기 → apt/data/market.json

국토교통부 아파트 매매·전월세 실거래 API(공공데이터포털)만 쓴다. 매물·호가는 수집하지 않는다.

    MOLIT_SERVICE_KEY=... python3 scripts/apt_collect.py      # 실제 수집
    python3 scripts/apt_collect.py --sample                    # 예시 데이터(가짜 숫자) 생성

규칙: 지역 하나가 끝까지 실패하면 그 지역은 지난 데이터를 그대로 두고 경고만 남긴다.
키가 없으면 아무것도 바꾸지 않고 끝낸다(종료 코드 0)."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import re
import statistics
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "apt" / "data"
OUT = DATA / "market.json"
KST = dt.timezone(dt.timedelta(hours=9))

TRADE_URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev"
RENT_URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent"
OK_CODES = {"00", "000"}

# 새 영문 태그 → 예전 한글 태그 (둘 다 읽는다)
ALIASES = {
    "aptNm": ["aptNm", "아파트"], "umdNm": ["umdNm", "법정동"], "excluUseAr": ["excluUseAr", "전용면적"],
    "dealAmount": ["dealAmount", "거래금액"], "dealYear": ["dealYear", "년"], "dealMonth": ["dealMonth", "월"],
    "dealDay": ["dealDay", "일"], "buildYear": ["buildYear", "건축년도"], "cdealType": ["cdealType", "해제여부"],
    "dealingGbn": ["dealingGbn", "거래유형"],
    "deposit": ["deposit", "보증금액"], "monthlyRent": ["monthlyRent", "월세금액"], "floor": ["floor", "층"],
}


# ── helpers ──────────────────────────────────────────────
def norm(s: str) -> str:
    return re.sub(r"\s+", "", s or "")


def to_int(s) -> int | None:
    try:
        return int(str(s).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def ym_add(ym: str, k: int) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    t = y * 12 + (m - 1) + k
    return f"{t // 12:04d}-{t % 12 + 1:02d}"


def months_back(end_ym: str, n: int) -> list[str]:
    return [ym_add(end_ym, -i) for i in range(n - 1, -1, -1)]


def get(item: ET.Element, key: str) -> str:
    for tag in ALIASES.get(key, [key]):
        el = item.find(tag)
        if el is not None and el.text is not None:
            return el.text.strip()
    return ""


def parse_items(xml_text: str) -> tuple[list[ET.Element], int]:
    root = ET.fromstring(xml_text)
    code = (root.findtext(".//resultCode") or "").strip()
    if code and code not in OK_CODES:
        raise RuntimeError(f"API 오류 {code}: {(root.findtext('.//resultMsg') or '').strip()}")
    if root.tag == "OpenAPI_ServiceResponse":  # 키 오류 등 게이트웨이 응답
        raise RuntimeError("API 게이트웨이 오류: " + (root.findtext(".//returnAuthMsg") or "알 수 없음"))
    total = to_int(root.findtext(".//totalCount")) or 0
    return root.findall(".//items/item"), total


def parse_trade(item: ET.Element, sgg: str) -> dict | None:
    price, area = to_int(get(item, "dealAmount")), get(item, "excluUseAr")
    y, m, d = to_int(get(item, "dealYear")), to_int(get(item, "dealMonth")), to_int(get(item, "dealDay")) or 1
    if not price or not area or not y or not m:
        return None
    return {"sgg": sgg, "umd": get(item, "umdNm"), "name": get(item, "aptNm"), "area": float(area),
            "price": price, "date": f"{y:04d}-{m:02d}-{d:02d}", "built": to_int(get(item, "buildYear")),
            "floor": to_int(get(item, "floor")),
            "cancel": get(item, "cdealType").upper() in {"O", "Y"},
            # 직거래(중개 없이 당사자끼리)는 가족 간 거래 등 시세와 먼 값이 섞여 시세 계산에서 뺀다.
            "direct": get(item, "dealingGbn").strip() == "직거래"}


def parse_rent(item: ET.Element, sgg: str) -> dict | None:
    dep, rent, area = to_int(get(item, "deposit")), to_int(get(item, "monthlyRent")) or 0, get(item, "excluUseAr")
    y, m = to_int(get(item, "dealYear")), to_int(get(item, "dealMonth"))
    if not dep or not area or not y or not m:
        return None
    return {"sgg": sgg, "umd": get(item, "umdNm"), "name": get(item, "aptNm"), "area": float(area),
            "deposit": dep, "monthly": rent, "date": f"{y:04d}-{m:02d}-01"}


# ── fetch ────────────────────────────────────────────────
def service_key() -> str | None:
    k = (os.environ.get("MOLIT_SERVICE_KEY") or "").strip()
    if not k:
        return None
    return urllib.parse.unquote(k) if "%" in k else k  # 인코딩 키를 넣어도 동작하게


def fetch_month(sess: requests.Session, url: str, key: str, sgg: str, ym: str) -> list[ET.Element]:
    out, page = [], 1
    while True:
        params = {"serviceKey": key, "LAWD_CD": sgg, "DEAL_YMD": ym.replace("-", ""), "pageNo": page, "numOfRows": 1000}
        last_err = None
        for attempt in range(3):
            try:
                r = sess.get(url, params=params, timeout=30)
                r.raise_for_status()
                items, total = parse_items(r.text)
                break
            except Exception as e:  # noqa: BLE001 — 재시도 후 상위에서 지역 단위로 처리
                last_err = e
                time.sleep(2 * (attempt + 1))
        else:
            raise RuntimeError(f"{sgg} {ym}: {last_err}")
        out.extend(items)
        if len(out) >= total or not items:
            return out
        page += 1


def fetch_region(key: str, sgg: str, trade_months: list[str], rent_months: list[str]) -> tuple[list[dict], list[dict]]:
    sess = requests.Session()
    trades, rents = [], []
    for ym in trade_months:
        trades += [t for t in (parse_trade(i, sgg) for i in fetch_month(sess, TRADE_URL, key, sgg, ym)) if t]
    for ym in rent_months:
        rents += [t for t in (parse_rent(i, sgg) for i in fetch_month(sess, RENT_URL, key, sgg, ym)) if t]
    return trades, rents


# ── aggregate ────────────────────────────────────────────
def cid(sgg: str, umd: str, name: str) -> str:
    return f"{sgg}|{umd}|{norm(name)}"


def median(xs: list[int]) -> int | None:
    return int(statistics.median(xs)) if xs else None


PYEONG = 3.3058


def ppp(t: dict) -> float:
    """3.3㎡(평)당 가격, 만원."""
    return t["price"] / t["area"] * PYEONG


def aggregate(trades: list[dict], rents: list[dict], end_ym: str, cfg: dict, region_codes: list[str],
              detail_codes: list[str] | None = None) -> dict:
    """region_codes: 지역 지표(거래량·평당가)를 낼 시군구. detail_codes: 단지까지 집계할 시군구(기본: 전부)."""
    detail = set(region_codes if detail_codes is None else detail_codes)
    med_n = cfg.get("median_months", 6)
    recent = set(months_back(end_ym, med_n))
    last12 = set(months_back(end_ym, 12))
    prev12 = set(months_back(ym_add(end_ym, -12), 12))
    all_months = months_back(end_ym, cfg.get("trade_months", 24))

    # 실거래에서 1·2·3단지로 나뉘어 신고되는 한 단지를 하나로 합친다(config.json "merge").
    merges = [(m["sgg"], m.get("umd"), re.compile(m["pattern"]), m["name"]) for m in cfg.get("merge", [])]

    def merged(t: dict) -> dict:
        for sgg, umd, pat, name in merges:
            if t["sgg"] == sgg and (not umd or t["umd"] == umd) and pat.search(t["name"]):
                return dict(t, name=name)
        return t

    if merges:
        trades = [merged(t) for t in trades]
        rents = [merged(r) for r in rents]

    # complexes
    cx: dict[str, dict] = {}
    by_size: dict[tuple[str, int], list[dict]] = {}
    for t in trades:
        if t["sgg"] not in detail or t.get("filler"):
            continue
        k = cid(t["sgg"], t["umd"], t["name"])
        c = cx.setdefault(k, {"id": k, "sgg": t["sgg"], "umd": t["umd"], "name": t["name"], "built": t["built"]})
        if t["built"] and not c["built"]:
            c["built"] = t["built"]
        by_size.setdefault((k, int(t["area"])), []).append(t)

    rent_by: dict[tuple[str, int], list[int]] = {}
    for r in rents:
        if r["monthly"] == 0 and r["date"][:7] in recent:  # 전세만
            rent_by.setdefault((cid(r["sgg"], r["umd"], r["name"]), int(r["area"])), []).append(r["deposit"])

    newhigh = {code: [0, 0] for code in region_codes}  # [신고가 건수, 최근 거래 건수]
    for (k, area), ts in by_size.items():
        shown = sorted((t for t in ts if not t["cancel"]), key=lambda t: t["date"])
        live = [t for t in shown if not t.get("direct")]  # 시세·추이는 중개거래만
        rec = [t["price"] for t in live if t["date"][:7] in recent]
        high = 0
        for t in live:
            if t["date"][:7] in recent and high:
                newhigh[cx[k]["sgg"]][1] += 1
                if t["price"] > high:
                    newhigh[cx[k]["sgg"]][0] += 1
            high = max(high, t["price"])
        last = live[-1] if live else None
        jeonse = rent_by.get((k, area), [])
        monthly = [median([t["price"] for t in live if t["date"][:7] == ym]) for ym in all_months]
        counts = [sum(t["date"][:7] == ym for t in live) for ym in all_months]
        cx[k].setdefault("recent", []).extend(shown[-5:])
        cx[k].setdefault("sizes", []).append({
            "area": area, "med": median(rec), "n6": len(rec), "n24": len(live),
            "max24": max((t["price"] for t in live), default=None),
            "last": {"date": last["date"], "price": last["price"]} if last else None,
            "jeonse": median(jeonse), "jn": len(jeonse), "m": monthly, "t": counts,
        })
    complexes = []
    for c in cx.values():
        c["sizes"].sort(key=lambda s: s["area"])
        rec = sorted(c.pop("recent", []), key=lambda t: t["date"])[-5:]
        c["recent"] = [[t["date"], int(t["area"]), t.get("floor"), t["price"]] + ([1] if t.get("direct") else []) for t in reversed(rec)]
        if any(s["n24"] for s in c["sizes"]):
            complexes.append(c)
    complexes.sort(key=lambda c: (c["sgg"], c["umd"], c["name"]))

    # regions
    regions = []
    for code in region_codes:
        rt = [t for t in trades if t["sgg"] == code]
        monthly = []
        for ym in months_back(end_ym, cfg.get("trade_months", 24)):
            ms = [t for t in rt if t["date"][:7] == ym]
            live = [ppp(t) for t in ms if not t["cancel"] and not t.get("direct")]
            monthly.append({"ym": ym, "n": sum(not t["cancel"] for t in ms), "cancel": sum(t["cancel"] for t in ms),
                            "ppp": median([round(v) for v in live])})
        n12 = sum(m["n"] for m in monthly if m["ym"] in last12)
        p12 = sum(m["n"] for m in monthly if m["ym"] in prev12)
        c12 = sum(m["cancel"] for m in monthly if m["ym"] in last12)
        nh, nr = newhigh.get(code, [0, 0])
        rec_ppp = [round(ppp(t)) for t in rt if not t["cancel"] and not t.get("direct") and t["date"][:7] in recent]
        old_ppp = [round(ppp(t)) for t in rt if not t["cancel"] and not t.get("direct") and t["date"][:7] in set(months_back(ym_add(end_ym, -12), med_n))]
        p6, p6_old = median(rec_ppp), median(old_ppp)
        regions.append({"code": code, "monthly": monthly, "n12": n12, "prev12": p12,
                        "ppp6": p6, "ppp_yoy": round(p6 / p6_old - 1, 3) if p6 and p6_old else None,
                        "yoy": round(n12 / p12 - 1, 3) if p12 else None,
                        "cancel_ratio": round(c12 / (n12 + c12), 3) if (n12 + c12) else None,
                        "newhigh_ratio": round(nh / nr, 3) if nr else None,
                        "detail": code in detail})

    # dongs: 법정동별 84㎡ 환산 실거래 중위가. 급지 계산(apt/calc.js priceGrade)의 입력이다.
    # 표본: 해제·직거래 제외, 전용 40~135㎡, 최근 6개월(5건 미만이면 12개월).
    last12_set = set(months_back(end_ym, 12))
    by_dong: dict[tuple[str, str], list[dict]] = {}
    for t in trades:
        if t["sgg"] not in region_codes or t.get("filler") or t["cancel"] or t.get("direct") or not t["umd"]:
            continue
        if 40 <= t["area"] <= 135 and t["date"][:7] in last12_set:
            by_dong.setdefault((t["sgg"], t["umd"]), []).append(t)
    dongs = []
    for (sgg, umd), ts in sorted(by_dong.items()):
        r6 = [t for t in ts if t["date"][:7] in recent]
        use, win = (r6, med_n) if len(r6) >= 5 else (ts, 12)
        dongs.append({"sgg": sgg, "umd": umd, "p84": median([round(t["price"] / t["area"] * 84) for t in use]),
                      "n": len(use), "win": win, "n6": len(r6)})

    # benchmark → complex id
    bench = {}
    for b in cfg.get("benchmarks", []):
        keys = [c["id"] for c in complexes if c["sgg"] == b["sgg"] and any(norm(m) in norm(c["name"]) for m in b["match"])
                and (not b.get("umd") or c["umd"] == b["umd"])]
        if keys:
            bench[b["label"]] = keys[0]
    return {"complexes": complexes, "regions": regions, "dongs": dongs, "benchmarks": bench, "months": all_months}


# ── sample (가짜 숫자) ───────────────────────────────────
SAMPLE_COMPLEXES = [
    # sgg, umd, name, built, {area: base price 만원}
    ("11440", "아현동", "마포래미안푸르지오", 2014, {59: 170000, 84: 215000, 114: 255000}),
    ("11440", "공덕동", "공덕자이", 2015, {59: 160000, 84: 200000}),
    ("11440", "상암동", "상암월드컵파크7단지", 2005, {59: 95000, 84: 125000}),
    ("11440", "성산동", "성산시영", 1986, {50: 90000, 59: 105000}),
    ("11200", "옥수동", "래미안옥수리버젠", 2012, {59: 175000, 84: 225000}),
    ("11200", "금호동4가", "서울숲푸르지오", 2007, {59: 150000, 84: 185000}),
    ("11200", "행당동", "서울숲리버뷰자이", 2018, {59: 150000, 84: 190000}),
    ("11200", "하왕십리동", "왕십리센트라스", 2016, {59: 135000, 84: 170000}),
    ("11170", "이촌동", "한가람", 1998, {59: 190000, 84: 240000, 114: 290000}),
    ("11170", "이촌동", "래미안첼리투스", 2015, {124: 450000}),
    ("11170", "효창동", "용산롯데캐슬센터포레", 2019, {59: 145000, 84: 180000}),
    ("11590", "흑석동", "흑석자이", 2023, {59: 160000, 84: 205000}),
    ("11590", "흑석동", "아크로리버하임", 2019, {59: 175000, 84: 225000}),
    ("11590", "상도동", "래미안상도3차", 2007, {59: 105000, 84: 135000}),
    ("11590", "사당동", "롯데캐슬골든포레", 2017, {59: 110000, 84: 140000}),
    ("11740", "고덕동", "고덕그라시움", 2019, {59: 145000, 84: 185000}),
    ("11740", "상일동", "고덕아르테온", 2019, {59: 140000, 84: 175000}),
    ("11740", "둔촌동", "올림픽파크포레온", 2024, {59: 170000, 84: 220000}),
    ("11740", "천호동", "래미안강동팰리스", 2017, {59: 120000, 84: 150000}),
    ("41465", "성복동", "성복역롯데캐슬골드타운", 2019, {84: 120000, 101: 135000}),
    ("41465", "풍덕천동", "수지삼성1차", 1994, {59: 65000, 84: 85000}),
    ("41465", "상현동", "광교상현마을현대", 2009, {84: 85000, 115: 100000}),
    ("41465", "동천동", "동천자이", 2019, {59: 85000, 84: 110000}),
]


# 지역 지표 예시용 3.3㎡당 기본가(만원)와 월 거래 건수. 등급은 region_grades()의 대략값을 쓴다.
SAMPLE_PPP = {1: 9500, 2: 7500, 3: 6000, 4: 4600, 5: 3400, 6: 2600, 7: 1900}  # 급지(소수점)의 정수 부분 기준


def region_grades() -> dict[str, float]:
    """예시 데이터용 시군구 급지(대략). 실제 급지는 화면에서 실거래로 계산한다(calc.js priceGrade)."""
    return {"11680": 1.9, "11650": 2.9, "11710": 2.9, "11170": 2.9, "11200": 3.0, "41290": 2.5, "41135": 3.1,
            "11440": 3.3, "11590": 3.3, "11740": 3.4, "11560": 3.4, "11140": 3.4, "11215": 3.2}


def sample_region_fill(end_ym: str, cfg: dict, codes: list[str]) -> list[dict]:
    """지역 지표용 예시 거래. filler=True라 단지 집계에는 안 들어간다."""
    rnd = random.Random(1211)
    g = region_grades()
    months = months_back(end_ym, cfg.get("trade_months", 24))
    out = []
    for code in codes:
        base = SAMPLE_PPP.get(int(g.get(code, 5)), 3200) * rnd.uniform(0.9, 1.1)
        vol, trend = rnd.randint(25, 70), rnd.uniform(0.0, 0.25)
        for i, ym in enumerate(months):
            drift = 1 - trend + trend * i / (len(months) - 1)
            season = 1 + 0.35 * (i / (len(months) - 1)) * rnd.uniform(-0.6, 1.0)
            for _ in range(max(3, int(vol * season * rnd.uniform(0.7, 1.3)))):
                area = rnd.choice([59.9, 84.9, 84.9, 114.9])
                price = int(base * drift * rnd.uniform(0.75, 1.3) * area / PYEONG / 100) * 100
                out.append({"sgg": code, "umd": "", "name": "", "area": area, "price": price, "floor": None,
                            "date": f"{ym}-{rnd.randint(1, 28):02d}", "built": None,
                            "cancel": rnd.random() < 0.03, "filler": True})
    return out


def sample_deals(end_ym: str, cfg: dict) -> tuple[list[dict], list[dict]]:
    rnd = random.Random(20261211)
    trades, rents = [], []
    months = months_back(end_ym, cfg.get("trade_months", 24))
    for sgg, umd, name, built, sizes in SAMPLE_COMPLEXES:
        for area, base in sizes.items():
            for i, ym in enumerate(months):
                drift = 0.85 + 0.15 * i / (len(months) - 1)  # 24개월 동안 약 15% 오른 것으로 가정
                for _ in range(rnd.choice([0, 0, 1, 1, 2])):
                    p = int(base * drift * rnd.uniform(0.95, 1.04) / 100) * 100
                    trades.append({"sgg": sgg, "umd": umd, "name": name, "area": area + 0.9, "price": p,
                                   "date": f"{ym}-{rnd.randint(1, 28):02d}", "built": built, "cancel": rnd.random() < 0.04,
                                   "floor": rnd.randint(2, 25)})
                if months.index(ym) >= len(months) - cfg.get("rent_months", 12) and rnd.random() < 0.7:
                    j = int(base * rnd.uniform(0.42, 0.55) / 100) * 100
                    rents.append({"sgg": sgg, "umd": umd, "name": name, "area": area + 0.9, "deposit": j,
                                  "monthly": 0, "date": f"{ym}-01"})
    return trades, rents


# ── main ─────────────────────────────────────────────────
def load_existing() -> dict | None:
    try:
        return json.loads(OUT.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", action="store_true", help="예시(가짜) 데이터로 market.json 생성")
    ap.add_argument("--end", help="마지막 계약월 YYYY-MM (기본: 이번 달)")
    a = ap.parse_args(argv)

    cfg = json.loads((DATA / "config.json").read_text(encoding="utf-8"))
    now = dt.datetime.now(KST)
    end_ym = a.end or now.strftime("%Y-%m")
    detail_codes = [r["code"] for r in cfg["regions"]]
    codes = detail_codes + [r["code"] for r in cfg.get("map_regions", []) if r["code"] not in detail_codes]
    trade_months = months_back(end_ym, cfg.get("trade_months", 24))
    rent_months = months_back(end_ym, cfg.get("rent_months", 12))
    warnings: list[str] = []

    if a.sample:
        trades, rents = sample_deals(end_ym, cfg)
        trades += sample_region_fill(end_ym, cfg, codes)
        ok_codes, stale = codes, []
    else:
        key = service_key()
        if not key:
            print("MOLIT_SERVICE_KEY가 없어 수집하지 않고 기존 데이터를 그대로 둔다.")
            return 0
        trades, rents, ok_codes, stale = [], [], [], []
        for code in codes:
            try:
                t, r = fetch_region(key, code, trade_months, rent_months if code in detail_codes else [])
                trades += t
                rents += r
                ok_codes.append(code)
                print(f"{code}: 매매 {len(t)}건, 전월세 {len(r)}건")
            except Exception as e:  # noqa: BLE001
                stale.append(code)
                warnings.append(f"{code} 수집 실패, 지난 데이터 유지: {e}")
                print(f"{code}: 실패 {e}", file=sys.stderr)
        if not ok_codes:
            print("모든 지역 수집 실패. 기존 파일을 바꾸지 않는다.", file=sys.stderr)
            return 1

    agg = aggregate(trades, rents, end_ym, cfg, ok_codes, [c for c in ok_codes if c in detail_codes])
    prev = load_existing()
    if stale and prev and not prev.get("meta", {}).get("sample"):
        agg["complexes"] += [c for c in prev.get("complexes", []) if c["sgg"] in stale]
        agg["regions"] += [r for r in prev.get("regions", []) if r["code"] in stale]
        agg["dongs"] += [d for d in prev.get("dongs", []) if d["sgg"] in stale]
        for label, k in prev.get("benchmarks", {}).items():
            if label not in agg["benchmarks"] and k.split("|")[0] in stale:
                agg["benchmarks"][label] = k
    names = {r["code"]: r["name"] for r in cfg.get("map_regions", []) + cfg["regions"]}
    for r in agg["regions"]:
        r["name"] = names.get(r["code"], r["code"])
    agg["regions"].sort(key=lambda r: codes.index(r["code"]) if r["code"] in codes else 99)
    for b in cfg.get("benchmarks", []):
        if b["label"] not in agg["benchmarks"] and b["sgg"] not in stale:
            warnings.append(f"기준 단지 '{b['label']}'를 실거래 자료에서 찾지 못함 (config.json의 match 확인)")

    market = {
        "meta": {"generated_at": now.isoformat(timespec="minutes"), "sample": a.sample, "end_ym": end_ym,
                 "trade_from": trade_months[0], "rent_from": rent_months[0], "median_months": cfg.get("median_months", 6),
                 "stale_regions": stale, "warnings": warnings,
                 "source": "예시 데이터(실제 시세 아님)" if a.sample else "국토교통부 아파트 매매·전월세 실거래 API"},
        **agg,
    }
    OUT.write_text(json.dumps(market, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"market.json: 단지 {len(market['complexes'])}개, 경고 {len(warnings)}건")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

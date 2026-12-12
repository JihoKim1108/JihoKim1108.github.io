#!/usr/bin/env python3
"""수도권 전철역 좌표로 행정동마다 가장 가까운 역까지의 거리를 계산해 apt/data/transit.json을 만든다.

원본: 국가철도공단 철도산업정보센터(레일포털) '전체_도시철도역사정보' (공공데이터포털 전국도시철도역사정보표준데이터,
이용허락범위 제한 없음). 수도권에 필요한 열만 apt/data/src/rail_stations.csv로 옮겨 커밋해 두고, 원본에 아직 없는
역(GTX-A 등)은 SUPPLEMENT에 출처와 함께 적는다.

  python3 scripts/build_transit.py                       # CSV로 transit.json 다시 만들기
  python3 scripts/build_transit.py --xlsx-rows rows.json # 새 원본(엑셀을 행 목록 JSON으로 푼 것)으로 CSV부터 새로
거리는 동의 대표점(가장 큰 조각의 무게중심)에서 역까지의 직선거리다. 걸어서 가는 길이와는 다르다.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "apt" / "data"
SRC_CSV = DATA / "src" / "rail_stations.csv"
OUT = DATA / "transit.json"
CAPITAL = ("11", "28", "41")  # 서울·인천·경기 시도 코드
EXCLUDE_LINES = {"자기부상철도"}  # 인천공항 안 관광용 노선이라 집값과 상관이 없다
MERGE_M = 650                      # 이름이 같고 이 거리 안이면 한 역(환승역)으로 친다 (2호선·경의중앙선 신촌은 약 700m 떨어진 다른 역)
# 원본 좌표가 실제 역과 크게 다른 행: 역번호 → 같은 역 다른 운영사 행의 좌표
COORD_FIX = {("0430", "4호선"): (37.522476, 126.973816)}  # 4호선 이촌: 원본이 이촌동 아파트 쪽으로 900m 어긋남. 한국철도공사 이촌역 좌표로

# 원본(2026-06-30 기준)에 없는 개통 역. 좌표는 위키백과 각 역 문서.
SUPPLEMENT = [
    # 이름, 노선, 위도, 경도, 출처
    ("운정중앙", "GTX-A", 37.716667, 126.728333, "ko.wikipedia 운정중앙역 (2024-12-28 개통)"),
    ("킨텍스", "GTX-A", 37.665000, 126.748056, "ko.wikipedia 킨텍스역 (2024-12-28 개통)"),
    ("동탄", "GTX-A", 37.201167, 127.095111, "en.wikipedia Dongtan station (GTX-A 2024-03-30 개통)"),
]
# 다른 노선으로 이미 있는 GTX-A 역: 노선 이름만 덧붙인다.
GTX_A_SHARED = ["대곡", "연신내", "서울", "수서", "성남", "구성"]

LINE_NAMES = {  # 원본 노선명 → 지도에 보일 짧은 이름
    "서울 도시철도 9호선": "9호선", "수도권  도시철도 9호선": "9호선", "도시철도 7호선": "7호선",
    "수도권 광역철도 8호선": "8호선", "인천지하철 1호선": "인천1호선", "인천지하철 2호선": "인천2호선",
    "수도권 경량도시철도 신림선": "신림선", "인천국제공항선": "공항철도", "김포도시철도": "김포골드라인",
    "의정부": "의정부경전철", "에버라인": "용인에버라인", "분당선": "수인분당선", "수인선": "수인분당선",
    "경부선": "1호선", "경인선": "1호선", "경원선": "1호선", "일산선": "3호선", "안산과천선": "4호선", "진접선": "4호선",
}


# 원본 '경원선' 중 용산~왕십리 구간은 경의중앙선이 다닌다(1호선은 청량리 북쪽). 역번호로 바로잡는다.
# 역번호는 노선끼리 겹칠 수 있어(용산 1003은 경부선·경원선 둘 다) (역번호, 노선명)으로 찾는다.
LINE_BY_ID = {(i, "경원선"): "경의중앙선" for i in ("1003", "1008", "1009", "1010", "1011", "1012", "1013")}


def norm_name(n: str) -> str:
    n = re.sub(r"\(.*?\)", "", n).strip()
    if len(n) > 2 and n.endswith("역"):
        n = n[:-1]
    return n


def hav(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def ring_area_centroid(ring: list) -> tuple[float, float, float]:
    a = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        f = x1 * y2 - x2 * y1
        a += f
        cx += (x1 + x2) * f
        cy += (y1 + y2) * f
    if abs(a) < 1e-15:
        xs, ys = zip(*ring)
        return 0.0, sum(xs) / len(xs), sum(ys) / len(ys)
    return a / 2, cx / (3 * a), cy / (3 * a)


def polys(geom: dict) -> list:
    return [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]


def in_ring(x: float, y: float, ring: list) -> bool:
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def in_geom(x: float, y: float, geom: dict) -> bool:
    return any(in_ring(x, y, p[0]) and not any(in_ring(x, y, h) for h in p[1:]) for p in polys(geom))


def rep_point(geom: dict) -> tuple[float, float]:
    """가장 큰 조각(바깥 고리 면적 기준)의 무게중심. 오목해서 중심이 밖이면 그 조각 안의 점으로 옮긴다."""
    best = max(polys(geom), key=lambda p: abs(ring_area_centroid(p[0])[0]))
    _, x, y = ring_area_centroid(best[0])
    if not in_ring(x, y, best[0]):
        x, y = min(best[0], key=lambda q: (q[0] - x) ** 2 + (q[1] - y) ** 2)
    return x, y


def csv_from_rows(rows_json: Path) -> int:
    rows = json.loads(rows_json.read_text(encoding="utf-8"))
    head, body = rows[0], rows[1:]
    ix = {h: k for k, h in enumerate(head)}
    sido = json.loads((DATA / "geo" / "sido.json").read_text(encoding="utf-8"))["features"]
    keep = []
    for r in body:
        try:
            lat, lng = float(r[ix["역위도"]]), float(r[ix["역경도"]])
        except ValueError:
            continue
        if not (36.8 < lat < 38.4 and 125.9 < lng < 127.95):
            continue
        if not any(in_geom(lng, lat, f["geometry"]) for f in sido):
            continue
        keep.append([r[ix["역번호"]], r[ix["역사명"]], r[ix["노선명"]], f"{lat:.6f}", f"{lng:.6f}",
                     r[ix["운영기관명"]], r[ix["데이터기준일자"]]])
    SRC_CSV.parent.mkdir(parents=True, exist_ok=True)
    with SRC_CSV.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["역번호", "역사명", "노선명", "역위도", "역경도", "운영기관명", "데이터기준일자"])
        w.writerows(keep)
    return len(keep)


def build() -> dict:
    with SRC_CSV.open(encoding="utf-8") as fh:
        raw = [r for r in csv.DictReader(fh) if r["노선명"] not in EXCLUDE_LINES]
    pts = [(norm_name(r["역사명"]), LINE_BY_ID.get((r["역번호"], r["노선명"])) or LINE_NAMES.get(r["노선명"], r["노선명"]),
            *COORD_FIX.get((r["역번호"], r["노선명"]), (float(r["역위도"]), float(r["역경도"])))) for r in raw]
    pts += [(n, line, lat, lng) for n, line, lat, lng, _ in SUPPLEMENT]

    stations: list[dict] = []
    for name, line, lat, lng in pts:
        hit = next((s for s in stations if s["name"] == name and hav(lat, lng, s["lat"], s["lng"]) < MERGE_M), None)
        if hit:
            hit["pts"].append((lat, lng))
            if line not in hit["lines"]:
                hit["lines"].append(line)
        else:
            stations.append({"name": name, "lines": [line], "lat": lat, "lng": lng, "pts": [(lat, lng)]})
    for s in stations:
        s["lat"] = sum(p[0] for p in s["pts"]) / len(s["pts"])
        s["lng"] = sum(p[1] for p in s["pts"]) / len(s["pts"])
    missing = []
    for n in GTX_A_SHARED:
        hit = [s for s in stations if s["name"] == n]
        if not hit:
            missing.append(n)
        for s in hit[:1]:
            if "GTX-A" not in s["lines"]:
                s["lines"].append("GTX-A")
    if missing:
        raise SystemExit(f"GTX-A 공용역을 원본에서 찾지 못함: {missing}")
    stations.sort(key=lambda s: (-s["lat"], s["lng"]))

    lines = sorted({ln for s in stations for ln in s["lines"]})
    dong = json.loads((DATA / "geo" / "dong.json").read_text(encoding="utf-8"))["features"]
    near = {}
    for f in dong:
        x, y = rep_point(f["geometry"])
        d, k = min((hav(y, x, s["lat"], s["lng"]), k) for k, s in enumerate(stations))
        near[f["properties"]["adm_cd2"]] = [int(round(d / 10) * 10), k]

    base = sorted({r["데이터기준일자"] for r in raw})
    return {
        "meta": {"source": "국가철도공단 레일포털 전체 도시철도역사정보", "base": base[-1] if base else None,
                 "supplement": [f"{n} ({line}): {src}" for n, line, _, _, src in SUPPLEMENT],
                 "method": "행정동 대표점(가장 큰 조각의 무게중심)에서 가장 가까운 역까지의 직선거리(m)",
                 "excluded": sorted(EXCLUDE_LINES)},
        "lines": lines,
        "stations": [[s["name"], round(s["lat"], 5), round(s["lng"], 5), [lines.index(ln) for ln in s["lines"]]] for s in stations],
        "dong": near,
    }


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx-rows", type=Path, help="원본 엑셀을 [[머리글...], [행...]] JSON으로 푼 파일")
    a = ap.parse_args(argv)
    if a.xlsx_rows:
        print(f"{SRC_CSV.relative_to(ROOT)}: 수도권 역 {csv_from_rows(a.xlsx_rows)}행")
    out = build()
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    ds = sorted(v[0] for v in out["dong"].values())
    print(f"transit.json: 역 {len(out['stations'])}곳, 노선 {len(out['lines'])}개, 동 {len(ds)}곳, "
          f"거리 중위 {ds[len(ds) // 2]}m, 1km 안 {sum(d <= 1000 for d in ds)}곳")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

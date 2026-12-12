#!/usr/bin/env python3
"""수도권 전철역 위치(이름·좌표·노선)와 노선 연결선을 apt/data/transit.json으로 만든다. 지도에 역과 노선을 그리는 데만 쓴다.

노선 연결선: 원본에는 역 순서가 없어서, 노선마다 역들을 가장 짧게 잇는 나무(최소 신장 트리)로 이웃 역을 찾고,
그 방식이 틀리는 곳(순환선 2호선, 6호선 응암 순환, 지선 분기점 등)은 EDGE_FIX에서 이름으로 바로잡는다.
연결선(edges)은 역과 역을 곧게 이은 것이라 실제 선로 모양과는 다르다. 그래서 지도는 OpenStreetMap 노선 자료
(apt/data/src/osm_rail.json, fetch_osm.py로 받음)를 줄인 실제 선로 모양(paths)을 먼저 쓰고, 없으면 edges를 쓴다.

원본: 국가철도공단 철도산업정보센터(레일포털) '전체_도시철도역사정보' (공공데이터포털 전국도시철도역사정보표준데이터,
이용허락범위 제한 없음). 수도권에 필요한 열만 apt/data/src/rail_stations.csv로 옮겨 커밋해 두고, 원본에 아직 없는
역(GTX-A 등)은 SUPPLEMENT에 출처와 함께 적는다.

  python3 scripts/build_transit.py                       # CSV로 transit.json 다시 만들기
  python3 scripts/build_transit.py --xlsx-rows rows.json # 새 원본(엑셀을 행 목록 JSON으로 푼 것)으로 CSV부터 새로
동에서 역까지 거리는 계산하지 않는다. 직선거리는 실제 걷는 거리와 달라 지표로 쓰지 않기로 했다(2026-12-12).
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import re
import sys
from collections import defaultdict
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


# (노선, 역, 역): 최소 신장 트리가 잘못 이은 선은 빼고(DROP), 빠진 선은 넣는다(ADD). 각 노선 역 순서는 위키백과 노선 문서 기준.
EDGE_DROP = [
    ("1호선", "구일", "가산디지털단지"), ("1호선", "관악", "광명"), ("1호선", "서동탄", "세마"),
    ("2호선", "용답", "한양대"),
    ("6호선", "역촌", "구산"),
    ("경의중앙선", "서강대", "신촌"), ("경의중앙선", "효창공원앞", "서울"), ("경의중앙선", "중랑", "광운대"),
    ("의정부경전철", "의정부중앙", "경전철의정부"),
]
EDGE_ADD = [
    ("1호선", "구로", "가산디지털단지"), ("1호선", "금천구청", "광명"), ("1호선", "병점", "세마"),
    ("2호선", "성수", "용답"), ("2호선", "합정", "당산"),  # 성수지선, 순환선 닫기
    ("6호선", "독바위", "연신내"), ("6호선", "구산", "응암"),  # 응암 순환
    ("경의중앙선", "가좌", "신촌"), ("경의중앙선", "신촌", "서울"),
    ("의정부경전철", "흥선", "의정부중앙"),
]


def line_edges(stations: list[list], lines: list[str]) -> list[list[int]]:
    """노선마다 [노선 번호, 역 번호, 역 번호] 목록."""
    out = []
    for li, ln in enumerate(lines):
        nodes = [i for i, s in enumerate(stations) if li in s[3]]
        if len(nodes) < 2:
            continue
        d = lambda a, b: hav(stations[a][1], stations[a][2], stations[b][1], stations[b][2])
        best = {j: (d(nodes[0], j), nodes[0]) for j in nodes[1:]}
        es = set()
        while best:
            j = min(best, key=lambda k: best[k][0])
            _, p = best.pop(j)
            es.add(frozenset((p, j)))
            for k in best:
                dk = d(j, k)
                if dk < best[k][0]:
                    best[k] = (dk, j)
        by_name = {stations[i][0]: i for i in nodes}

        def pair(a: str, b: str) -> frozenset:
            if a not in by_name or b not in by_name:
                raise SystemExit(f"EDGE_FIX: {ln}에 {a} 또는 {b} 역이 없음")
            return frozenset((by_name[a], by_name[b]))
        for l2, a, b in EDGE_DROP:
            if l2 == ln:
                e = pair(a, b)
                if e not in es:
                    raise SystemExit(f"EDGE_DROP: {ln} {a}-{b} 선이 이미 없음")
                es.discard(e)
        for l2, a, b in EDGE_ADD:
            if l2 == ln:
                es.add(pair(a, b))
        out += [[li, *sorted(e)] for e in es]
    out.sort()
    return out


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
    base = sorted({r["데이터기준일자"] for r in raw})
    rows = [[s["name"], round(s["lat"], 5), round(s["lng"], 5), [lines.index(ln) for ln in s["lines"]]] for s in stations]
    return {
        "meta": {"source": "국가철도공단 레일포털 전체 도시철도역사정보", "base": base[-1] if base else None,
                 "supplement": [f"{n} ({line}): {src}" for n, line, _, _, src in SUPPLEMENT],
                 "excluded": sorted(EXCLUDE_LINES)},
        "lines": lines,
        "stations": rows,
        "edges": (edges := line_edges(rows, lines)),
    } | _with_paths(lines, rows, edges)


def _with_paths(lines: list[str], rows: list | None = None, edges: list | None = None) -> dict:
    paths, meta = osm_paths(lines, rows, edges)
    return {"paths": paths, "paths_meta": meta} if paths else {}


# OpenStreetMap 노선(route relation) 이름 → 지도 노선 이름. 위에서부터 먼저 맞는 것.
OSM_LINE_RULES = [
    (r"신분당", "신분당선"), (r"GTX\s*-?\s*A|수도권\s*광역급행철도\s*A", "GTX-A"),
    (r"수인\s*[·ㆍ.]?\s*분당|분당선|수인선", "수인분당선"), (r"경의\s*[·ㆍ.]?\s*중앙|경의선", "경의중앙선"),
    (r"경춘", "경춘선"), (r"경강", "경강선"), (r"서해", "서해선"), (r"공항철도|공항선", "공항철도"),
    (r"김포\s*(골드|도시철도)", "김포골드라인"), (r"신림선", "신림선"), (r"우이\s*신설", "우이신설선"),
    (r"의정부\s*경전철", "의정부경전철"), (r"에버라인|용인\s*경전철", "용인에버라인"),
    (r"인천\s*(도시철도|지하철)?\s*1\s*호선", "인천1호선"), (r"인천\s*(도시철도|지하철)?\s*2\s*호선", "인천2호선"),
    (r"(?<![0-9])([1-9])\s*호선", None),  # 서울·수도권 1~9호선
]
OSM_SKIP = re.compile(r"KTX|SRT|ITX|무궁화|새마을|누리로|관광|자기부상|화물|트램|tram", re.I)
SIMPLIFY_M = 14  # 선로를 줄이는 허용 오차(m). 지도 축척에서 눈에 띄지 않는 정도
CLIP_M = 1500  # 그 노선의 역·역 사이 연결선에서 이보다 먼 선로는 뺀다(춘천·천안 등 지도 밖 구간, 잘못 묶인 조각)


def _xy(p, lat0):
    return (p[1] * 111320 * math.cos(math.radians(lat0)), p[0] * 110540)


def _seg_dist(p, a, b) -> float:
    px, py = _xy(p, p[0]); ax, ay = _xy(a, p[0]); bx, by = _xy(b, p[0])
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy or 1e-9
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)


def _clip(line: list, corridor: list) -> list[list]:
    """역·역 연결선(corridor)에서 CLIP_M보다 먼 점을 빼고, 빠진 자리에서 선을 끊는다."""
    out, cur = [], []
    for p in line:
        near = any(abs(p[0] - a[0]) < 0.2 and _seg_dist(p, a, b) <= CLIP_M for a, b in corridor)
        if near:
            cur.append(p)
        else:
            if len(cur) >= 2:
                out.append(cur)
            cur = []
    if len(cur) >= 2:
        out.append(cur)
    return out


def osm_line(route: dict) -> str | None:
    text = " ".join(route.get(k, "") for k in ("name", "ref", "network"))
    if OSM_SKIP.search(text) or route.get("route") == "tram":
        return None
    for pat, line in OSM_LINE_RULES:
        m = re.search(pat, route.get("name", ""))
        if m:
            return line or f"{m.group(1)}호선"
    return None


def _dp(pts: list, tol_m: float) -> list:
    """더글라스-포이커 줄이기(위경도를 미터 근사로)."""
    if len(pts) < 3:
        return pts
    k = 111320 * math.cos(math.radians(pts[0][0]))
    xy = [((p[1]) * k, p[0] * 111320) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = xy[a]; bx, by = xy[b]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy or 1e-9
        best, bi = 0.0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
            d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > best:
                best, bi = d, i
        if best > tol_m and bi > 0:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, kp in zip(pts, keep) if kp]


def _chain(ways: list[list]) -> list[list]:
    """끝점이 맞닿는 선로 조각을 이어 긴 선으로 만든다(그릴 선 수를 줄인다)."""
    def key(p):
        return (round(p[0], 5), round(p[1], 5))
    ends = defaultdict(list)
    for i, w in enumerate(ways):
        ends[key(w[0])].append(i); ends[key(w[-1])].append(i)
    used = [False] * len(ways)
    out = []
    for i in range(len(ways)):
        if used[i]:
            continue
        used[i] = True
        line = list(ways[i])
        for direction in (0, 1):
            while True:
                tip = key(line[-1])
                nxt = [j for j in ends[tip] if not used[j]] if len(ends[tip]) == 2 else []
                if not nxt:
                    break
                j = nxt[0]; used[j] = True
                w = ways[j] if key(ways[j][0]) == tip else ways[j][::-1]
                line += w[1:]
            line.reverse()
        out.append(line)
    return out


def osm_paths(lines: list[str], rows: list | None = None, edges: list | None = None) -> tuple[dict, dict]:
    src = DATA / "src" / "osm_rail.json"
    if not src.exists():
        return {}, {}
    osm = json.loads(src.read_text(encoding="utf-8"))
    per = defaultdict(set)
    names = defaultdict(set)
    for r in osm["routes"]:
        ln = osm_line(r)
        if ln in lines:
            per[ln].update(r["ways"])
            names[ln].add(r["name"])
    paths = {}
    for ln, wids in per.items():
        segs = [osm["ways"][w] for w in sorted(wids) if w in osm["ways"]]
        chained = _chain(segs)
        if rows and edges:
            li = lines.index(ln)
            corridor = [((rows[a][1], rows[a][2]), (rows[b][1], rows[b][2])) for l2, a, b in edges if l2 == li]
            corridor += [((r[1], r[2]), (r[1], r[2])) for r in rows if li in r[3]]
            chained = [piece for c in chained for piece in _clip(c, corridor)]
        simp = [[[round(p[0], 5), round(p[1], 5)] for p in _dp(c, SIMPLIFY_M)] for c in chained]
        paths[str(lines.index(ln))] = [c for c in simp if len(c) >= 2]
    meta = {"source": "© OpenStreetMap contributors (ODbL)", "fetched": osm.get("fetched"),
            "lines": sorted(per), "missing": sorted(set(lines) - set(per))}
    return paths, meta


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx-rows", type=Path, help="원본 엑셀을 [[머리글...], [행...]] JSON으로 푼 파일")
    a = ap.parse_args(argv)
    if a.xlsx_rows:
        print(f"{SRC_CSV.relative_to(ROOT)}: 수도권 역 {csv_from_rows(a.xlsx_rows)}행")
    out = build()
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"transit.json: 역 {len(out['stations'])}곳, 노선 {len(out['lines'])}개, 연결선 {len(out['edges'])}개")
    if out.get("paths"):
        pm = out["paths_meta"]
        print(f"  실제 선로 모양: {len(pm['lines'])}개 노선, 점 {sum(len(c) for v in out['paths'].values() for c in v)}개, 빠진 노선 {pm['missing']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

#!/usr/bin/env python3
"""이름이 1대1로 맞은 단지의 실제 윤곽(OSM 단지 경계나 아파트 건물들)을 받아 apt/data/shapes.json으로 만든다.

build_places.py가 places.json의 o에 적은 OSM 번호(w=선, r=관계)만 공개 Overpass API로 받는다.
한 번 받은 도형은 apt/data/src/osm_shapes.json에 두고 다시 받지 않는다(새로 맞은 단지만 받는다).
지도는 shapes.json에 있는 단지를 점 대신 윤곽으로 그리고, 없는 단지는 지금처럼 점(못 찾으면 점선 점)으로 그린다.

자료 © OpenStreetMap contributors, ODbL 1.0.

  python3 scripts/build_shapes.py              # 없는 도형 받고 shapes.json 만들기
  python3 scripts/build_shapes.py --offline    # 받지 않고 있는 것만으로 만들기
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "apt" / "data"
CACHE = DATA / "src" / "osm_shapes.json"
OUT = DATA / "shapes.json"
MAX_KM2 = 1.2      # 이보다 넓은 도형은 단지 하나가 아니라 동네 전체일 수 있어 뺀다
MAX_FROM_PT = 900  # 단지 점에서 이보다 먼 도형 조각은 뺀다(m)
TOL = 0.000012     # 단순화 허용 오차(도, 약 1m)


def r5(x: float) -> float:
    return round(x, 5)


def stitch(segs: list[list[list[float]]]) -> list[list[list[float]]]:
    """관계의 바깥 선 조각들을 이어 닫힌 고리들로 만든다. 못 닫는 조각은 버린다."""
    segs = [s[:] for s in segs if len(s) >= 2]
    rings = []
    while segs:
        cur = segs.pop(0)
        while cur[0] != cur[-1]:
            for i, s in enumerate(segs):
                if s[0] == cur[-1]:
                    cur += s[1:]
                elif s[-1] == cur[-1]:
                    cur += s[::-1][1:]
                elif s[-1] == cur[0]:
                    cur = s + cur[1:]
                elif s[0] == cur[0]:
                    cur = s[::-1] + cur[1:]
                else:
                    continue
                segs.pop(i)
                break
            else:
                break
        if cur[0] == cur[-1] and len(cur) >= 4:
            rings.append(cur)
    return rings


def parse(elements: list[dict]) -> dict[str, list]:
    """Overpass 'out geom' 결과를 {osm 번호: [고리([[lat,lng],...]), ...]}로."""
    got = {}
    for el in elements:
        if el.get("type") == "way":
            pts = [[r5(p["lat"]), r5(p["lon"])] for p in (el.get("geometry") or []) if p]
            got["w" + str(el["id"])] = [pts] if len(pts) >= 4 and pts[0] == pts[-1] else []
        elif el.get("type") == "relation":
            segs = [[[r5(p["lat"]), r5(p["lon"])] for p in (m.get("geometry") or []) if p]
                    for m in el.get("members", []) if m.get("type") == "way" and m.get("role") in ("outer", "")]
            got["r" + str(el["id"])] = stitch(segs)
    return got


def area_km2(ring) -> float:
    lat0 = math.radians(sum(p[0] for p in ring) / len(ring))
    xs = [p[1] * 111.32 * math.cos(lat0) for p in ring]
    ys = [p[0] * 110.57 for p in ring]
    return abs(sum(xs[i] * ys[i + 1] - xs[i + 1] * ys[i] for i in range(len(ring) - 1))) / 2


def dist_m(a, b) -> float:
    dy = (a[0] - b[0]) * 110570
    dx = (a[1] - b[1]) * 111320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def simplify(pts, tol=TOL):
    """더글러스-포이커. 닫힌 고리는 끝점을 유지한다."""
    if len(pts) <= 4:
        return pts

    def rdp(a, b):
        (y1, x1), (y2, x2) = pts[a], pts[b]
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            y0, x0 = pts[i]
            if (x1, y1) == (x2, y2):
                d = math.hypot(x0 - x1, y0 - y1)
            else:
                d = abs((y2 - y1) * x0 - (x2 - x1) * y0 + x2 * y1 - y2 * x1) / math.hypot(y2 - y1, x2 - x1)
            if d > best:
                best, idx = d, i
        if best > tol:
            return rdp(a, idx)[:-1] + rdp(idx, b)
        return [pts[a], pts[b]]

    mid = len(pts) // 2
    out = rdp(0, mid)[:-1] + rdp(mid, len(pts) - 1)
    return out if len(out) >= 4 else pts


def fetch(ids: list[str]) -> dict[str, list]:
    sys.path.insert(0, str(ROOT / "scripts"))
    from fetch_osm import overpass  # noqa: E402  (requests는 받을 때만 필요)

    got = {}
    for i in range(0, len(ids), 300):
        part = ids[i:i + 300]
        ways = ",".join(x[1:] for x in part if x[0] == "w")
        rels = ",".join(x[1:] for x in part if x[0] == "r")
        sel = (f"way(id:{ways});" if ways else "") + (f"relation(id:{rels});" if rels else "")
        data = overpass(f"[out:json][timeout:300];({sel});out geom;")
        got.update(parse(data.get("elements", [])))
        for x in part:
            got.setdefault(x, [])  # 지워진 도형: 다시 묻지 않게 빈 값
        time.sleep(10)
    return got


def build(offline: bool = False) -> dict:
    places = json.loads((DATA / "places.json").read_text(encoding="utf-8"))
    oids = places.get("o", {})
    cache = {"g": {}}
    if CACHE.exists():
        cache = json.loads(CACHE.read_text(encoding="utf-8"))
    need = sorted({i for ids in oids.values() for i in ids} - set(cache["g"]))
    if need and not offline:
        print(f"Overpass에서 도형 {len(need)}개 받기", file=sys.stderr)
        cache["g"].update(fetch(need))
        cache.update({"source": "© OpenStreetMap contributors (ODbL)", "fetched": time.strftime("%Y-%m-%d")})
        CACHE.write_text(json.dumps(cache, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    out, skipped = {}, {"no_geom": 0, "too_big": 0, "far": 0}
    for cid, ids in sorted(oids.items()):
        pt = places["p"].get(cid)
        rings = []
        for i in ids:
            rings += cache["g"].get(i) or []
        if not rings:
            skipped["no_geom"] += 1
            continue
        if sum(area_km2(r) for r in rings) > MAX_KM2:
            skipped["too_big"] += 1
            continue
        if pt:
            rings = [r for r in rings if min(dist_m(p, pt) for p in r) <= MAX_FROM_PT]
            if not rings:
                skipped["far"] += 1
                continue
        out[cid] = [simplify(r) for r in rings]
    meta = {"source": "© OpenStreetMap contributors (ODbL), 이름이 1대1로 맞은 단지 윤곽",
            "total": places.get("meta", {}).get("total"), "outlined": len(out), **skipped}
    print(json.dumps(meta, ensure_ascii=False), file=sys.stderr)
    return {"meta": meta, "s": out}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", action="store_true")
    a = ap.parse_args()
    res = build(a.offline)
    OUT.write_text(json.dumps(res, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()

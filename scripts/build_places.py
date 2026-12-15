#!/usr/bin/env python3
"""실거래 단지마다 지도에 찍을 실제 위치를 찾아 apt/data/places.json으로 만든다.

방법: OpenStreetMap에서 받은 이름 붙은 주거지역·아파트 건물(apt/data/src/osm_apts.json, fetch_osm.py)을
단지 이름으로 맞춘다. 같은 시군구 안이고 단지의 법정동(행정동 중심) 가까이 있는 것만 후보로 본다.
  q=3 : 이름이 같다(공백·'아파트'·'차'·'단지' 같은 꾸밈말을 뺀 뒤)
  q=2 : 한쪽 이름이 다른 쪽을 품는다(동 이름을 뺀 3글자 이상) — 가장 가까운 것
동 밖 후보는 흔한 이름이 이웃 동의 다른 단지일 수 있어 가까운 것만 받는다(아래 거리 기준).
못 찾은 단지는 places.json에 넣지 않는다. 지도는 그런 단지를 동 중심 둘레의 점선 점(위치 근사)으로 그린다.
이름이 같은(q=3) 단지는 그 OSM 단지 경계(주거지역) 하나, 또는 같은 이름 아파트 건물들의 OSM 번호를 o에 적는다.
한 OSM 도형이 두 단지에 걸리면 1대1이 아니라서 둘 다 뺀다. build_shapes.py가 이 번호로 윤곽을 받아 shapes.json을 만든다.

  python3 scripts/build_places.py            # places.json 만들기
  python3 scripts/build_places.py --check 11170|서빙고동|신동아
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "apt" / "data"
OUT = DATA / "places.json"
MAX_KM = 2.6       # 법정동 중심에서 이만큼 안의 후보만 본다
CLUSTER_M = 350    # 같은 이름 조각(건물 여러 동)을 한 단지로 모으는 거리

DALIAS = {"11560|여의": "여의도", "11200|왕십리도선": "하왕십리", "11200|왕십리": "하왕십리", "11710|위례": "장지",
          "41131|위례": "창곡", "41450|위례": "학암", "41450|미사": "망월", "41117|광교": "이의", "11500|우장산": "화곡",
          "11500|발산": "내발산", "11680|세곡": "자곡"}
for _n in ["보라매", "청림", "성현", "행운", "낙성대", "청룡", "은천", "중앙", "인헌"]:
    DALIAS["11620|" + _n] = "봉천"
for _n in ["서원", "신원", "서림", "신사", "신림", "난향", "조원", "대학", "삼성", "미성", "난곡"]:
    DALIAS["11620|" + _n] = "신림"


def dkey(n: str) -> str:
    """map.js dkey와 같은 규칙: 법정동·행정동 이름을 맞춰 보는 열쇠."""
    n = str(n or "").strip()
    m = re.match(r"^(\S+[읍면])\s", n)
    if m:
        return m.group(1)
    n = re.sub(r"\d+", "", n).replace("제", "")
    n = re.sub(r"(가동|동가|동|가)$", "", n)
    n = re.sub(r"동$", "", n)
    n = re.sub(r"(.)본$", r"\1", n)
    return n


def hkey(sgg: str, adm: str) -> str:
    k = dkey(adm)
    return sgg + "|" + DALIAS.get(sgg + "|" + k, k)


UNIT = re.compile(r"[a-z]?\d*[a-z]?동?\d*(\d+-\d+)?|[a-z]?\d+[a-z]?|단지|동")  # 동 번호뿐인 이름
ROMAN = str.maketrans({"Ⅰ": "1", "Ⅱ": "2", "Ⅲ": "3", "Ⅳ": "4", "Ⅴ": "5", "Ⅵ": "6", "Ⅶ": "7", "Ⅷ": "8", "Ⅸ": "9", "Ⅹ": "10"})


def norm(s: str) -> str:
    s = str(s or "").translate(ROMAN).lower()
    s = s.replace("e편한세상", "이편한세상").replace("e-편한세상", "이편한세상").replace("e-편한", "이편한")
    s = re.sub(r"[\s·\-_.,'\"()\[\]]", "", s)
    s = re.sub(r"(아파트|apt|apartment)", "", s)
    s = re.sub(r"제(\d)", r"\1", s)
    s = re.sub(r"(\d+)(차|단지|블럭|블록|bl)", r"\1", s)
    s = re.sub(r"(단지)$", "", s)
    return s


def name_keys(name: str) -> set[str]:
    """실거래 단지 이름에서 비교할 열쇠들. 괄호 안(다른 이름, 지번)은 따로 본다."""
    keys = set()
    base = re.sub(r"\(.*?\)", "", name)
    keys.add(norm(base))
    keys.add(norm(re.sub(r"\s*[A-Za-z]?\d*[A-Za-z]?동$", "", base)))  # '우성101동' → '우성'
    for inner in re.findall(r"\((.*?)\)", name):
        if re.fullmatch(r"[\d\-\s,]+", inner) or UNIT.fullmatch(norm(inner)):  # (24-0) 지번, (101동) 동 번호는 뺀다
            continue
        keys.add(norm(inner))
        keys.add(norm(base + inner))
    return {k for k in keys if k and not UNIT.fullmatch(k)}


def osm_keys(name: str, alt: str, kind: str) -> set[str]:
    keys = set()
    for n in [name] + [a for a in (alt or "").split(";") if a]:
        if kind == "b":  # 건물 이름 끝의 '101동', '제3동' 같은 동 번호는 뗀다
            n = re.sub(r"\s*제?\d+[A-Za-z]?동$", "", n)
        n2 = re.sub(r"\(.*?\)", "", n)
        for x in (n, n2):
            k = norm(x)
            if k and not UNIT.fullmatch(k):
                keys.add(k)
    return keys


def hav(a, b) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(h))


def rings(geom) -> list:
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    return geom["coordinates"]


def pip(lat: float, lng: float, polys) -> bool:
    for poly in polys:
        inside = False
        for ri, ring in enumerate(poly):
            hit = False
            j = len(ring) - 1
            for i in range(len(ring)):
                xi, yi = ring[i][0], ring[i][1]
                xj, yj = ring[j][0], ring[j][1]
                if (yi > lat) != (yj > lat) and lng < (xj - xi) * (lat - yi) / (yj - yi + 1e-15) + xi:
                    hit = not hit
                j = i
            if ri == 0:
                inside = hit
            elif hit:
                inside = False
        if inside:
            return True
    return False


def bbox(polys):
    xs = [p[0] for poly in polys for p in poly[0]]
    ys = [p[1] for poly in polys for p in poly[0]]
    return min(ys), min(xs), max(ys), max(xs)


def centroid(polys):
    # 가장 큰 바깥 고리의 꼭짓점 평균(동 중심 근사, map.js mainCenter와 비슷)
    ring = max((poly[0] for poly in polys), key=len)
    return (sum(p[1] for p in ring) / len(ring), sum(p[0] for p in ring) / len(ring))


def load():
    market = json.loads((DATA / "market.json").read_text(encoding="utf-8"))
    osm = json.loads((DATA / "src" / "osm_apts.json").read_text(encoding="utf-8"))
    sgg = json.loads((DATA / "geo" / "sgg.json").read_text(encoding="utf-8"))
    dong = json.loads((DATA / "geo" / "dong.json").read_text(encoding="utf-8"))
    return market, osm, sgg, dong


def build(check: str | None = None) -> dict:
    market, osm, sgg_geo, dong_geo = load()
    sgg_polys = {f["properties"]["sgg"]: rings(f["geometry"]) for f in sgg_geo["features"]}
    sgg_box = {k: bbox(v) for k, v in sgg_polys.items()}
    centers = defaultdict(list)
    dpolys = defaultdict(list)
    for f in dong_geo["features"]:
        p = f["properties"]
        hk = hkey(p["sgg"], p["adm_nm"].split(" ")[-1])
        centers[hk].append(centroid(rings(f["geometry"])))
        dpolys[hk] += rings(f["geometry"])
    center = {k: (sum(c[0] for c in v) / len(v), sum(c[1] for c in v) / len(v)) for k, v in centers.items()}

    # OSM 항목을 시군구별로 나눈다
    by_sgg = defaultdict(list)
    for name, lat, lng, kind, _sido, alt, _addr, oid in osm["items"]:
        for code, (s, w, n, e) in sgg_box.items():
            if s <= lat <= n and w <= lng <= e and pip(lat, lng, sgg_polys[code]):
                by_sgg[code].append({"name": name, "ll": (lat, lng), "kind": kind, "keys": osm_keys(name, alt, kind), "id": oid})
                break

    out, stats, debug, oids = {}, defaultdict(int), {}, {}
    for c in market["complexes"]:
        cid, code = c["id"], c["sgg"]
        hk = code + "|" + dkey(c["umd"])
        ctr = center.get(hk)
        mypolys = dpolys.get(hk, [])
        ck = name_keys(c["name"])
        prefix = norm(re.sub(r"(\d+가|동|가)$", "", c["umd"]))  # '서빙고동' → '서빙고'
        cands = []
        for o in by_sgg.get(code, []):
            if ctr and hav(ctr, o["ll"]) > MAX_KM * 1600:
                continue
            ok = set(o["keys"])
            if prefix and len(prefix) >= 2:
                ok |= {k[len(prefix):] for k in o["keys"] if k.startswith(prefix) and len(k) > len(prefix)}
            score, score_len = 0, 99
            if ck & ok:
                score = 3
            else:
                for a in ck:
                    for b in ok:
                        short, long_ = (a, b) if len(a) <= len(b) else (b, a)
                        core = short[len(prefix):] if prefix and short.startswith(prefix) else short
                        if len(core) >= 3 and short in long_:
                            # 숫자만 다른 경우(신동아1 vs 신동아2)는 다른 단지로 본다
                            rest = long_.replace(short, "", 1)
                            if re.fullmatch(r"\d+", rest) and re.search(r"\d$", short) is None and re.search(r"\d", a + b):
                                continue
                            score = 2
                            score_len = min(score_len, len(core)) if score_len != 99 else len(core)
            if score:
                d = hav(ctr, o["ll"]) if ctr else 0
                inside = bool(mypolys) and pip(o["ll"][0], o["ll"][1], mypolys)
                # 동 안이면 받는다. 동 밖이면 흔한 이름(벽산, 중앙하이츠 등)이 이웃 동의 다른 단지일 수 있어 가까운 것만:
                # 이름이 같으면 0.8km(6글자 이상 고유한 이름은 2km), 일부만 같으면 0.8km. 3글자로만 겹치면 동 안이어도 0.6km.
                nlen = max((len(k) for k in ck & ok), default=0)
                if score == 2 and score_len < 4 and d > 600:
                    continue
                if not inside and ctr:
                    lim = (2000 if nlen >= 6 else 800) if score == 3 else 800
                    if d > lim:
                        continue
                cands.append((score, inside, o["kind"] == "r", -d, o))
        if check and cid == check:
            for s in sorted(cands, key=lambda x: x[:4], reverse=True)[:12]:
                print(s[0], s[1], s[2], int(-s[3]), s[4]["name"], s[4]["ll"], s[4]["id"])
        if not cands:
            stats["none"] += 1
            continue
        best = max(cands, key=lambda x: x[:4])
        # 같은 점수의 같은 이름 조각들을 한 단지로 모아 가운데를 쓴다
        group = [x[4]["ll"] for x in cands if x[0] == best[0] and hav(x[4]["ll"], best[4]["ll"]) <= CLUSTER_M]
        if best[2]:  # 주거지역(단지 경계) 중심이 있으면 그것을 쓴다
            ll = best[4]["ll"]
        else:
            ll = (sum(p[0] for p in group) / len(group), sum(p[1] for p in group) / len(group))
        out[cid] = [round(ll[0], 5), round(ll[1], 5), best[0]]
        if best[0] == 3:
            if best[2]:  # 단지 경계(주거지역) 도형 하나
                ids = [best[4]["id"]] if best[4]["id"][0] in "wr" else []
            else:        # 같은 이름 아파트 건물들
                ids = sorted({x[4]["id"] for x in cands if x[0] == 3 and not x[2] and x[4]["id"][0] in "wr"
                              and hav(x[4]["ll"], best[4]["ll"]) <= CLUSTER_M})
            if ids:
                oids[cid] = ids
        debug[cid] = (best[4]["name"], int(-best[3]), best[1], len(group))
        stats[f"q{best[0]}"] += 1
    # 1대1: 같은 OSM 도형이 여러 단지에 걸리면 어느 단지 것인지 모르므로 모두 뺀다.
    owners = defaultdict(set)
    for cid, ids in oids.items():
        for i in ids:
            owners[i].add(cid)
    oids = {cid: ids for cid, ids in oids.items() if all(len(owners[i]) == 1 for i in ids)}
    total = len(market["complexes"])
    meta = {"source": "© OpenStreetMap contributors (ODbL), 단지 이름으로 맞춤", "osm_fetched": osm.get("fetched"),
            "total": total, "matched": len(out), "exact": stats["q3"], "partial": stats["q2"], "outline_ids": len(oids)}
    print(json.dumps(meta, ensure_ascii=False), file=sys.stderr)
    return {"meta": meta, "p": out, "o": oids, "_debug": debug}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check")
    a = ap.parse_args()
    res = build(a.check)
    if not a.check:
        res.pop("_debug", None)
        OUT.write_text(json.dumps(res, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()

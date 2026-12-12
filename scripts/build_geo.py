#!/usr/bin/env python3
"""수도권 행정경계(dong/sgg/sido.json)를 vuski/admdongkor 원자료에서 다시 만든다.

경계를 따로따로 단순화하면 동 경계와 시군구 경계가 서로 어긋나고, 이웃 동 사이에
틈이나 겹침이 생긴다. 그래서 이웃 동이 함께 쓰는 경계선(호, arc)을 한 번만
단순화해 모든 층이 같은 선을 쓰게 한다. 시군구·시도는 동을 합쳐 만든다.

    python3 scripts/build_geo.py HangJeongDong_ver20261001.geojson

외부 라이브러리 없이 표준 라이브러리만 쓴다.
"""
import argparse
import json
import math
import os
from collections import defaultdict

SIDO = ("11", "28", "41")
Q = 1e6  # 좌표를 정수로 맞춰 같은 점을 같은 점으로 본다 (약 0.1m)
M_LAT = 111320.0
OUT = os.path.join(os.path.dirname(__file__), "..", "apt", "data", "geo")


def rings_of(geom):
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    return geom["coordinates"]


def area2(r):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:]))


def dp(pts, tol):
    """Douglas-Peucker. 양 끝점은 남긴다. tol은 미터."""
    if len(pts) < 3:
        return pts
    lat = pts[0][1] / Q
    kx = M_LAT * math.cos(math.radians(lat)) / Q
    ky = M_LAT / Q
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = pts[i][0] * kx, pts[i][1] * ky
        bx, by = pts[j][0] * kx, pts[j][1] * ky
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        best, bi = -1.0, -1
        for k in range(i + 1, j):
            px, py = pts[k][0] * kx - ax, pts[k][1] * ky - ay
            if L == 0:
                d = math.hypot(px, py)
            else:
                t = max(0.0, min(1.0, (px * dx + py * dy) / L))
                d = math.hypot(px - t * dx, py - t * dy)
            if d > best:
                best, bi = d, k
        if best > tol:
            keep[bi] = True
            stack.append((i, bi))
            stack.append((bi, j))
    return [p for p, k in zip(pts, keep) if k]


def build(src_path, tol):
    src = json.load(open(src_path, encoding="utf-8"))
    feats = [f for f in src["features"] if f["properties"]["sido"] in SIDO]

    # 1) 링을 정수 좌표로
    polys = []  # 피처마다 [폴리곤마다 [링 좌표 목록]]
    for f in feats:
        ps = []
        for poly in rings_of(f["geometry"]):
            rs = []
            for r in poly:
                rr = [(round(p[0] * Q), round(p[1] * Q)) for p in r]
                rr = [p for i, p in enumerate(rr) if i == 0 or p != rr[i - 1]]
                if rr[0] != rr[-1]:
                    rr.append(rr[0])
                if len(rr) >= 4:
                    rs.append(rr)
            if rs:
                ps.append(rs)
        polys.append(ps)

    # 2) 꼭짓점 이웃 수로 마디(node)를 찾는다: 이웃이 2개가 아닌 점
    nbr = defaultdict(set)
    for ps in polys:
        for rs in ps:
            for r in rs:
                for a, b in zip(r, r[1:]):
                    nbr[a].add(b)
                    nbr[b].add(a)
    node = {p for p, s in nbr.items() if len(s) != 2}

    # 3) 링을 마디에서 잘라 호로 나누고, 같은 호는 한 번만 단순화
    arcs = {}  # 정규화 키 -> 단순화된 점 목록 (정방향)
    uses = defaultdict(list)  # 키 -> [(피처 번호)]

    def split(r):
        body = r[:-1]
        n = len(body)
        idx = [i for i, p in enumerate(body) if p in node]
        if not idx:
            # 마디 없는 링(섬 등): 가장 작은 점에서 시작하는 닫힌 호 하나
            s = body.index(min(body))
            seq = body[s:] + body[:s] + [body[s]]
            return [seq]
        out = []
        for a, b in zip(idx, idx[1:] + [idx[0] + n]):
            out.append([body[k % n] for k in range(a, b + 1)])
        return out

    def key_of(seq):
        rev = seq[::-1]
        if seq[0] == seq[-1]:  # 닫힌 호: 방향만 맞춘다
            return (tuple(seq) if tuple(seq) <= tuple(rev) else tuple(rev)), (tuple(seq) <= tuple(rev))
        return (tuple(seq), True) if tuple(seq) <= tuple(rev) else (tuple(rev), False)

    shaped = []  # 피처 -> 폴리곤 -> 링 -> [(키, 정방향?)]
    for fi, ps in enumerate(polys):
        fp = []
        for rs in ps:
            fr = []
            for r in rs:
                parts = []
                for seq in split(r):
                    k, fwd = key_of(seq)
                    if k not in arcs:
                        arcs[k] = dp(list(k), tol)
                    uses[k].append(fi)
                    parts.append((k, fwd))
                fr.append(parts)
            fp.append(fr)
        shaped.append(fp)

    def ring_from(parts):
        out = []
        for k, fwd in parts:
            pts = arcs[k] if fwd else arcs[k][::-1]
            out.extend(pts if not out else pts[1:])
        return out

    def fmt(r):
        return [[round(x / Q, 5), round(y / Q, 5)] for x, y in r]

    # 4) 행정동
    dong = []
    for f, fp in zip(feats, shaped):
        mp = []
        for fr in fp:
            rs = [ring_from(parts) for parts in fr]
            rs = [r for r in rs if len(r) >= 4 and abs(area2(r)) > 0]
            if rs:
                mp.append([fmt(r) for r in rs])
        p = f["properties"]
        dong.append({"type": "Feature",
                     "properties": {"adm_nm": p["adm_nm"], "adm_cd2": p["adm_cd2"], "sgg": p["sgg"]},
                     "geometry": {"type": "MultiPolygon", "coordinates": mp}})

    # 5) 합치기: 같은 무리 안에서 두 번 쓰인 호는 안쪽 경계라 버리고, 나머지를 이어 링으로
    def dissolve(group_of):
        groups = defaultdict(list)
        for fi in range(len(feats)):
            groups[group_of(fi)].append(fi)
        res = {}
        for g, members in groups.items():
            ms = set(members)
            cnt = defaultdict(int)
            for fi in members:
                for fr in shaped[fi]:
                    for parts in fr:
                        for k, _ in parts:
                            cnt[k] += 1
            edges = []  # 방향 있는 호
            for fi in members:
                for fr in shaped[fi]:
                    for parts in fr:
                        for k, fwd in parts:
                            if cnt[k] == 1:
                                edges.append(arcs[k] if fwd else arcs[k][::-1])
            # 끝점끼리 이어 붙인다
            by_start = defaultdict(list)
            for i, e in enumerate(edges):
                by_start[e[0]].append(i)
            used = [False] * len(edges)
            rings = []
            for i, e in enumerate(edges):
                if used[i]:
                    continue
                used[i] = True
                ring = list(e)
                while ring[-1] != ring[0]:
                    nxt = [j for j in by_start.get(ring[-1], []) if not used[j]]
                    if not nxt:
                        break
                    j = nxt[0]
                    used[j] = True
                    ring.extend(edges[j][1:])
                if ring[0] == ring[-1] and len(ring) >= 4 and area2(ring) != 0:
                    rings.append(ring)
            # 바깥 링과 구멍을 원자료 방향(면적 부호)으로 나눈다
            outer_sign = 1 if sum(area2(r) for r in rings) > 0 else -1
            outers = [r for r in rings if area2(r) * outer_sign > 0]
            holes = [r for r in rings if area2(r) * outer_sign < 0]
            polysg = [[o] for o in outers]
            for h in holes:
                pt = h[0]
                for pg in sorted(polysg, key=lambda pg: abs(area2(pg[0]))):
                    if inside(pt, pg[0]):
                        pg.append(h)
                        break
            res[g] = [[fmt(r) for r in pg] for pg in polysg]
        return res

    sgg_geo = dissolve(lambda fi: feats[fi]["properties"]["sgg"])
    sgg = []
    seen = set()
    for f in feats:
        p = f["properties"]
        if p["sgg"] in seen:
            continue
        seen.add(p["sgg"])
        sgg.append({"type": "Feature",
                    "properties": {"sggnm": p["sggnm"], "sidonm": p["sidonm"], "sido": p["sido"], "sgg": p["sgg"]},
                    "geometry": {"type": "MultiPolygon", "coordinates": sgg_geo[p["sgg"]]}})
    sido_geo = dissolve(lambda fi: feats[fi]["properties"]["sido"])
    sido = []
    seen = set()
    for f in feats:
        p = f["properties"]
        if p["sido"] in seen:
            continue
        seen.add(p["sido"])
        sido.append({"type": "Feature", "properties": {"sidonm": p["sidonm"], "sido": p["sido"]},
                     "geometry": {"type": "MultiPolygon", "coordinates": sido_geo[p["sido"]]}})
    return dong, sgg, sido, len(arcs)


def inside(pt, ring):
    x, y = pt
    c = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


def write(name, feats):
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": feats}, fh, ensure_ascii=False, separators=(",", ":"))
    return os.path.getsize(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src", help="vuski/admdongkor HangJeongDong_verYYYYMMDD.geojson")
    ap.add_argument("--tol", type=float, default=4.0, help="단순화 허용 오차(미터)")
    a = ap.parse_args()
    dong, sgg, sido, narcs = build(a.src, a.tol)
    for name, fs in (("dong.json", dong), ("sgg.json", sgg), ("sido.json", sido)):
        print(name, len(fs), "features", write(name, fs), "bytes")
    print("arcs", narcs)


if __name__ == "__main__":
    main()

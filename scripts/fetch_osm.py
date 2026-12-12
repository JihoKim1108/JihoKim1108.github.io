#!/usr/bin/env python3
"""OpenStreetMap에서 수도권 철도 노선 모양과 이름 붙은 아파트 단지 위치를 받아 apt/data/src/에 저장한다.

GitHub Actions(apt-data 워크플로, osm_only 입력)에서만 돈다. 키가 필요 없는 공개 Overpass API를 쓴다.
받은 원본은 손질해서 다른 스크립트가 쓴다.
  - apt/data/src/osm_rail.json : 노선(route relation)별 이름·번호·색과 선로(way) 좌표. build_transit.py가 노선 모양으로 쓴다.
  - apt/data/src/osm_apts.json : 이름이 있는 주거지역·아파트 건물의 중심점. build_places.py가 단지 위치를 찾는 데 쓴다.

자료 © OpenStreetMap contributors, ODbL 1.0. 지도에 출처를 표기한다.

  python3 scripts/fetch_osm.py            # 둘 다
  python3 scripts/fetch_osm.py --only rail
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "apt" / "data" / "src"
ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
UA = {"User-Agent": "apt-map-data-builder/1.0 (GitHub Actions; contact via repository issues)"}
BBOX = (36.85, 126.0, 38.35, 127.95)  # 남, 서, 북, 동: 수도권과 그 둘레
SIDO = {"11": "KR-11", "28": "KR-28", "41": "KR-41"}  # 서울, 인천, 경기
UNIT_ONLY = re.compile(r"^\s*(제?\s*[A-Za-z가-힣]?\s*\d+[A-Za-z]?\s*(동|호|층|블록|BL)?)\s*$")


class OverpassError(RuntimeError):
    pass


def overpass(query: str, tries: int = 5) -> dict:
    last = None
    for attempt in range(tries):
        for url in ENDPOINTS:
            try:
                r = requests.post(url, data={"data": query}, headers=UA, timeout=900)
                if r.status_code == 200:
                    return r.json()
                last = f"{url} HTTP {r.status_code}"
            except (requests.RequestException, ValueError) as e:
                last = f"{url} {type(e).__name__}"
            print("  재시도:", last, file=sys.stderr)
            time.sleep(30)
        time.sleep(90 * (attempt + 1))
    raise OverpassError(f"Overpass 실패: {last}")


def r5(x: float) -> float:
    return round(x, 5)


def fetch_rail() -> dict:
    s, w, n, e = BBOX
    # 한 번에 물으면 서버가 자주 끊어서 둘로 나눠 묻는다.
    parts = [
        f'relation["type"="route"]["route"~"^(subway|light_rail|monorail)$"]({s},{w},{n},{e});',
        f'relation["type"="route"]["route"="train"]["name"~"호선|경의|중앙|경춘|경강|서해|공항|분당|수인|GTX|광역급행"]({s},{w},{n},{e});',
    ]
    data = {"elements": []}
    for sel in parts:
        q = f"[out:json][timeout:600][maxsize:1073741824];\n{sel}\nout geom({s},{w},{n},{e});"
        data["elements"] += overpass(q).get("elements", [])
        time.sleep(20)
    ways: dict[str, list] = {}
    routes = []
    for el in data.get("elements", []):
        if el.get("type") != "relation":
            continue
        t = el.get("tags", {})
        member_ways = []
        for m in el.get("members", []):
            if m.get("type") != "way" or m.get("role") not in ("", "forward", "backward", "main"):
                continue
            g = m.get("geometry") or []
            pts = [[r5(p["lat"]), r5(p["lon"])] for p in g if p]
            if len(pts) < 2:
                continue
            wid = str(m["ref"])
            ways.setdefault(wid, pts)
            member_ways.append(wid)
        if not member_ways:
            continue
        routes.append({
            "id": el["id"],
            "route": t.get("route"),
            "name": t.get("name:ko") or t.get("name", ""),
            "name_en": t.get("name:en", ""),
            "ref": t.get("ref", ""),
            "network": t.get("network", ""),
            "operator": t.get("operator", ""),
            "colour": t.get("colour", ""),
            "ways": member_ways,
        })
    return {"source": "© OpenStreetMap contributors (ODbL)", "fetched": time.strftime("%Y-%m-%d"),
            "bbox": BBOX, "routes": routes, "ways": ways}


def fetch_apts() -> dict:
    items = []
    seen = set()
    for code, iso in SIDO.items():
        q = f"""[out:json][timeout:900][maxsize:1073741824];
area["ISO3166-2"="{iso}"]->.a;
(
  nwr["landuse"="residential"]["name"](area.a);
  nwr["residential"="apartments"]["name"](area.a);
  nwr["building"="apartments"]["name"](area.a);
);
out center tags;"""
        data = overpass(q)
        kept = 0
        for el in data.get("elements", []):
            t = el.get("tags", {})
            name = (t.get("name:ko") or t.get("name") or "").strip()
            if not name or UNIT_ONLY.match(name):
                continue
            c = el.get("center") or ({"lat": el.get("lat"), "lon": el.get("lon")} if "lat" in el else None)
            if not c or c.get("lat") is None:
                continue
            key = (el["type"], el["id"])
            if key in seen:
                continue
            seen.add(key)
            alt = ";".join(x for x in (t.get("name") if t.get("name") != name else "", t.get("alt_name", ""),
                                       t.get("old_name", ""), t.get("official_name", "")) if x)
            kind = "b" if t.get("building") == "apartments" else "r"
            addr = " ".join(x for x in (t.get("addr:city", ""), t.get("addr:district", ""), t.get("addr:suburb", ""),
                                       t.get("addr:quarter", ""), t.get("addr:street", ""), t.get("addr:housenumber", "")) if x)
            items.append([name, r5(c["lat"]), r5(c["lon"]), kind, code, alt, addr, f"{el['type'][0]}{el['id']}"])
            kept += 1
        print(f"  {iso}: {kept}개", file=sys.stderr)
        time.sleep(30)
    return {"source": "© OpenStreetMap contributors (ODbL)", "fetched": time.strftime("%Y-%m-%d"),
            "fields": ["name", "lat", "lng", "kind(b=건물,r=주거지역)", "sido", "alt_names", "addr", "osm_id"],
            "items": items}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", choices=["rail", "apts"])
    ap.add_argument("--force", action="store_true", help="최근(7일 안)에 받은 파일도 다시 받기")
    a = ap.parse_args()

    def fresh(name: str) -> bool:
        f = SRC / name
        if a.force or not f.exists():
            return False
        try:
            got = json.loads(f.read_text(encoding="utf-8")).get("fetched", "")
            return bool(got) and (time.time() - time.mktime(time.strptime(got, "%Y-%m-%d"))) < 7 * 86400
        except (ValueError, OSError):
            return False
    SRC.mkdir(parents=True, exist_ok=True)
    ok = fail = 0
    # 한쪽이 실패해도 다른 쪽은 저장한다(Overpass 서버가 자주 바쁘다).
    if a.only in (None, "rail") and fresh("osm_rail.json"):
        print("rail: 7일 안에 받은 파일이 있어 건너뜀", file=sys.stderr); ok += 1
    elif a.only in (None, "rail"):
        try:
            rail = fetch_rail()
            (SRC / "osm_rail.json").write_text(json.dumps(rail, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            print(f"rail: 노선 {len(rail['routes'])}개, 선로 {len(rail['ways'])}개", file=sys.stderr)
            ok += 1
        except OverpassError as e:
            print("rail 실패:", e, file=sys.stderr); fail += 1
    if a.only in (None, "apts") and fresh("osm_apts.json"):
        print("apts: 7일 안에 받은 파일이 있어 건너뜀", file=sys.stderr); ok += 1
    elif a.only in (None, "apts"):
        try:
            apts = fetch_apts()
            (SRC / "osm_apts.json").write_text(json.dumps(apts, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            print(f"apts: {len(apts['items'])}개", file=sys.stderr)
            ok += 1
        except OverpassError as e:
            print("apts 실패:", e, file=sys.stderr); fail += 1
    if not ok and fail:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

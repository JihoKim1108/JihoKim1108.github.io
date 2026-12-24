"""10년 과거 시세 채우기 → apt/data/history.json

매일 수집(apt_collect.py)은 최근 26개월만 받는다. 이 스크립트는 그보다 오래된 달(10년 전까지)을
하루 호출 예산 안에서 조금씩 받아 월별 요약만 쌓는다. 한 번 받은 달은 다시 받지 않는다.

  - 매매: 수도권 시군구 전체의 월별 거래 건수·해제 건수·평당가 중위, 단지 집계 지역(config regions)은
    단지·평형별 월 중위가와 건수.
  - 전세: 단지 집계 지역만. 시군구 월별 전세 평당가 중위, 단지·평형별 전세 보증금 월 중위와 건수(월세 낀 계약 제외).

    MOLIT_SERVICE_KEY=... python3 scripts/apt_history.py --trade-budget 6000 --rent-budget 3000 --minutes 60

국토부 API 하루 호출 한도(429)에 걸리면 그 API는 그날 멈춘다. 매일 수집이 먼저 돌고 남은 한도로 채운다.
최신 달부터 거꾸로 채워서 3년 그래프가 먼저 차고, 10년은 며칠에 걸쳐 찬다."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import statistics
import sys
import time
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import apt_collect as AC  # noqa: E402

OUT = AC.DATA / "history.json"
BASE = "2016-01"   # 단지 기록의 달 번호 기준(0 = 2016-01)
YEARS = 10
# 과거에만 쓰인 시군구 코드 → 지금 코드. 그 무렵 거래는 옛 코드로 신고돼 있다.
# (매일 수집의 lawd_split에 더해) 부천 구 부활(2024-01) 전 41190, 인천 남구 → 미추홀구(2018-07) 전 28170.
HIST_SPLIT = {"41190": ["41192", "41194", "41196"], "28170": ["28177"]}


class Quota(Exception):
    """하루 호출 한도(429)."""


def mi(ym: str) -> int:
    return (int(ym[:4]) - int(BASE[:4])) * 12 + int(ym[5:7]) - int(BASE[5:7])


def median(xs: list[float]) -> int | None:
    return int(statistics.median(xs)) if xs else None


class Fetcher:
    def __init__(self, key: str, url: str, budget: int, deadline: float):
        self.key, self.url, self.budget, self.deadline = key, url, budget, deadline
        self.calls, self.stopped = 0, None
        self.sess = requests.Session()

    def ok(self, need: int = 1) -> bool:
        if self.stopped:
            return False
        if self.calls + need > self.budget:
            self.stopped = "오늘 예산 소진"
        elif time.time() > self.deadline:
            self.stopped = "시간 제한"
        return not self.stopped

    def month(self, sgg: str, ym: str) -> list:
        out, page = [], 1
        while True:
            params = {"serviceKey": self.key, "LAWD_CD": sgg, "DEAL_YMD": ym.replace("-", ""), "pageNo": page, "numOfRows": 1000}
            err = None
            for attempt in range(3):
                self.calls += 1
                try:
                    r = self.sess.get(self.url, params=params, timeout=30)
                    if r.status_code == 429:
                        raise Quota()
                    r.raise_for_status()
                    items, total = AC.parse_items(r.text)
                    break
                except Quota:
                    self.stopped = "하루 호출 한도"
                    raise
                except Exception as e:  # noqa: BLE001
                    err = e
                    time.sleep(2 * (attempt + 1))
            else:
                raise RuntimeError(f"{sgg} {ym}: {AC.short_reason(err)}")
            out.extend(items)
            if len(out) >= total or not items:
                return out
            page += 1


def load() -> dict:
    try:
        h = json.loads(OUT.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        h = {}
    h.setdefault("meta", {})
    h.setdefault("regions", {})   # code → {ym: [건수, 해제, 평당가 중위, 전세 평당가 중위]}
    h.setdefault("cx", {})        # 단지 id → {평형: {"t": [[달번호, 중위, 건수]], "j": [[달번호, 중위, 건수]]}}
    h.setdefault("rent_done", {})  # code → [ym...] 전세를 받은 달
    return h


def umd_map(cands: list[str]) -> dict[str, set[str]]:
    """지금 market.json의 동 목록으로 법정동 → 새 시군구 코드."""
    out: dict[str, set[str]] = {}
    m = AC.load_existing() or {}
    for d in m.get("dongs", []) + m.get("complexes", []):
        if d.get("sgg") in cands and d.get("umd"):
            out.setdefault(d["umd"], set()).add(d["sgg"])
    return out


def reassign(old: list[dict], cands: list[str], geo: dict) -> list[dict]:
    by = umd_map(cands)
    out = []
    for t in old:
        hit = by.get(t["umd"], set())
        if len(hit) != 1:
            k = AC.dkey(t["umd"])
            hit = {c for c in cands if k and any(k in g or g in k for g in geo.get(c, []) if g)}
        if len(hit) == 1:
            out.append(dict(t, sgg=next(iter(hit))))
        elif len(cands) == 1:
            out.append(dict(t, sgg=cands[0]))
    return out


def merger(cfg: dict):
    merges = [(m["sgg"], m.get("umd"), re.compile(m["pattern"]), m["name"]) for m in cfg.get("merge", [])]

    def f(t: dict) -> dict:
        for sgg, umd, pat, name in merges:
            if t["sgg"] == sgg and (not umd or t["umd"] == umd) and pat.search(t["name"]):
                return dict(t, name=name)
        return t
    return f


def put_cx(h: dict, kind: str, cid: str, area: int, i: int, vals: list[int]) -> None:
    rows = h["cx"].setdefault(cid, {}).setdefault(str(area), {}).setdefault(kind, [])
    rows[:] = [r for r in rows if r[0] != i] + [[i, median(vals), len(vals)]]
    rows.sort()


def store_trades(h: dict, ym: str, codes: list[str], trades: list[dict], detail: set[str], mg) -> None:
    i = mi(ym)
    for code in codes:
        ts = [t for t in trades if t["sgg"] == code]
        live = [t for t in ts if not t["cancel"] and not t.get("direct")]
        reg = h["regions"].setdefault(code, {})
        old = reg.get(ym, [0, 0, None, None])
        reg[ym] = [sum(not t["cancel"] for t in ts), sum(t["cancel"] for t in ts),
                   median([round(AC.ppp(t)) for t in live]), old[3] if len(old) > 3 else None]
        if code in detail:
            by: dict[tuple[str, int], list[int]] = {}
            for t in map(mg, live):
                by.setdefault((AC.cid(t["sgg"], t["umd"], t["name"]), int(t["area"])), []).append(t["price"])
            for (cid, area), ps in by.items():
                put_cx(h, "t", cid, area, i, ps)
            h.setdefault("cx_done", {})
            h["cx_done"][code] = sorted(set(h["cx_done"].get(code, [])) | {ym})


def store_rents(h: dict, ym: str, code: str, rents: list[dict], mg) -> None:
    i = mi(ym)
    js = [r for r in map(mg, rents) if r["monthly"] == 0]
    reg = h["regions"].setdefault(code, {})
    row = reg.get(ym, [None, None, None, None])
    row = (row + [None] * 4)[:4]
    row[3] = median([round(r["deposit"] / r["area"] * AC.PYEONG) for r in js])
    reg[ym] = row
    by: dict[tuple[str, int], list[int]] = {}
    for r in js:
        by.setdefault((AC.cid(r["sgg"], r["umd"], r["name"]), int(r["area"])), []).append(r["deposit"])
    for (cid, area), ds in by.items():
        put_cx(h, "j", cid, area, i, ds)
    h["rent_done"].setdefault(code, [])
    if ym not in h["rent_done"][code]:
        h["rent_done"][code] = sorted(h["rent_done"][code] + [ym])


def trade_done(h: dict, code: str, ym: str, detail: bool = False) -> bool:
    """detail=True면 단지별 과거 시세까지 채운 달인지 본다. 지역 지표만 받아 둔 시군구를 나중에
    단지 집계 지역으로 바꾸면 지역 행은 있어도 단지 값이 없으므로 그 달을 다시 받아야 한다."""
    row = h["regions"].get(code, {}).get(ym)
    done = bool(row) and row[0] is not None
    return done and (not detail or ym in h.get("cx_done", {}).get(code, []))


def init_cx_done(h: dict) -> None:
    """cx_done이 없던 예전 파일: 이미 단지 값이 있는 시군구는 받은 달을 모두 채운 것으로 본다."""
    if "cx_done" in h:
        return
    have = {cid.split("|")[0] for cid in h["cx"]}
    h["cx_done"] = {c: sorted(m for m in h["regions"].get(c, {}) if trade_done(h, c, m)) for c in sorted(have)}


def run(key: str, trade_budget: int, rent_budget: int, minutes: float, end_ym: str | None = None) -> dict:
    cfg = json.loads((AC.DATA / "config.json").read_text(encoding="utf-8"))
    end_ym = end_ym or dt.datetime.now(AC.KST).strftime("%Y-%m")
    show_from = AC.months_back(end_ym, cfg.get("show_months", 24))[0]
    first = AC.ym_add(end_ym, -(YEARS * 12 - 1))
    months = [m for m in reversed(AC.months_back(AC.ym_add(show_from, -1), YEARS * 12)) if m >= first]  # 최신 → 과거
    detail = [r["code"] for r in cfg["regions"]]
    codes = detail + [r["code"] for r in cfg.get("map_regions", []) if r["code"] not in detail]
    split = {k: v for k, v in cfg.get("lawd_split", {}).items() if not k.startswith("_")}
    split.update(HIST_SPLIT)
    grouped = {c for cs in split.values() for c in cs}
    geo = AC.geo_dong_keys()
    mg = merger(cfg)
    h = load()
    init_cx_done(h)
    deadline = time.time() + minutes * 60
    tf = Fetcher(key, AC.TRADE_URL, trade_budget, deadline)
    rf = Fetcher(key, AC.RENT_URL, rent_budget, deadline)
    log: list[str] = []
    errors = 0

    def trades_of(code: str, ym: str) -> list[dict]:
        return [t for t in (AC.parse_trade(x, code) for x in tf.month(code, ym)) if t]

    # 나뉜 시군구: 새 코드가 겹치는 옛 코드끼리 한 덩어리로(인천 중구·동구 → 제물포구 등).
    groups: list[tuple[dict[str, list[str]], list[str]]] = []
    for oldc, cands in split.items():
        g = next((x for x in groups if set(x[1]) & set(cands)), None)
        if g:
            g[0][oldc] = cands
            g[1].extend(c for c in cands if c not in g[1])
        else:
            groups.append(({oldc: cands}, list(cands)))

    def unit(fn) -> bool:
        nonlocal errors
        try:
            fn()
        except Quota:
            return False
        except RuntimeError as e:
            errors += 1
            print(AC.redact(e, key), file=sys.stderr)
        return True

    for ym in months:
        for olds, cands in groups:
            todo = [c for c in cands if c in codes and not trade_done(h, c, ym, c in detail)]
            if not todo or not tf.ok(len(cands) + len(olds)):
                continue

            def grp(ym=ym, olds=olds, cands=cands, todo=todo):
                got = [t for c in cands for t in trades_of(c, ym)]
                for oldc, cs in olds.items():
                    got += reassign(trades_of(oldc, ym), cs, geo)
                store_trades(h, ym, todo, got, set(detail), mg)
            if not unit(grp):
                break
        for code in codes:
            if code in grouped or trade_done(h, code, ym, code in detail) or not tf.ok():
                continue
            if not unit(lambda code=code, ym=ym: store_trades(h, ym, [code], trades_of(code, ym), set(detail), mg)):
                break
        for code in detail:  # 전세: 단지 집계 지역만
            if ym in h["rent_done"].get(code, []) or not rf.ok():
                continue

            def rent(code=code, ym=ym):
                rents = [r for r in (AC.parse_rent(x, code) for x in rf.month(code, ym)) if r]
                store_rents(h, ym, code, rents, mg)
            if not unit(rent):
                break
        if tf.stopped and rf.stopped:
            break
        if errors >= 20:
            log.append("오류가 잦아 멈춤")
            break

    # 지금 범위 밖(10년보다 오래된 달)은 버린다.
    for code in list(h["regions"]):
        h["regions"][code] = {m: v for m, v in sorted(h["regions"][code].items()) if m >= first}
    lo = mi(first)
    for cid in list(h["cx"]):
        for area in list(h["cx"][cid]):
            for kind in list(h["cx"][cid][area]):
                h["cx"][cid][area][kind] = [r for r in h["cx"][cid][area][kind] if r[0] >= lo]
                if not h["cx"][cid][area][kind]:
                    del h["cx"][cid][area][kind]
            if not h["cx"][cid][area]:
                del h["cx"][cid][area]
        if not h["cx"][cid]:
            del h["cx"][cid]
    h["cx_done"] = {c: [m for m in v if m >= first] for c, v in h["cx_done"].items()}
    h["rent_done"] = {c: [m for m in v if m >= first] for c, v in h["rent_done"].items()}

    need_t = len(months) * len(codes)
    have_t = sum(trade_done(h, c, m, c in detail) for c in codes for m in months)
    need_r = len(months) * len(detail)
    have_r = sum(m in h["rent_done"].get(c, []) for c in detail for m in months)
    t_from = min((m for m in months if all(trade_done(h, c, m, c in detail) for c in codes)), default=None)
    # 빈틈 없이 이어진 가장 오래된 달(최신부터 거꾸로 채우므로)
    cont = None
    for m in months:
        if all(trade_done(h, c, m, c in detail) for c in codes) and all(m in h["rent_done"].get(c, []) for c in detail):
            cont = m
        else:
            break
    h["meta"] = {"source": "국토교통부 아파트 매매·전월세 실거래 API (월별 요약)", "base": BASE,
                 "from": first, "to": months[0] if months else None, "filled_from": cont,
                 "trade_filled": [have_t, need_t], "rent_filled": [have_r, need_r],
                 "updated": dt.datetime.now(AC.KST).isoformat(timespec="minutes")}
    OUT.write_text(json.dumps(h, ensure_ascii=False, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    print(f"history.json: 매매 {have_t}/{need_t}, 전세 {have_r}/{need_r}, 이어진 구간 {cont}~{months[0] if months else '-'}"
          f" · 이번 호출 매매 {tf.calls}({tf.stopped or '끝'}), 전세 {rf.calls}({rf.stopped or '끝'})"
          + (f" · {'; '.join(log)}" if log else "") + (f" · 오류 {errors}건" if errors else "") + (f" · 가장 오래된 완성 달 {t_from}" if t_from else ""))
    return h


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--trade-budget", type=int, default=6000, help="매매 API 호출 상한(페이지 포함)")
    ap.add_argument("--rent-budget", type=int, default=3000, help="전월세 API 호출 상한(페이지 포함)")
    ap.add_argument("--minutes", type=float, default=60)
    ap.add_argument("--end", help="마지막 계약월 YYYY-MM (기본: 이번 달)")
    a = ap.parse_args(argv)
    key = AC.service_key()
    if not key:
        print("MOLIT_SERVICE_KEY가 없어 과거 시세를 채우지 않는다.")
        return 0
    run(key, a.trade_budget, a.rent_budget, a.minutes, a.end)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

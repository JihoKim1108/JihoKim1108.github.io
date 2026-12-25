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
# 공동주택 단지 목록·기본 정보(세대수). 같은 인증키로 부르되 공공데이터포털에서 두 API를 각각 활용신청해야 한다.
KAPT_LIST_URL = "https://apis.data.go.kr/1613000/AptListService4/getSigunguAptList4"
KAPT_INFO_URL = "https://apis.data.go.kr/1613000/AptBasisInfoServiceV5/getAphusBassInfoV5"
KAPT = DATA / "kapt.json"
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


KEY_PARAM = re.compile(r"(serviceKey=)[^&\s)'\"]+", re.I)


def redact(text: str, key: str | None = None) -> str:
    """경고·로그 문구에서 서비스 키를 지운다. 요청 오류 문구에는 키가 든 주소가 그대로 실리고,
    경고는 공개 페이지(market.json)에 그대로 나가기 때문이다."""
    text = KEY_PARAM.sub(r"\1***", str(text))
    if key:
        for k in {key, urllib.parse.quote(key, safe=""), urllib.parse.quote_plus(key)}:
            text = text.replace(k, "***")
    return text


def short_reason(e: Exception) -> str:
    """공개 페이지에 싣는 경고용으로 요청 오류를 짧은 말로 줄인다. 자세한 문구는 실행 기록에만 남긴다."""
    status = getattr(getattr(e, "response", None), "status_code", None)
    if status == 429:
        return "하루 호출 한도 초과"
    if status:
        return f"HTTP {status}"
    if isinstance(e, (requests.exceptions.ConnectTimeout, requests.exceptions.ReadTimeout)) or "timed out" in str(e):
        return "공공데이터포털 서버가 응답하지 않음"
    if isinstance(e, requests.exceptions.ConnectionError):
        return "공공데이터포털 서버에 연결하지 못함"
    return type(e).__name__


# 요청 재시도: 공공데이터포털은 가끔 연결을 끊거나(Remote end closed, Connection reset) 응답하지 않는다.
TIMEOUT = (10, 60)        # 연결 10초, 응답 60초
FETCH_TRIES = 5           # 연결 오류·5xx는 5번까지, 그 밖의 오류는 3번까지
OUTAGE_REGIONS = 4        # 연결 오류로 이만큼 연달아 지역이 실패하면 포털이 멈춘 것으로 본다
OUTAGE_WAIT = 60 * 60     # 포털이 돌아오기를 최대 이만큼(초) 기다린다
PROBE_EVERY = 5 * 60      # 기다리는 동안 이 간격(초)으로 한 번씩 확인한다
RETRY_PAUSE = 60          # 실패한 지역을 한 번 더 받기 전에 쉬는 시간(초)
_MONTH_CACHE: dict[tuple[str, str, str], list[ET.Element]] = {}  # 받은 달은 다시 부르지 않는다(재시도 때 한도 절약)


class FetchError(RuntimeError):
    """한 달치 요청이 끝내 실패. net=True면 연결 문제(포털 쪽)."""

    def __init__(self, msg: str, net: bool = False):
        super().__init__(msg)
        self.net = net


class QuotaError(FetchError):
    """하루 호출 한도 초과. 남은 지역도 실패할 테니 더 부르지 않는다."""


def is_net_error(e: Exception) -> bool:
    if isinstance(e, (requests.exceptions.ConnectionError, requests.exceptions.Timeout)):
        return True
    status = getattr(getattr(e, "response", None), "status_code", None)
    return bool(status and status >= 500)


def backoff(attempt: int) -> float:
    return min(60.0, 3.0 * 2 ** attempt) + random.uniform(0, 1)


def fetch_month(sess: requests.Session, url: str, key: str, sgg: str, ym: str) -> list[ET.Element]:
    ck = (url, sgg, ym)
    if ck in _MONTH_CACHE:
        return _MONTH_CACHE[ck]
    out, page = [], 1
    while True:
        params = {"serviceKey": key, "LAWD_CD": sgg, "DEAL_YMD": ym.replace("-", ""), "pageNo": page, "numOfRows": 1000}
        last_err: Exception | None = None
        for attempt in range(FETCH_TRIES):
            try:
                r = sess.get(url, params=params, timeout=TIMEOUT)
                if r.status_code == 429:
                    raise QuotaError(f"{sgg} {ym}: HTTP 429 Too Many Requests (하루 호출 한도)")
                r.raise_for_status()
                items, total = parse_items(r.text)
                last_err = None
                break
            except QuotaError:
                raise
            except Exception as e:  # noqa: BLE001 — 재시도 후 상위에서 지역 단위로 처리
                if str(e).startswith("API 오류 22"):  # LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS
                    raise QuotaError(f"{sgg} {ym}: 429 하루 호출 한도 ({e})") from e
                last_err = e
                net = is_net_error(e)
                if net:
                    sess.close()  # 끊긴 연결을 버리고 새로 맺는다
                if attempt + 1 >= (FETCH_TRIES if net else 3):
                    break
                time.sleep(backoff(attempt))
        if last_err is not None:
            raise FetchError(f"{sgg} {ym}: {last_err}", net=is_net_error(last_err))
        out.extend(items)
        if len(out) >= total or not items:
            _MONTH_CACHE[ck] = out
            return out
        page += 1


def fetch_region(key: str, sgg: str, trade_months: list[str], rent_months: list[str]) -> tuple[list[dict], list[dict]]:
    sess = requests.Session()
    trades, rents = [], []
    try:
        for ym in trade_months:
            trades += [t for t in (parse_trade(i, sgg) for i in fetch_month(sess, TRADE_URL, key, sgg, ym)) if t]
        for ym in rent_months:
            rents += [t for t in (parse_rent(i, sgg) for i in fetch_month(sess, RENT_URL, key, sgg, ym)) if t]
    finally:
        sess.close()
    return trades, rents


def portal_up(key: str, sgg: str, ym: str) -> bool:
    """포털에 닿기만 하면 True(오류 응답이어도). 한 줄짜리 요청 하나만 쓴다."""
    try:
        requests.get(TRADE_URL, params={"serviceKey": key, "LAWD_CD": sgg, "DEAL_YMD": ym.replace("-", ""),
                                        "pageNo": 1, "numOfRows": 1}, timeout=TIMEOUT)
        return True
    except Exception:  # noqa: BLE001
        return False


def wait_for_portal(key: str, sgg: str, ym: str) -> bool:
    waited = 0
    while waited < OUTAGE_WAIT:
        time.sleep(PROBE_EVERY)
        waited += PROBE_EVERY
        if portal_up(key, sgg, ym):
            print(f"공공데이터포털 연결 회복 ({waited // 60}분 기다림)")
            return True
        print(f"공공데이터포털 아직 연결 안 됨 ({waited // 60}분째)")
    return False


def collect_regions(key: str, codes: list[str], detail_codes: list[str], trade_months: list[str],
                    rent_months: list[str]) -> tuple[dict[str, tuple[list[dict], list[dict]]], dict[str, Exception]]:
    """지역별로 받는다. 일시 오류로 빠진 지역은 끝에 한 번 더 받고(받은 달은 건너뜀),
    포털이 통째로 멈추면 기다렸다가 이어 받고, 끝내 안 돌아오면 남은 지역을 건너뛴다."""
    got: dict[str, tuple[list[dict], list[dict]]] = {}
    failed: dict[str, Exception] = {}
    stop = None  # 'quota' | 'outage'

    def one(code: str) -> None:
        nonlocal stop
        try:
            t, r = fetch_region(key, code, trade_months, rent_months if code in detail_codes else [])
            got[code] = (t, r)
            failed.pop(code, None)
            print(f"{code}: 매매 {len(t)}건, 전월세 {len(r)}건")
        except QuotaError as e:
            failed[code] = e
            stop = "quota"
            print(f"{code}: 실패 {redact(e, key)} — 하루 호출 한도라 남은 지역은 부르지 않는다", file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            failed[code] = e
            print(f"{code}: 실패 {redact(e, key)}", file=sys.stderr)

    streak = 0
    for i, code in enumerate(codes):
        if stop:
            failed[code] = FetchError("하루 호출 한도 초과(429)로 건너뜀" if stop == "quota" else "공공데이터포털 연결 안 됨으로 건너뜀",
                                      net=stop == "outage")
            continue
        one(code)
        e = failed.get(code)
        streak = streak + 1 if (e is not None and getattr(e, "net", False)) else 0
        if streak >= OUTAGE_REGIONS and not stop:
            print(f"공공데이터포털에 {streak}개 지역 연달아 연결 실패. 최대 {OUTAGE_WAIT // 60}분 기다린다.", file=sys.stderr)
            if wait_for_portal(key, code, trade_months[-1]):
                streak = 0
            else:
                stop = "outage"
                print("공공데이터포털이 돌아오지 않아 남은 지역은 건너뛴다.", file=sys.stderr)
    if failed and stop is None:
        retry = list(failed)
        print(f"실패한 {len(retry)}개 지역을 {RETRY_PAUSE}초 뒤 한 번 더 받는다: {', '.join(retry)}")
        time.sleep(RETRY_PAUSE)
        for code in retry:
            if stop:
                break
            one(code)
    return got, failed


def collect_due(meta: dict | None, now: dt.datetime, hours: float = 18, stale_limit: int = 10) -> tuple[bool, str]:
    """예약 실행에서 전체 수집이 필요한지. 마지막 수집이 오래됐거나 빠진 지역이 많을 때만 부른다(하루 한도 아끼기)."""
    if not meta or meta.get("sample") or not meta.get("generated_at"):
        return True, "실제 수집 기록 없음"
    try:
        last = dt.datetime.fromisoformat(meta["generated_at"])
    except ValueError:
        return True, "갱신 시각을 읽지 못함"
    if last.tzinfo is None:
        last = last.replace(tzinfo=KST)
    age = (now - last).total_seconds() / 3600
    stale = len(meta.get("stale_regions") or [])
    if age >= hours:
        return True, f"마지막 수집 {age:.1f}시간 전"
    if stale >= stale_limit:
        return True, f"지난 수집에서 {stale}개 지역이 빠짐"
    return False, f"마지막 수집 {age:.1f}시간 전, 빠진 지역 {stale}곳 — 다시 받지 않는다"


# ── 행정구역 분할 ────────────────────────────────────────
def dkey(n: str) -> str:
    """법정동·행정동 이름을 같은 열쇠로(apt/map.js dkey와 같은 규칙): 마전동 → 마전, 금호동4가 → 금호."""
    em = re.match(r"^(\S+[읍면])\s", (n or "").strip())
    if em:  # 봉담읍 수영리 → 봉담읍 (경계가 읍·면 단위)
        return em.group(1)
    k = re.sub(r"\d+", "", n or "").replace("제", "")
    k = re.sub(r"(가동|동가|동|가)$", "", k)
    k = re.sub(r"동$", "", k)
    return re.sub(r"(.)본$", r"\1", k)


def geo_dong_keys() -> dict[str, list[str]]:
    """행정동 경계(apt/data/geo/dong.json)에서 시군구별 행정동 열쇠 목록."""
    f = DATA / "geo" / "dong.json"
    out: dict[str, list[str]] = {}
    if not f.exists():
        return out
    for ft in json.loads(f.read_text(encoding="utf-8")).get("features", []):
        pr = ft.get("properties", {})
        out.setdefault(pr.get("sgg", ""), []).append(dkey(str(pr.get("adm_nm", "")).split(" ")[-1]))
    return out


def assign_split(old: list[dict], new: list[dict], cands: list[str], geo: dict[str, list[str]] | None = None) -> tuple[list[dict], int]:
    """옛 시군구 코드로 신고된 거래를 새 시군구로 옮긴다.
    같은 법정동이 새 코드에서 거래된 곳을 먼저 따르고, 없으면 행정동 이름으로 맞춘다.
    어느 쪽으로도 정할 수 없으면 버리고 그 건수를 돌려준다. 새 코드 쪽에 이미 있는 같은 거래는 넣지 않는다."""
    seen = {(t["umd"], t["name"], t["area"], t.get("floor"), t["date"], t["price"]) for t in new}
    by_umd: dict[str, set[str]] = {}
    for t in new:
        if t["sgg"] in cands:
            by_umd.setdefault(t["umd"], set()).add(t["sgg"])
    geo = geo or {}
    out, dropped = [], 0
    for t in old:
        if (t["umd"], t["name"], t["area"], t.get("floor"), t["date"], t["price"]) in seen:
            continue
        hit = by_umd.get(t["umd"], set())
        if len(hit) != 1:
            k = dkey(t["umd"])
            hit = {c for c in cands if k and any(k in g or g in k for g in geo.get(c, []) if g)}
        if len(hit) == 1:
            out.append(dict(t, sgg=next(iter(hit))))
        elif len(cands) == 1:
            out.append(dict(t, sgg=cands[0]))
        else:
            dropped += 1
    return out, dropped


# ── 세대수(공동주택 단지 정보) ─────────────────────────────
def kapt_items(text: str) -> list[dict]:
    """K-apt API 응답(JSON 또는 XML)에서 item 목록을 꺼낸다. 오류 응답이면 RuntimeError."""
    t = text.strip()
    if t.startswith("{"):
        d = json.loads(t)
        body = d.get("response", d)
        code = str(body.get("header", {}).get("resultCode", "00"))
        if code not in OK_CODES:
            raise RuntimeError(f"API 오류 {code}: {body.get('header', {}).get('resultMsg', '')}")
        b = body.get("body", {}) or {}
        items = b.get("items") or b.get("item") or []
        if isinstance(items, dict):
            items = items.get("item", items)
        if isinstance(items, dict):
            items = [items]
        return [i for i in (items or []) if isinstance(i, dict)]
    root = ET.fromstring(t)
    if root.tag == "OpenAPI_ServiceResponse":
        raise RuntimeError("API 게이트웨이 오류: " + (root.findtext(".//returnAuthMsg") or "알 수 없음"))
    code = (root.findtext(".//resultCode") or "00").strip()
    if code not in OK_CODES:
        raise RuntimeError(f"API 오류 {code}: {(root.findtext('.//resultMsg') or '').strip()}")
    found = root.findall(".//items/item") or ([root.find(".//item")] if root.find(".//item") is not None else [])
    if not found and root.find(".//body/item") is not None:
        found = [root.find(".//body/item")]
    return [{c.tag: (c.text or "").strip() for c in i} for i in found]


def kapt_get(sess: requests.Session, url: str, params: dict) -> list[dict]:
    last = None
    for attempt in range(3):
        try:
            r = sess.get(url, params=params, timeout=30)
            r.raise_for_status()
            return kapt_items(r.text)
        except RuntimeError:
            raise
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(str(last))


def kapt_match(c: dict, lst: list[dict]) -> list[str]:
    """실거래 단지(c)에 맞는 K-apt 단지코드. 같은 읍면동에서 이름(공백 무시)이 같거나 서로 포함하면 같은 단지로 본다.
    여럿이 맞으면 이름이 같은 쪽만, 그래도 여럿이면(1·2단지를 합친 단지) 전부 돌려준다."""
    n = norm(c["name"]).replace("아파트", "")
    if not n:
        return []
    same = [x for x in lst if not x.get("umd") or x.get("umd") == c["umd"]]
    exact = [x["code"] for x in same if x["n"] == n]
    if exact:
        return exact
    # 한쪽이 다른 쪽에 들어 있고 길이가 비슷할 때만(‘래미안’ 같은 브랜드 이름만으로는 맞추지 않는다)
    part = [x for x in same if min(len(x["n"]), len(n)) >= 3 and (n in x["n"] or x["n"] in n)
            and min(len(x["n"]), len(n)) / max(len(x["n"]), len(n)) >= 0.6]
    return [x["code"] for x in part]


# 이름 앞에 붙는 지역 이름(‘수지현대’↔‘현대’). 읍면동 이름은 목록에서 따로 뽑아 더한다.
KAPT_PLACE_WORDS = ("서울", "수지", "용인", "기흥", "강동", "성동", "마포", "동작", "용산", "강남", "서초", "송파",
                    "분당", "판교", "과천", "광명", "하남", "위례", "목동", "신정", "고덕", "상도", "이수", "흑석")
KAPT_ROMAN = (("i-park", "아이파크"), ("ipark", "아이파크"), ("e-편한세상", "e편한세상"), ("이편한세상", "e편한세상"),
              ("sk뷰", "sk view"), ("lg", ""), ("엘지", ""), ("더샾", "더샵"))


def kapt_canon(name: str, places: set[str]) -> str:
    """느슨하게 맞출 때 쓰는 이름: 소문자, 괄호·‘아파트’·‘마을 이름’·앞의 지역 이름을 뗀다."""
    n = norm(name).lower()
    n = re.sub(r"\((제?\d+차(\d+단지)?|\d+단지)\)", r"\1", n)  # ‘대림(2차)’의 차수는 이름으로 남긴다
    n = re.sub(r"\(.*?\)", "", n)
    for a, b in KAPT_ROMAN:
        n = n.replace(a, norm(b))
    n = n.replace("아파트", "")
    n = re.sub(r"^[가-힣]{1,4}마을", "", n)
    changed = True
    while changed:
        changed = False
        for p in sorted(places, key=len, reverse=True):
            if n.startswith(p) and len(n) - len(p) >= 2:
                n, changed = n[len(p):], True
                break
    return n


def kapt_places(lst: list[dict]) -> set[str]:
    out = set(KAPT_PLACE_WORDS)
    for x in lst:
        u = re.sub(r"\d+가$", "", x.get("umd") or "")
        u = re.sub(r"(\d*동|읍|면|리)$", "", u)
        if len(u) >= 2:
            out.add(u)
    return out


def kapt_match_loose(c: dict, lst: list[dict]) -> list[str]:
    """kapt_match가 못 맞춘 단지만: 같은 읍면동에서 지역 이름·괄호·로마자 표기를 걷어 낸 이름이 같은 단지가
    하나뿐일 때 맞춘다(‘1차’만 다른 것도 하나뿐이면 맞춘다). 임대 단지는 거래 이름에 ‘임대’가 있을 때만."""
    places = kapt_places(lst)
    n = kapt_canon(c["name"], places)
    if len(n) < 2:
        return []
    same = [x for x in lst if x.get("umd") == c["umd"] and ("임대" in c["name"] or "임대" not in x["n"])]
    canon = [(x["code"], kapt_canon(x["n"], places)) for x in same]
    hit = [k for k, m in canon if m == n]
    if not hit:
        hit = [k for k, m in canon if re.sub(r"(제?1차|1단지)$", "", m) == re.sub(r"(제?1차|1단지)$", "", n)]
    return hit if len(hit) == 1 else []


KAPT_MAX_NEW = 3000      # 한 번 실행에 새로 부를 단지 기본 정보 수(일일 호출 한도와 실행 시간 안에 머문다)
KAPT_MAX_SEC = 15 * 60   # 단지 기본 정보 조회에 쓰는 최대 시간
KAPT_EMPTY_STOP = 20     # 빈 응답이 이만큼 이어지면 한도에 닿은 것으로 보고 멈춘다
KAPT_PAUSE = 0.2         # 기본 정보 호출 사이 쉬는 시간(초)
KAPT_BACKOFF = 120       # 빈 응답이 오면 연결을 새로 열고 이만큼 쉰 뒤 한 번 더 부른다


def attach_households(key: str, complexes: list[dict], warnings: list[str],
                      max_new: int = KAPT_MAX_NEW, max_sec: float = KAPT_MAX_SEC, pause: float = KAPT_PAUSE,
                      backoff: float = KAPT_BACKOFF) -> None:
    """단지에 세대수(hh)를 붙인다. 단지코드별 세대수는 apt/data/kapt.json에 모아 두고 새 단지만 부른다.
    거래가 많은 단지부터 부르고, 호출 수·시간 한도에 닿거나 빈 응답이 이어지면 멈춘다(나머지는 다음 실행에서 채운다).
    빈 응답은 저장하지 않아 다음 실행에서 다시 부른다. 시군구별 단지 목록도 저장해 목록 API가 막혀도 다시 맞춘다."""
    cache = json.loads(KAPT.read_text(encoding="utf-8")) if KAPT.exists() else {}
    # 예전에 빈 응답을 그대로 저장한 항목은 지우고 다시 부른다.
    info = {k: v for k, v in cache.get("info", {}).items() if v.get("hh") or v.get("dong") or v.get("used")}
    cache["info"] = info
    sess = requests.Session()
    lists: dict[str, list[dict]] = {}
    try:
        for sgg in sorted({c["sgg"] for c in complexes}):
            rows, page = [], 1
            while True:
                got = kapt_get(sess, KAPT_LIST_URL, {"serviceKey": key, "sigunguCode": sgg, "pageNo": page, "numOfRows": 1000, "_type": "json"})
                rows += got
                if len(got) < 1000:
                    break
                page += 1
            lists[sgg] = [{"code": r.get("kaptCode", ""), "n": norm(r.get("kaptName", "")).replace("아파트", ""),
                           "umd": (r.get("as3") or "").strip()} for r in rows if r.get("kaptCode")]
        cache["lists"] = {sgg: [[x["code"], x["n"], x["umd"]] for x in v] for sgg, v in lists.items()}
    except Exception as e:  # noqa: BLE001
        status = getattr(getattr(e, "response", None), "status_code", None)
        if status in (401, 403):
            warnings.append("세대수: 공동주택 단지 목록 API 사용 승인이 아직 없어 세대수는 지난 값만 쓴다")
        else:
            warnings.append(f"세대수: 단지 목록을 받지 못해 지난 값만 쓴다 ({short_reason(e)})")
            print(f"세대수 단지 목록 오류: {redact(e, key)}", file=sys.stderr)
        lists = {sgg: [{"code": x[0], "n": x[1], "umd": x[2]} for x in v] for sgg, v in cache.get("lists", {}).items()}
    calls, failed, empty, t0, capped, waited = 0, 0, 0, time.monotonic(), False, False
    conn = [sess]

    def basis(k: str) -> dict:
        it = kapt_get(conn[0], KAPT_INFO_URL, {"serviceKey": key, "kaptCode": k, "_type": "json"})
        d = it[0] if it else {}
        return {"hh": to_int(d.get("kaptdaCnt")) or to_int(d.get("hoCnt")), "dong": to_int(d.get("kaptDongCnt")),
                "used": (d.get("kaptUsedate") or "")[:8]}
    order = sorted(complexes, key=lambda c: -sum(z.get("n24", 0) for z in c.get("sizes", [])))
    for c in order:
        loose = c["id"] in cache.get("loose", [])
        if lists:
            lst = lists.get(c["sgg"], [])
            codes = kapt_match(c, lst)
            loose = not codes
            if loose:
                codes = kapt_match_loose(c, lst)
            cache.setdefault("match", {})[c["id"]] = codes
            loose_ids = set(cache.get("loose", []))
            (loose_ids.add if loose and codes else loose_ids.discard)(c["id"])
            cache["loose"] = sorted(loose_ids)
        else:
            codes = cache.get("match", {}).get(c["id"], [])
        hh = 0
        for k in codes:
            if k not in info and failed < 5 and empty < KAPT_EMPTY_STOP and not capped:
                if calls >= max_new or time.monotonic() - t0 > max_sec:
                    capped = True
                    warnings.append(f"세대수: 이번 실행에서는 {calls}건까지만 새로 불렀다. 나머지 단지는 다음 실행에서 채운다")
                    continue
                try:
                    if calls and pause:
                        time.sleep(pause)
                    row = basis(k)
                    calls += 1
                    ok = bool(row["hh"] or row["dong"] or row["used"])
                    if not ok and not waited and backoff:
                        # 성공 뒤 처음 빈 응답이면 연결을 새로 열어 바로 한 번, 그래도 비면 쉬었다가 한 번 더 부른다.
                        # 그래서 오면 호출 간격을 늘린다. (한 연결에서 36건쯤 부르면 빈 응답만 오는 것을 봤다)
                        waited = True
                        for wait in (0, backoff):
                            conn[0] = requests.Session()
                            if wait:
                                time.sleep(wait)
                            row = basis(k)
                            calls += 1
                            ok = bool(row["hh"] or row["dong"] or row["used"])
                            if ok:
                                break
                        if ok:
                            pause = max(pause, 1.0)
                    if ok:
                        info[k] = row
                        empty, waited = 0, False
                    else:
                        empty += 1
                        if empty == KAPT_EMPTY_STOP:
                            warnings.append(f"세대수: 단지 기본 정보가 {empty}번 이어서 빈 응답이라 멈췄다. "
                                            "하루 호출 한도에 닿았을 수 있어 나머지는 다음 실행에서 채운다")
                except Exception as e:  # noqa: BLE001
                    failed += 1
                    if failed == 5:
                        warnings.append(f"세대수: 단지 기본 정보 조회가 계속 실패해 멈췄다 ({short_reason(e)})")
                        print(f"세대수 기본 정보 오류: {redact(e, key)}", file=sys.stderr)
            got = info.get(k) or {}
            if loose and (got.get("used") or "")[:4].isdigit() and c.get("built") and abs(int(got["used"][:4]) - int(c["built"])) > 2:
                continue  # 느슨하게 맞춘 단지는 준공 연도가 3년 넘게 다르면 다른 단지로 본다
            hh += got.get("hh") or 0
        if hh:
            c["hh"] = hh
    KAPT.write_text(json.dumps(cache, ensure_ascii=False, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    print(f"세대수: {sum(1 for c in complexes if c.get('hh'))}/{len(complexes)}개 단지, 새로 부른 기본 정보 {calls}건"
          f"(빈 응답 {empty}건), 단지코드가 맞은 단지 {sum(1 for c in complexes if cache.get('match', {}).get(c['id']))}개")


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
    show_n = cfg.get("show_months", cfg.get("trade_months", 24))
    all_months = months_back(end_ym, show_n)
    # 거래량(n12·전년 대비)은 신고 기한(계약 후 30일)이 지난 달까지만 센다. 이번 달·지난달은 아직 덜 신고돼서
    # 그대로 넣으면 최근 12개월이 실제보다 적고, 다 신고된 작년과 비교해 전년 대비가 과하게 떨어져 보인다.
    vol_end = ym_add(end_ym, -cfg.get("volume_lag", 2))
    last12 = set(months_back(vol_end, 12))
    prev12 = set(months_back(ym_add(vol_end, -12), 12))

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
    rent_m: dict[tuple[str, int], dict[str, list[int]]] = {}  # 전세 월별(추이 그래프)
    for r in rents:
        if r["monthly"] != 0:  # 전세만(월세 낀 계약 제외)
            continue
        k2 = (cid(r["sgg"], r["umd"], r["name"]), int(r["area"]))
        if r["date"][:7] in recent:
            rent_by.setdefault(k2, []).append(r["deposit"])
        rent_m.setdefault(k2, {}).setdefault(r["date"][:7], []).append(r["deposit"])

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
            "j": [median(rent_m.get((k, area), {}).get(ym, [])) for ym in all_months],
            "jt": [len(rent_m.get((k, area), {}).get(ym, [])) for ym in all_months],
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
    jp_by: dict[tuple[str, str], list[int]] = {}
    for r in rents:
        if r["monthly"] == 0:
            jp_by.setdefault((r["sgg"], r["date"][:7]), []).append(round(r["deposit"] / r["area"] * PYEONG))
    regions = []
    for code in region_codes:
        rt = [t for t in trades if t["sgg"] == code]
        monthly = []
        for ym in all_months:
            ms = [t for t in rt if t["date"][:7] == ym]
            live = [ppp(t) for t in ms if not t["cancel"] and not t.get("direct")]
            monthly.append({"ym": ym, "n": sum(not t["cancel"] for t in ms), "cancel": sum(t["cancel"] for t in ms),
                            "ppp": median([round(v) for v in live])})
        n12 = sum(not t["cancel"] and t["date"][:7] in last12 for t in rt)
        p12 = sum(not t["cancel"] and t["date"][:7] in prev12 for t in rt)
        c12 = sum(t["cancel"] and t["date"][:7] in last12 for t in rt)
        nh, nr = newhigh.get(code, [0, 0])
        rec_ppp = [round(ppp(t)) for t in rt if not t["cancel"] and not t.get("direct") and t["date"][:7] in recent]
        old_ppp = [round(ppp(t)) for t in rt if not t["cancel"] and not t.get("direct") and t["date"][:7] in set(months_back(ym_add(end_ym, -12), med_n))]
        p6, p6_old = median(rec_ppp), median(old_ppp)
        if code in detail:  # 전세 평당가 중위(월세 낀 계약 제외)
            for row in monthly:
                row["jp"] = median(jp_by.get((code, row["ym"]), []))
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
    return {"complexes": complexes, "regions": regions, "dongs": dongs, "benchmarks": bench, "months": all_months,
            "vol_window": [min(last12), vol_end]}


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
DETAIL_KEYS = ("m", "t", "j", "jt")  # 평형별 월별 값(매매 중위·건수, 전세 중위·건수). 지역별 파일에만 둔다


def cx_change(c: dict) -> list:
    """최근 6개월과 그 전 6개월의 ㎡당 실거래가 비교 [변화율, 최근 건수, 이전 건수]. 지도 점 색에 쓴다(map.js cxChange와 같은 식)."""
    total = weight = 0.0
    rn = pn = 0
    for z in c["sizes"]:
        n = len(z["m"])

        def win(lo: int, hi: int) -> tuple[float | None, int]:
            rows = [(z["m"][i] / z["area"], z["t"][i]) for i in range(max(0, lo), hi) if z["m"][i] and z["t"][i]]
            k = sum(x[1] for x in rows)
            return (sum(p * q for p, q in rows) / k if k else None), k
        (r, rk), (p, pk) = win(n - 6, n), win(n - 12, n - 6)
        rn, pn = rn + rk, pn + pk
        if r and p:
            total += (r / p - 1) * min(rk, pk)
            weight += min(rk, pk)
    return [round(total / weight, 4) if rn >= 3 and pn >= 3 and weight else None, rn, pn]


def write_market(market: dict) -> None:
    """첫 화면용 market.json에는 요약만 두고, 월별 값과 최근 거래는 cx/<시군구>.json으로 나눠 필요할 때 받게 한다."""
    folder = OUT.parent / "cx"
    folder.mkdir(exist_ok=True)
    by: dict[str, dict] = {}
    lite = []
    for c in market["complexes"]:
        by.setdefault(c["sgg"], {})[c["id"]] = {"recent": c.get("recent", []),
                                               "z": {str(z["area"]): [z[k] for k in DETAIL_KEYS] for z in c["sizes"]}}
        lite.append({**{k: v for k, v in c.items() if k != "recent"}, "chg": cx_change(c),
                     "sizes": [{k: v for k, v in z.items() if k not in DETAIL_KEYS} for z in c["sizes"]]})
    for sgg, cx in by.items():
        (folder / f"{sgg}.json").write_text(json.dumps({"cx": cx}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    for old in folder.glob("*.json"):
        if old.stem not in by:
            old.unlink()
    OUT.write_text(json.dumps({**market, "complexes": lite}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def load_existing() -> dict | None:
    """지난 market.json. 나눠 둔 지역별 상세를 다시 붙여 돌려준다(나누기 전 형식도 읽는다)."""
    try:
        market = json.loads(OUT.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    parts: dict[str, dict] = {}
    for c in market.get("complexes", []):
        if all("m" in z for z in c["sizes"]):
            continue
        if c["sgg"] not in parts:
            p = OUT.parent / "cx" / f"{c['sgg']}.json"
            parts[c["sgg"]] = json.loads(p.read_text(encoding="utf-8"))["cx"] if p.exists() else {}
        d = parts[c["sgg"]].get(c["id"], {})
        c.pop("chg", None)
        c["recent"] = d.get("recent", [])
        n = len(market.get("months", []))
        for z in c["sizes"]:
            z.update(zip(DETAIL_KEYS, d.get("z", {}).get(str(z["area"])) or [[None] * n, [0] * n, [None] * n, [0] * n]))
    return market


def josa(word: str, with_final: str, without: str) -> str:
    """받침이 있으면 with_final, 없으면 without을 붙인다 (의왕시는, 가평군은)."""
    last = ord(word[-1]) if word else 0
    return word + (with_final if 0xAC00 <= last <= 0xD7A3 and (last - 0xAC00) % 28 else without)


def name_list(codes: list[str], names: dict[str, str]) -> str:
    got = [names.get(c, c) for c in codes]
    return "·".join(got) if len(got) <= 3 else "·".join(got[:3]) + f" 등 {len(got)}곳"


def compact_warnings(ws: list[str], names: dict[str, str] | None = None) -> list[str]:
    """시군구별 수집 실패 경고를 지역 이름으로 묶는다. 예외 원문은 싣지 않는다(실행 기록에만 남는다)."""
    names = names or {}
    fail = re.compile(r"^(\d{5}) 수집 실패, 지난 데이터 유지: (.*)$", re.S)
    limited, other, rest, old = [], [], [], False
    for w in ws:
        m = fail.match(w)
        if m:
            hit_limit = "429" in m.group(2) or "Too Many Requests" in m.group(2)
            (limited if hit_limit else other).append(m.group(1))
        elif re.match(r"^\d{5}\(옛 코드\) 수집 실패", w):
            old = True
        else:
            rest.append(w)
    out = []
    if limited:
        out.append("하루 호출 한도에 걸려 " + josa(name_list(limited, names), "은", "는") + " 이전 값을 표시합니다. 다음 날 다시 받습니다.")
    if other:
        out.append(josa(name_list(other, names), "은", "는") + " 새 데이터를 받지 못해 이전 값을 표시합니다.")
    if old:
        out.append("행정구역이 나뉘기 전 거래 일부를 받지 못했습니다.")
    return out + rest


def region_names(cfg: dict) -> dict[str, str]:
    return {r["code"]: r["name"] for r in cfg.get("map_regions", []) + cfg.get("regions", [])}


def pct_ko(v: float) -> str:
    r = round(v * 100, 1)
    return ("▲ +" if r > 0 else "▼ \u2212" if r < 0 else "") + f"{abs(r):.1f}%"


def home_card(market: dict) -> dict | None:
    """홈 카드의 결론 한 문장, 핵심 숫자 2개, 직전 달 대비 변화 1개. 갱신하지 못한 지역은 합계에서 뺀다.
    신고 기한이 30일이라 이번 달과 지난달은 아직 덜 모였다. 월 비교는 그 앞 두 달로 한다."""
    stale = set(market["meta"].get("stale_regions", []))
    rs = [r for r in market.get("regions", []) if r["code"] not in stale and r.get("n12") and r.get("prev12")]
    end = market["meta"].get("end_ym")
    if not rs or not end:
        return None
    n12, prev = sum(r["n12"] for r in rs), sum(r["prev12"] for r in rs)
    d = n12 / prev - 1
    move = "비슷하다" if abs(d) < 0.01 else f"{abs(d) * 100:.0f}% {'늘었다' if d > 0 else '줄었다'}"
    yoy = [r["ppp_yoy"] for r in rs if r.get("ppp_yoy") is not None]
    up = sum(v > 0 for v in yoy)
    card = {"headline": f"수도권 아파트 거래는 최근 12개월 동안 그 전 12개월보다 {move}" if abs(d) >= 0.01
            else "수도권 아파트 거래는 최근 12개월 동안 그 전 12개월과 비슷하다",
            "facts": [{"label": "12개월 거래", "value": f"{n12:,}건 ({pct_ko(d)})"},
                      {"label": "1년 새 평당가가 오른 곳", "value": f"{up}/{len(yoy)} 지역"}], "change": None}
    a, b = months_back(end, 4)[:2]
    by = {ym: sum(m["n"] for r in rs for m in r.get("monthly", []) if m["ym"] == ym) for ym in (a, b)}
    if by[a] and by[b]:
        card["change"] = f"{int(b[5:])}월 거래 {by[b]:,}건, {int(a[5:])}월보다 {pct_ko(by[b] / by[a] - 1)}"
    return card


def write_meta(market: dict) -> dict:
    """홈 카드용 작은 파일. 큰 market.json을 받지 않고도 갱신 시각을 보여 준다."""
    m = market["meta"]
    meta = {"generated_at": m.get("generated_at"), "sample": bool(m.get("sample")), "end_ym": m.get("end_ym"),
            "stale_regions": m.get("stale_regions", []), "regions": len(market.get("regions", [])),
            "complexes": len(market.get("complexes", [])), "card": home_card(market)}
    (OUT.parent / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return meta


def households_only() -> int:
    """세대수만 더 채운다. 실거래 API 호출 없이 단지 기본 정보 API만 부른다."""
    key = service_key()
    prev = load_existing()
    if not key or not prev or prev.get("meta", {}).get("sample"):
        print("키나 실제 market.json이 없어 세대수를 채우지 않는다.")
        return 0
    warnings: list[str] = []
    attach_households(key, prev["complexes"], warnings)
    meta = prev.setdefault("meta", {})
    meta["warnings"] = compact_warnings([w for w in meta.get("warnings", []) if not w.startswith("세대수:")]
                                        + [redact(w, key) for w in warnings])
    write_market(prev)
    write_meta(prev)
    return 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", action="store_true", help="예시(가짜) 데이터로 market.json 생성")
    ap.add_argument("--end", help="마지막 계약월 YYYY-MM (기본: 이번 달)")
    ap.add_argument("--households-only", action="store_true",
                    help="실거래는 다시 받지 않고 지금 market.json에 세대수만 더 채운다(국토부 실거래 API를 부르지 않는다)")
    ap.add_argument("--check-due", action="store_true",
                    help="API를 부르지 않고 전체 수집이 필요한지만 본다(예약 실행용). GITHUB_OUTPUT에 run=true/false를 쓴다")
    a = ap.parse_args(argv)
    if a.check_due:
        mp = DATA / "meta.json"
        meta = json.loads(mp.read_text(encoding="utf-8")) if mp.exists() else None
        due, why = collect_due(meta, dt.datetime.now(KST))
        print(("수집함: " if due else "건너뜀: ") + why)
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
                f.write(f"run={'true' if due else 'false'}\n")
        return 0
    if a.households_only:
        return households_only()

    cfg = json.loads((DATA / "config.json").read_text(encoding="utf-8"))
    missing = [r["code"] for r in cfg["regions"] if r["code"] not in json.loads((DATA / "policy.json").read_text(encoding="utf-8"))["regions"]]
    if missing:
        print(f"정책 표(policy.json)에 없는 지역: {', '.join(missing)}. 대출 규칙을 모르므로 수집하지 않는다.", file=sys.stderr)
        return 1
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
        got, failed = collect_regions(key, codes, detail_codes, trade_months, rent_months)
        trades, rents, ok_codes, stale = [], [], [], []
        for code in codes:
            if code in got:
                trades += got[code][0]
                rents += got[code][1]
                ok_codes.append(code)
            else:
                stale.append(code)
                warnings.append(f"{code} 수집 실패, 지난 데이터 유지: {failed.get(code)}")
        if not ok_codes:
            print("모든 지역 수집 실패. 기존 파일을 바꾸지 않는다.", file=sys.stderr)
            return 1
        # 나뉜 행정구역: 옛 코드로 신고된 거래(분할 전 몇 달)를 새 시군구로 옮긴다.
        split = {k: v for k, v in cfg.get("lawd_split", {}).items() if not k.startswith("_")}
        geo = geo_dong_keys() if split else {}
        for oldc, cands in split.items():
            cands = [c for c in cands if c in ok_codes]
            if not cands:
                continue
            try:
                ot, _ = fetch_region(key, oldc, trade_months, [])
            except Exception as e:  # noqa: BLE001
                warnings.append(f"{oldc}(옛 코드) 수집 실패: {e}")
                print(f"{oldc}(옛 코드): 실패 {redact(e, key)}", file=sys.stderr)
                continue
            moved, dropped = assign_split(ot, [t for t in trades if t["sgg"] in cands], cands, geo)
            trades += moved
            print(f"{oldc}(옛 코드): {len(ot)}건 중 {len(moved)}건을 {','.join(cands)}로 옮김, {dropped}건 버림")
            if dropped:
                warnings.append(f"행정구역이 나뉘기 전 거래 {dropped}건은 새 시군구를 정하지 못해 뺐습니다.")

    agg = aggregate(trades, rents, end_ym, cfg, ok_codes, [c for c in ok_codes if c in detail_codes])
    prev = load_existing()
    if stale and prev and not prev.get("meta", {}).get("sample"):
        agg["complexes"] += [c for c in prev.get("complexes", []) if c["sgg"] in stale]
        agg["regions"] += [r for r in prev.get("regions", []) if r["code"] in stale]
        agg["dongs"] += [d for d in prev.get("dongs", []) if d["sgg"] in stale]
        for label, k in prev.get("benchmarks", {}).items():
            if label not in agg["benchmarks"] and k.split("|")[0] in stale:
                agg["benchmarks"][label] = k
    if not a.sample:
        attach_households(key, agg["complexes"], warnings)
    names = region_names(cfg)
    for r in agg["regions"]:
        r["name"] = names.get(r["code"], r["code"])
    agg["regions"].sort(key=lambda r: codes.index(r["code"]) if r["code"] in codes else 99)
    for b in cfg.get("benchmarks", []):
        if b["label"] not in agg["benchmarks"] and b["sgg"] not in stale:
            warnings.append(f"기준 단지 '{b['label']}'를 실거래 자료에서 찾지 못함 (config.json의 match 확인)")

    market = {
        "meta": {"generated_at": now.isoformat(timespec="minutes"), "sample": a.sample, "end_ym": end_ym,
                 "trade_from": trade_months[0], "rent_from": rent_months[0], "median_months": cfg.get("median_months", 6),
                 "stale_regions": stale, "warnings": compact_warnings([redact(w, None if a.sample else key) for w in warnings], region_names(cfg)),
                 "source": "예시 데이터(실제 시세 아님)" if a.sample else "국토교통부 아파트 매매·전월세 실거래 API"},
        **agg,
    }
    write_market(market)
    write_meta(market)
    print(f"market.json: 단지 {len(market['complexes'])}개, 경고 {len(warnings)}건")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

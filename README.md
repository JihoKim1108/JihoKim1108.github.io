# jihokim1108.github.io

두 주간 리서치 프로젝트의 홈페이지와 아파트 급지 비교 페이지.

- 미국: [us-market-council](https://github.com/JihoKim1108/us-market-council) → https://jihokim1108.github.io/us-market-council/
- 한국: [kr-analyst-weekly](https://github.com/JihoKim1108/kr-analyst-weekly) → https://jihokim1108.github.io/kr-analyst-weekly/
- 부동산: 이 저장소의 `apt/` → https://jihokim1108.github.io/apt/

미국·한국은 자기 저장소의 GitHub Actions로 따로 배포된다. 이 저장소는 루트(`/`)의 정적 `index.html`과 `apt/` 페이지를 담는다.

## 아파트 급지 비교 (`apt/`)

한계 시세(평수를 줄여서라도 상급지로 갈 수 있는 금액)와 같은 현금으로 갈 수 있는 가장 좋은 곳, 2년 실거주 갈아타기 시나리오를 계산한다.

| 파일 | 내용 | 누가 고치나 |
|---|---|---|
| `apt/data/market.json` | 단지·평형별 6개월 중위 시세, 거래량, 전세 중위(첫 화면에 필요한 요약) | `scripts/apt_collect.py`가 매일 생성 |
| `apt/data/cx/<시군구>.json` | 단지 월별 중위·건수와 최근 거래. 그래프나 단지 패널을 열 때 그 지역만 받는다 | 위와 같음 |
| `apt/data/config.json` | 단지까지 집계할 지역(`regions`), 수도권 지도에 지표를 낼 지역(`map_regions`, LAWD_CD), 기준 단지 5곳 | 직접 |
| `apt/data/meta.json` | 갱신 시각과 홈 카드의 결론·숫자(작은 파일) | `scripts/apt_collect.py`가 매일 생성 |
| `apt/data/policy.json` | 지역별 토허·조정·투기과열, 대출 규칙, 일시적 2주택 처분 기한, 출처 URL과 확인일 | 정책 발표 때 직접. 토허 만료 30일 전부터 페이지에 자동으로 경고가 뜬다 |
| `apt/calc.js` | 대출 한도, 취득세, 중개보수, 필요 현금, 한계 시세, 시나리오 | |
| `apt/search.js` | 단지 검색(부분 일치, 못 찾은 이유), 미입력과 0원 구분, 금액 표기 | |
| `apt/app.js`, `apt/apt.css` | 화면. 순서는 내 조건 → 결과 → 갈 수 있는 곳 → 시나리오 → 지도 → 단지·지역 → 정책 | |
| `apt/map.js` | 수도권 급지 지도(지역·단지를 누르면 평당가·실거래가·거래량 추이) | |
| `apt/data/geo/` | 시군구·시도·행정동 경계(통계청 SGIS, vuski/admdongkor 가공, CC BY 4.0). 출처와 다시 만드는 법은 `SOURCE.md` | 경계가 바뀔 때 직접 |
| `apt/vendor/leaflet/` | Leaflet 1.9.4(BSD-2). 배경 지도 타일 없이 경계만 그린다 | |
| `src/apt.template.html` | 페이지 원본 → `python3 scripts/build_hub.py` → `apt/index.html` | |

- 데이터: `.github/workflows/apt-data.yml`이 매일 국토교통부 매매·전월세 실거래 API로 수집해 `market.json`을 커밋한다. 시크릿 `MOLIT_SERVICE_KEY`(공공데이터포털 인증키)가 필요하다. 끊긴 요청은 간격을 늘려 가며 다시 부르고, 그래도 빠진 지역은 끝에 한 번 더 받는다(이미 받은 달은 다시 부르지 않음). 공공데이터포털이 통째로 연결되지 않으면 최대 1시간 기다렸다가 멈추고, 21:00 KST 예비 실행이 그날 수집이 실패했을 때만 다시 받는다. 그래도 실패한 지역은 지난 데이터를 쓴다. 한계 시세 계산에 쓰는 지역이면 경고 상자로, 아니면 갱신 시각 옆에 작게 지역 이름을 적는다. 오류 원문은 실행 기록에만 남긴다.
- 지도: `map_regions`의 시군구는 거래량·3.3㎡당 중위가 추이만, `regions`의 시군구는 단지별 시세까지 보여준다. 단지 점은 동 중심 근처에 놓으며 정확한 위치가 아니다. 지역을 늘릴수록 API 호출이 늘어(지역당 월 1회 이상) 수집이 오래 걸린다.
- 예시 데이터: `python3 scripts/apt_collect.py --sample`. 화면 확인용 가짜 숫자이며 페이지에 '예시 데이터' 알림이 뜬다.
- 테스트: `python3 -m pytest tests/test_apt_collect.py`, `node --test tests/apt_calc.test.mjs`

## 디자인 시스템 (research-ui v2)

홈과 `/apt/`는 [`assets/research-ui/v2/`](assets/research-ui/v2/README.md)를 쓴다. 미국·한국 리포도 v2를 `vendor/research-ui/v2/`에 복사해 쓴다. [`v1/`](assets/research-ui/v1/README.md)은 과거 회차 보존용이다.

- 이 페이지: `src/index.template.html`·`src/apt.template.html` + `assets/research-ui/v2/partials/` → `python3 scripts/build_hub.py` → `index.html`
- 자산을 고친 뒤: `python3 scripts/build_manifest.py v2`(해시 갱신). 미국·한국 리포의 `vendor/research-ui/v2/`에 그대로 복사 → 각 리포 `scripts/check_ui_sync.py`로 확인
- 헤더·푸터 구조 비교: `python3 scripts/compare_shell.py [--ui v1] <파일 또는 URL> ...` — 각 페이지의 헤더 전체와 푸터 골격이 `partials`(기본 v2, 미국·한국 페이지는 `--ui v1`)와 같은지 본다(미국·한국 리포의 사이트 검사도 같은 비교를 한다)
- 동작 테스트(Playwright, v1 fixture 기준): `<playwright가 있는 python> -m pytest tests/` — 테마 전환, 각주 팝오버, 목차, 요약 복사, 최신 회차 카드(정상·실패 주입·JS 비활성)

## 한계 시세 규칙

상수는 `apt/calc.js`의 `LIMIT` 한 곳에 있다.

- 단지 급지: 40~135㎡ 평형별 6개월 중위가를 84㎡로 환산하고 거래 수로 가중한 중앙값을 급지 식에 넣는다. 6개월 거래가 3건 미만이면 동 급지를 쓰고 "단지 거래 부족"으로 표시한다.
- 상급지 후보: 단지 급지가 0.2 이상 높고 동 급지도 더 높은 곳. 거래 수와 평당가 필터는 그대로 적용한다.
- 한계 시세: 상급지 후보 가운데 급지 차이가 0.5 이하인 가까운 상급지(`nearGap`)의 가격을 싼 순으로 세운 하위 25% 값. 먼 상급지를 섞으면 분석 지역을 넓힐 때마다 값이 오르므로 뺀다. 갈 수 있는 곳 목록에는 먼 상급지도 남긴다. 가까운 상급지가 8곳 미만이면 내지 않고 목록만 보여준다. 최저가 단지는 참고로만 적는다.
- 단지 급지는 가격으로 정하므로 입지 점수가 아니다. 작은 평형은 ㎡당 가격이 높아 급지가 좋게 나올 수 있다.
- `tests/fixtures/market-2026-12-23.json`은 2026-12-23 갱신 자료를 고정한 것이고, 세 단지의 결과를 테스트가 지킨다.

## 지역을 추가할 때

`apt/data/config.json`의 `regions`와 `apt/data/policy.json`의 `regions`에 같은 코드를 함께 넣는다. 둘이 다르면 테스트가 실패하고 수집도 시작하지 않는다. 정책이 없는 지역을 비규제로 계산하면 대출이 부풀려지기 때문이다.

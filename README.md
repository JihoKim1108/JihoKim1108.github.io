# jihokim1108.github.io

"투자 노트" 랜딩페이지와 공통 디자인(research-ui) 원본. https://jihokim1108.github.io/

서로 다른 프로젝트 세 개를 카드로 모아 보여준다. 각 프로젝트는 자기 레포의 GitHub Actions로 따로 배포된다.

| 프로젝트 | 레포 | 주소 | 카드가 읽는 파일 |
|---|---|---|---|
| 미국 증시 | [us-market-council](https://github.com/JihoKim1108/us-market-council) | https://jihokim1108.github.io/us-market-council/ | `latest.json` |
| 한국 증시 | [kr-analyst-weekly](https://github.com/JihoKim1108/kr-analyst-weekly) | https://jihokim1108.github.io/kr-analyst-weekly/ | `latest.json` |
| 아파트 | [apt](https://github.com/JihoKim1108/apt) | https://jihokim1108.github.io/apt/ | `data/meta.json` |

아파트는 2026-12-27까지 이 레포의 `apt/`에 있었다. 그 전 기록은 이 레포의 커밋에도 남아 있다.

## 고치는 법

- 페이지: `src/index.template.html` + `assets/research-ui/v2/partials/` → `python3 scripts/build_hub.py` → `index.html`. main에 push하면 바로 배포된다.
- 포트폴리오(`/portfolio/`, 이번 달 비중과 이유, 내 금액 계산): `src/portfolio.template.html` + `assets/portfolio.js` → 같은 빌드 명령 → `portfolio/index.html`. 목표 비중은 `/kr-analyst-weekly/decision.json`을 읽고, 입력값은 브라우저에만 저장한다.
- 카드 동작: `assets/hub.js`. 불러오기에 실패하면 고정 문구와 직접 링크를 보여준다.
- 테스트(Playwright와 node 필요): `python -m pytest tests/`, `node --test tests/portfolio_calc.test.mjs`

## 공통 디자인 (research-ui v2)

원본은 [`assets/research-ui/v2/`](assets/research-ui/v2/README.md)다. 고친 뒤에는 다음 순서로 한다.

1. `python3 scripts/build_manifest.py v2`(해시 갱신), `python3 scripts/build_hub.py`
2. 폴더째 복사: 미국·한국 레포는 `vendor/research-ui/v2/`, 아파트 레포는 `apt/vendor/research-ui/v2/`
3. 각 레포에서 `python scripts/check_ui_sync.py`

헤더·푸터 구조 비교: `python3 scripts/compare_shell.py <파일 또는 URL> ...`

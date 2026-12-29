# jihokim1108.github.io

랜딩페이지와 공통 디자인 원본만 담는 레포. 자세한 내용은 `README.md`.

## 작업 규칙

- **시작 전에 허락받기.** 무엇을 어떻게 바꿀지 계획을 먼저 보여주고, 사용자가 허락한 뒤에 파일을 고친다. main에 push하거나 배포하는 일도 계획에 적어 함께 허락받는다. 읽기, 조사, 테스트 실행은 그냥 해도 된다.
- 작업 전에 `git pull`로 최신 상태를 받는다. 여러 세션이 같은 레포를 고친다.
- API 키와 토큰 값은 출력하거나 커밋하지 않는다. 시크릿은 사용자가 직접 등록한다.
- 화면 문장은 쉬운 한국어로 쓴다.
- `index.html`과 `portfolio/index.html`은 빌드 결과다. `src/`의 템플릿을 고치고 다시 빌드한다.
- `/portfolio/`는 보유 금액을 브라우저에만 저장한다. 금액을 레포나 서버로 보내는 기능을 넣지 않는다.
- **아파트는 `JihoKim1108/apt`에서 고친다.** 2026-12-27에 옮겼고 이 레포에는 코드가 없다. 홈 카드만 `/apt/data/meta.json`을 읽는다(`assets/hub.js`).
- 이 레포에 `apt/` 폴더를 만들지 않는다. 주소가 `apt` 레포와 겹친다.

## 레포 네 개

| 레포 | 맡는 것 | 주소 |
|---|---|---|
| `jihokim1108.github.io` | 랜딩페이지, 공통 디자인 원본 | https://jihokim1108.github.io/ |
| `us-market-council` | 미국 증시(AI 투자위원회, 매주) | /us-market-council/ |
| `kr-analyst-weekly` | 한국 증시(주간 보고서, 매주) | /kr-analyst-weekly/ |
| `apt` | 아파트(갈아타기 계산기, 매일) | /apt/ |

서로 다른 프로젝트이고 랜딩페이지가 카드로 모아 보여준다. 공통 이름은 "투자 노트"다.

위쪽 메뉴는 네 레포가 같다: 홈 · 포트폴리오(`/portfolio/`, 비중 자료와 성과·지난 비중 화면은 `kr-analyst-weekly`가 만든다) · 투자 분석(한국, 미국. 첫 화면은 주간 보고서) · 부동산. 메뉴를 바꾸려면 `partials/site-header.html`을 고치고 네 레포에 모두 복사한다.

## 명령

- 빌드: `python3 scripts/build_hub.py`
- 테스트(Playwright 필요): `python -m pytest tests/`

## 배포

**main에 push하면 바로 배포된다.**

## 공통 디자인 (research-ui v2)

원본은 `assets/research-ui/v2/`다. 고친 뒤 순서대로 한다.

1. `python3 scripts/build_manifest.py v2`
2. `python3 scripts/build_hub.py`
3. 폴더째 복사: `us-market-council`과 `kr-analyst-weekly`는 `vendor/research-ui/v2/`, `apt`는 `apt/vendor/research-ui/v2/`
4. 각 레포에서 `python scripts/check_ui_sync.py`

# jihokim1108.github.io

두 주간 리서치 프로젝트의 홈페이지.

- 미국: [us-market-council](https://github.com/JihoKim1108/us-market-council) → https://jihokim1108.github.io/us-market-council/
- 한국: [kr-analyst-weekly](https://github.com/JihoKim1108/kr-analyst-weekly) → https://jihokim1108.github.io/kr-analyst-weekly/

각 프로젝트는 자기 저장소의 GitHub Actions로 따로 배포된다. 이 저장소는 루트(`/`)의 정적 `index.html` 한 장만 담는다.

## 디자인 시스템 (research-ui v1)

세 페이지의 공통 디자인 원본은 [`assets/research-ui/v1/`](assets/research-ui/v1/README.md)에 있다.

- 이 페이지: `src/index.template.html` + `assets/research-ui/v1/partials/` → `python3 scripts/build_hub.py` → `index.html`
- 자산을 고친 뒤: `python3 scripts/build_manifest.py`(해시 갱신) → 미국·한국 리포의 `vendor/research-ui/v1/`에 그대로 복사 → 각 리포 `scripts/check_ui_sync.py`로 확인
- 헤더·푸터 구조 비교: `python3 scripts/compare_shell.py <파일 또는 URL> ...` — 각 페이지의 헤더 전체와 푸터 골격이 `partials`와 같은지 본다(미국·한국 리포의 사이트 검사도 같은 비교를 한다)
- 동작 테스트(Playwright): `<playwright가 있는 python> -m pytest tests/` — 테마 전환, 각주 팝오버, 목차, 요약 복사, 최신 회차 카드(정상·실패 주입·JS 비활성)

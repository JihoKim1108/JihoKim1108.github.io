# 행정경계 출처

`dong.json`(행정동: 서울·인천·경기 전체 1,187개), `sgg.json`(수도권 시군구 83개), `sido.json`(서울·인천·경기)은 아래 자료로 만든다.

- 원자료: vuski/admdongkor `ver20261001/HangJeongDong_ver20261001.geojson` (https://github.com/vuski/admdongkor)
  - 2026-10-01 기준. 화성시 4개 구(2026-02-01), 인천 제물포·영종·서해·검단구(2026-07-01), 안양 명학동·병목안동(2026-07-01)이 들어 있다.
  - 원자료보다 늦은 변경(행정안전부 행정동·법정동 변경내역 게시판으로 확인, 2026-12-12 기준): 평택시 고덕동이 2026-10-12 고덕1동·고덕2동으로 나뉘었다. 원자료에 아직 새 경계가 없어 고덕동 한 덩어리로 둔다. 원자료 새 판이 나오면 다시 만든다.
- 가공: `scripts/build_geo.py`. 이웃 동이 함께 쓰는 경계선을 한 번만 단순화(허용 오차 6m)해서 동·시군구·시도 경계가 같은 선을 쓰고 틈이나 겹침이 없다. 시군구·시도는 동을 합쳐 만든다. 섬도 남긴다. 좌표는 소수점 5자리(약 1m).

출처 표기(LICENSE-DATA §3):

> 본 데이터는 통계청 통계지리정보서비스(SGIS, https://sgis.kostat.go.kr)에서 공공누리 제1유형으로 개방한 행정동 경계를 가공한 것이며(가공: vuski/admdongkor, https://github.com/vuski/admdongkor), CC BY 4.0으로 배포됩니다.

다시 만들기:

```
curl -LO https://raw.githubusercontent.com/vuski/admdongkor/master/ver20261001/HangJeongDong_ver20261001.geojson
python3 scripts/build_geo.py HangJeongDong_ver20261001.geojson --tol 6
```

통계청 경계는 통계용으로 다듬은 선이라 도로명주소 지도(juso.go.kr '구역의 도형')의 공식 행정동 경계와 수 m~수십 m 다를 수 있다.

`config.json`의 `map_regions`는 이 경계의 시군구 전체와 같다. 행정구역이 바뀌면 원자료 판을 올리고 `lawd_split`(옛 코드 → 새 코드)도 고친다.

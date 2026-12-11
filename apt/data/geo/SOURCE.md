# 행정경계 출처

`sgg.json`(시군구), `sido.json`(시도), `dong.json`(행정동, 단지 집계 지역만)은 아래 자료를 단순화한 것이다.

- 원자료: vuski/admdongkor `ver20261001/HangJeongDong_ver20261001.geojson` (https://github.com/vuski/admdongkor)
- 가공: mapshaper로 시군구·시도 병합, 꼭짓점 단순화(시군구 4%, 시도 3%, 행정동 25%), 좌표 소수점 축소.

출처 표기(LICENSE-DATA §3):

> 본 데이터는 통계청 통계지리정보서비스(SGIS, https://sgis.kostat.go.kr)에서 공공누리 제1유형으로 개방한 행정동 경계를 가공한 것이며(가공: vuski/admdongkor, https://github.com/vuski/admdongkor), CC BY 4.0으로 배포됩니다.

다시 만들기 (Node, mapshaper):

```
npx mapshaper HangJeongDong_ver20261001.geojson -dissolve sgg copy-fields=sggnm,sidonm,sido -simplify 4% keep-shapes -clean -o sgg.json format=geojson precision=0.0005
npx mapshaper HangJeongDong_ver20261001.geojson -dissolve sido copy-fields=sidonm -simplify 3% keep-shapes -clean -o sido.json format=geojson precision=0.0005
npx mapshaper HangJeongDong_ver20261001.geojson -filter "['11440','11200','11170','11590','11740','41465'].indexOf(sgg)>=0" -filter-fields adm_nm,adm_cd2,sgg -simplify 25% keep-shapes -clean -o dong.json format=geojson precision=0.0001
```

`config.json`의 `regions`를 바꾸면 `dong.json`의 시군구 목록도 같이 바꿔 다시 만든다.

/* 수도권 급지 지도. Leaflet + 통계청 SGIS 행정경계(admdongkor 가공본) + OpenStreetMap 배경 지도.
   배경 지도는 회색으로 옅게 깔고, 급지 색은 곱하기(다크 테마는 스크린)로 겹쳐 도로·지명이 색 아래로 비친다.
   지하철 노선·업무지구·단지 점은 그 위 층에 그대로 그린다.
   app.js가 데이터를 다 불러오면 보내는 "apt:data" 이벤트를 받아 그린다. 값은 전부 textContent로 넣는다. */
(function () {
  "use strict";
  var GEO = "/apt/data/geo/";
  // 수도권 본토 범위(서해 섬은 빼고 맞춘다).
  var CAPITAL = [[36.9, 126.35], [38.3, 127.85]];
  var SHAPE_Z = 14; // 이 확대 단계부터 윤곽이 있는 단지를 점 대신 실제 단지 윤곽으로 그린다
  var C = window.AptCalc;
  var M = { S: null, map: null, sgg: null, dong: null, cx: null, labels: null, metric: "grade", region: {}, sel: null, geo: {}, show: { lines: true, biz: true, fill: true } };

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "text") el.textContent = attrs[k];
      else if (k === "class") el.className = attrs[k];
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  var SVGNS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, kids) {
    var el = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === "text") el.textContent = attrs[k]; else el.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { if (c) el.appendChild(c); });
    return el;
  }
  function $(id) { return document.getElementById(id); }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function won(v) { return v === null || v === undefined || isNaN(v) ? "–" : C.wonText(v); }
  function pct(v, sign) { return v === null || v === undefined ? "–" : (v < 0 ? "−" : sign && v > 0 ? "+" : "") + Math.abs(v * 100).toFixed(1) + "%"; }
  function getGeo(name) { return fetch(GEO + name).then(function (r) { if (!r.ok) throw new Error(name + " " + r.status); return r.json(); }); }

  /* 법정동(실거래 umd)과 행정동(경계) 이름을 같은 열쇠로: 이촌1동·이촌동 → 이촌, 금호4가동·금호동4가 → 금호.
     읍·면의 리(봉담읍 수영리)는 경계가 읍·면 단위라 읍·면으로 묶는다(봉담읍). */
  function dkey(n) { n = String(n || "").trim(); var em = n.match(/^(\S+[읍면])\s/); if (em) return em[1]; return n.replace(/\d+/g, "").replace(/제/g, "").replace(/(가동|동가|동|가)$/, "").replace(/동$/, "").replace(/(.)본$/, "$1"); }
  /* 행정동 이름이 법정동과 전혀 다른 곳: "구코드|행정동 열쇠" → 법정동 열쇠 */
  var DALIAS = { "11560|여의": "여의도", "11200|왕십리도선": "하왕십리", "11200|왕십리": "하왕십리", "11710|위례": "장지",
    "41131|위례": "창곡", "41450|위례": "학암", "41450|미사": "망월", "41117|광교": "이의", "11500|우장산": "화곡", "11500|발산": "내발산", "11680|세곡": "자곡" };
  ["보라매", "청림", "성현", "행운", "낙성대", "청룡", "은천", "중앙", "인헌"].forEach(function (n) { DALIAS["11620|" + n] = "봉천"; });
  ["서원", "신원", "서림", "신사", "신림", "난향", "조원", "대학", "삼성", "미성", "난곡"].forEach(function (n) { DALIAS["11620|" + n] = "신림"; });
  /* 도심(종로구·중구)은 행정동 하나가 이름이 다른 법정동 여럿을 묶는다(종로1·2·3·4가동 = 종로1가…익선동…인의동 등).
     이름 맞춤으로는 거의 다 빈칸이 되어, 서울시 자치구 행정동·법정동 현황(seoul.go.kr)대로 행정동마다 법정동 목록을 둔다.
     법정동 이름 끝의 'N가'가 없으면 같은 이름의 모든 'N가'를 뜻한다(인현동 = 인현동1가·2가). */
  var HMAP = {
    "11110": { "청운효자동": ["청운동", "신교동", "궁정동", "세종로", "효자동", "창성동", "통인동", "누상동", "누하동", "옥인동"],
      "사직동": ["사직동", "체부동", "필운동", "내자동", "통의동", "적선동", "세종로", "도렴동", "당주동", "내수동", "신문로1가", "신문로2가"],
      "삼청동": ["삼청동", "팔판동", "안국동", "소격동", "화동", "사간동", "송현동"],
      "부암동": ["부암동", "홍지동", "신영동"], "평창동": ["평창동", "구기동"], "무악동": ["무악동"],
      "교남동": ["교남동", "평동", "송월동", "홍파동", "교북동", "행촌동"], "가회동": ["가회동", "재동", "계동", "원서동"],
      "종로1·2·3·4가동": ["종로1가", "종로2가", "종로3가", "종로4가", "청진동", "서린동", "수송동", "중학동", "공평동", "관훈동", "견지동", "권농동", "운니동",
        "익선동", "경운동", "관철동", "인사동", "낙원동", "와룡동", "훈정동", "묘동", "봉익동", "돈의동", "장사동", "관수동", "인의동", "예지동", "원남동"],
      "종로5·6가동": ["종로5가", "종로6가", "효제동", "연지동", "충신동"], "이화동": ["이화동", "연건동", "동숭동"],
      "혜화동": ["혜화동", "명륜1가", "명륜2가", "명륜3가", "명륜4가"] },
    "11140": { "소공동": ["소공동", "북창동", "태평로2가", "남대문로2가", "남대문로3가", "남대문로4가", "서소문동", "정동", "순화동", "의주로1가", "충정로1가", "봉래동1가"],
      "회현동": ["회현동1가", "회현동2가", "남창동", "남대문로3가", "남대문로4가", "남대문로5가", "봉래동1가", "봉래동2가", "충무로1가", "순화동"],
      "명동": ["명동1가", "명동2가", "충무로1가", "충무로2가", "저동1가", "남산동1가", "남산동2가", "남산동3가", "태평로1가", "무교동", "다동", "을지로1가", "을지로2가",
        "삼각동", "남대문로1가", "남대문로2가", "수하동", "장교동", "수표동", "예장동", "회현동1가", "회현동2가", "회현동3가"],
      "필동": ["필동1가", "필동2가", "필동3가", "남학동", "주자동", "예장동", "충무로3가", "충무로4가", "충무로5가", "장충동2가", "묵정동"],
      "장충동": ["장충동1가", "장충동2가", "묵정동"],
      "광희동": ["광희동1가", "광희동2가", "쌍림동", "을지로6가", "을지로7가", "충무로4가", "충무로5가", "인현동", "예관동", "오장동"],
      "을지로동": ["을지로3가", "을지로4가", "을지로5가", "주교동", "방산동", "입정동", "산림동", "초동", "인현동", "저동2가"],
      "신당동": ["무학동", "흥인동", "신당동"], "다산동": ["신당동"], "약수동": ["신당동"], "청구동": ["신당동"], "신당5동": ["신당동"], "동화동": ["신당동"],
      "황학동": ["황학동"], "중림동": ["중림동", "의주로2가", "만리동1가", "만리동2가"] }
  };
  function hmapHas(b, umd) { return b === umd || (!/\d가$/.test(b) && String(umd).replace(/\d+가$/, "") === b); }
  function hkey(sgg, admName) {
    if (HMAP[sgg] && HMAP[sgg][admName]) return sgg + "|@" + admName;
    var k = dkey(admName); return sgg + "|" + (DALIAS[sgg + "|" + k] || k);
  }

  /* 급지는 소수점(1.0이 가장 높음, 5.0이 가장 낮음). 84㎡ 환산 실거래 중위가로 calc.js priceGrade가 정한다. */
  function gradeText(g) { return Number(g).toFixed(1) + "급지"; }
  function gbucket(g) { if (!g) return null; return g < 2 ? 1 : g < 2.5 ? 2 : g < 3 ? 3 : g < 3.5 ? 4 : g < 4 ? 5 : g < 4.5 ? 6 : g < 5 ? 7 : 8; }
  /* 지역 이름은 구와 동을 붙여서: 서초구 반포동 */
  function gu(sgg, props) { var n = M.names[sgg] || (props ? props.sggnm : ""); return String(n || "").replace(/^.*(시|도)(?=\S+(구|시)$)/, "").split(" ").pop(); }
  function place(sgg, umd) { var g = gu(sgg); return (g ? g + " " : "") + (umd || ""); }

  /* ── 지표 ───────────────────────────────────────────── */
  var METRICS = {
    grade: { label: "급지 (숫자가 작을수록 높다)", legend: function () {
        return [["1", "1점대 (30억 이상)"], ["2", "2.0~2.4"], ["3", "2.5~2.9"], ["4", "3.0~3.4"], ["5", "3.5~3.9"], ["6", "4.0~4.4"], ["7", "4.5~4.9"], ["8", "5.0 (5억 이하)"]]
          .map(function (x) { return { b: Number(x[0]), t: x[1] }; }); },
      bucket: function (r) { return gbucket(r.grade); }, text: function (r) { return r.grade ? "구 전체 " + gradeText(r.grade) : "거래 없음"; } },
    ppp: { label: "평당가", steps: [2500, 3500, 4500, 5500, 7000],
      text: function (r) { return r.ppp6 ? won(r.ppp6) + "/3.3㎡" : "거래 없음"; } },
    pppy: { label: "평당가 1년 변화", steps: [-0.05, 0, 0.03, 0.06, 0.1],
      text: function (r) { return pct(r.ppp_yoy, true); } },
    voly: { label: "거래량 1년 변화", steps: [-0.2, 0, 0.15, 0.3, 0.5],
      text: function (r) { return pct(r.yoy, true); } }
  };
  /* 노선 색: 각 운영사 공식 노선 색. transit.json의 노선 이름 → 색 */
  var LINE_COLOR = { "1호선": "#0052A4", "2호선": "#00A84D", "3호선": "#EF7C1C", "4호선": "#00A5DE", "5호선": "#996CAC",
    "6호선": "#CD7C2F", "7호선": "#747F00", "8호선": "#E6186C", "9호선": "#BDB092", "GTX-A": "#9A6292", "경강선": "#003DA5",
    "경의중앙선": "#77C4A3", "경춘선": "#0C8E72", "공항철도": "#0090D2", "김포골드라인": "#AD8605", "서해선": "#8FC31F",
    "수인분당선": "#FABE00", "신림선": "#6789CA", "신분당선": "#D4003B", "용인에버라인": "#509F22", "우이신설선": "#B0CE18",
    "의정부경전철": "#FDA600", "인천1호선": "#7CA8D5", "인천2호선": "#ED8B00" };
  function lineColor(k) { return LINE_COLOR[M.transit.lines[k]] || "#8a94a3"; }
  /* 주요 업무지구. 오피스 시장 보고서가 공통으로 쓰는 3대 권역(광화문·시청, 강남, 여의도. 서울 2040 도시기본계획의 3도심과 같다)과
     네 번째 권역으로 흔히 묶는 판교, 그리고 2040 계획의 광역중심 가운데 업무 기능이 큰 마곡·상암·가산. 이름표는 한글 이름만 쓴다.
     중심은 둘레 전철역 좌표의 평균, 반지름은 대략적인 범위다(공식 경계가 아니다). */
  var BIZ = [
    { n: "광화문·시청", c: [37.56805, 126.97962], r: 1300, main: true },
    { n: "강남·테헤란로", c: [37.5029, 127.04403], r: 1700, main: true },
    { n: "여의도", c: [37.52562, 126.92497], r: 1300, main: true },
    { n: "판교", c: [37.39926, 127.10817], r: 1100, main: true },
    { n: "마곡", c: [37.5612, 126.83431], r: 1100 },
    { n: "상암", c: [37.58013, 126.89393], r: 900 },
    { n: "가산·구로", c: [37.48415, 126.8905], r: 1300 }
  ];
  /* 단지 시세 등락: 최근 6개월과 그 전 6개월의 ㎡당 실거래가 비교. 평형마다 월별 중위가를 거래 건수로 가중 평균해
     ㎡당 값으로 바꾸고, 두 기간에 다 거래가 있는 평형만 거래 건수(두 기간 중 적은 쪽)로 가중해 합친다.
     두 기간 거래가 각각 3건 미만이면 변화를 믿기 어려워 회색(판단 보류)으로 둔다. */
  var CH_MIN = 3;
  var CH_STEPS = [[0.15, "u3", "+15% 이상"], [0.07, "u2", "+7~15%"], [0.02, "u1", "+2~7%"], [-0.02, "f", "±2% 안"], [-0.07, "d1", "−2~7%"], [-0.15, "d2", "−7~15%"], [-Infinity, "d3", "−15% 이하"]];
  function cxChange(c) {
    if (c.chg) return { v: c.chg[0], rn: c.chg[1], pn: c.chg[2] };  // 수집기가 같은 식으로 미리 낸 값(cx_change)
    var R = 0, w = 0, rn = 0, pn = 0, n = M.S.market.months.length;
    c.sizes.forEach(function (z) {
      function win(lo, hi) {
        var sum = 0, k = 0;
        for (var i = Math.max(0, lo); i < hi; i++) if (z.m[i] && z.t[i]) { sum += z.m[i] / z.area * z.t[i]; k += z.t[i]; }
        return [k ? sum / k : null, k];
      }
      var r = win(n - 6, n), p = win(n - 12, n - 6);
      rn += r[1]; pn += p[1];
      if (r[0] && p[0]) { var ww = Math.min(r[1], p[1]); R += (r[0] / p[0] - 1) * ww; w += ww; }
    });
    return { v: rn >= CH_MIN && pn >= CH_MIN && w ? R / w : null, rn: rn, pn: pn };
  }
  function chKey(v) { if (v === null) return "x"; for (var i = 0; i < CH_STEPS.length; i++) if (v >= CH_STEPS[i][0]) return CH_STEPS[i][1]; return "d3"; }
  function chWindows() { var m = M.S.market.months, n = m.length; return { recent: m[n - 6] + "~" + m[n - 1], prev: m[n - 12] + "~" + m[n - 7] }; }
  function chText(ch) { return ch.v === null ? "등락 판단 보류(거래 " + ch.pn + "→" + ch.rn + "건)" : "6개월 등락 " + pct(ch.v, true); }
  function stationText(i) {
    var st = M.transit.stations[i];
    return st[0] + "역 (" + st[3].map(function (k) { return M.transit.lines[k]; }).join("·") + ")";
  }
  function bucketOf(metric, r) {
    if (!r) return null;
    var m = METRICS[metric];
    if (m.bucket) return m.bucket(r);
    var v = metric === "ppp" ? r.ppp6 : metric === "pppy" ? r.ppp_yoy : r.yoy;
    if (v === null || v === undefined) return null;
    var b = 1; m.steps.forEach(function (t) { if (v >= t) b++; });
    return 7 - b; // 1 = 가장 진함(높음)
  }
  function legendItems(metric) {
    var m = METRICS[metric];
    if (m.legend) return m.legend();
    var st = m.steps, fmt = metric === "ppp" ? function (v) { return won(v); } : function (v) { return pct(v, true); };
    var out = [{ b: 6, t: fmt(st[0]) + " 미만" }];
    for (var i = 0; i < st.length - 1; i++) out.push({ b: 5 - i, t: fmt(st[i]) + " ~ " + fmt(st[i + 1]) });
    out.push({ b: 1, t: fmt(st[st.length - 1]) + " 이상" });
    return out;
  }

  /* ── 준비 ───────────────────────────────────────────── */
  function prepare(S) {
    M.S = S;
    var names = {};
    (S.config.map_regions || []).concat(S.config.regions).forEach(function (r) { names[r.code] = r.name; });
    M.names = names;
    var grades = {};
    // 구 색: 구 전체 값(umd 비움) 또는 구 대표값(umd "*")
    S.grades.forEach(function (g) { if ((!g.umd || g.umd === "*") && !g.name) grades[g.sgg] = g.grade; });
    M.sggGrade = grades;
    // 동 색: 실거래로 계산한 동 급지. 같은 행정동에 법정동이 여럿이면 거래가 많은 쪽을 쓴다.
    M.dongGrade = {};
    var dn = {};
    S.grades.forEach(function (g) {
      if (!g.umd || g.umd === "*" || g.name) return;
      var dk = g.sgg + "|" + dkey(g.umd);
      if (dn[dk] !== undefined && dn[dk] >= (g.n || 0)) return;
      M.dongGrade[dk] = g.grade; dn[dk] = g.n || 0;
    });
    // 종로구·중구 행정동: 속한 법정동의 84㎡ 환산 중위가를 거래 건수로 가중한 중앙값(합쳐서 5건 이상일 때)으로 급지를 정한다.
    Object.keys(HMAP).forEach(function (sgg) {
      var rows = (S.market.dongs || []).filter(function (d) { return d.sgg === sgg && d.p84 && d.n; });
      Object.keys(HMAP[sgg]).forEach(function (adm) {
        var pts = [], n = 0;
        rows.forEach(function (d) {
          if (!HMAP[sgg][adm].some(function (b) { return hmapHas(b, d.umd); })) return;
          pts.push([d.p84, d.n]); n += d.n;
        });
        if (n < 5) return;
        pts.sort(function (a, b) { return a[0] - b[0]; });
        var acc = 0, p84 = pts[pts.length - 1][0];
        for (var i = 0; i < pts.length; i++) { acc += pts[i][1]; if (acc >= n / 2) { p84 = pts[i][0]; break; } }
        M.dongGrade[sgg + "|@" + adm] = C.priceGrade(p84);
      });
    });
    S.market.regions.forEach(function (r) { r.grade = grades[r.code] || null; r.label = names[r.code] || r.name || r.code; M.region[r.code] = r; });
    M.bench = {};
    Object.keys(S.market.benchmarks || {}).forEach(function (k) { M.bench[S.market.benchmarks[k]] = k; });
  }

  function regionClass(code) {
    var r = M.region[code], b = bucketOf(M.metric, r);
    return "apt-m-sgg apt-m-b" + (b || "x") + (M.sel && M.sel.type === "region" && M.sel.id === code ? " apt-m-on" : "");
  }
  function dongClass(f) {
    var g = M.dongGrade[hkey(f.properties.sgg, f.properties.adm_nm.split(" ").pop())], b = g ? gbucket(g) : null;
    return "apt-m-dong apt-m-b" + (b || "x");
  }
  function restyle() {
    if (M.sgg) M.sgg.eachLayer(function (l) {
      var el = l.getElement && l.getElement();
      if (el) el.setAttribute("class", regionClass(l.feature.properties.sgg) + " leaflet-interactive");
    });
    if (M.dong) M.dong.eachLayer(function (l) {
      var el = l.getElement && l.getElement();
      if (el) el.setAttribute("class", dongClass(l.feature) + " leaflet-interactive");
    });
    renderLegend();
  }

  // 섬이 딸린 동·구는 전체 범위 가운데가 바다에 찍힌다. 가장 큰 조각의 가운데를 쓴다.
  function mainCenter(l) {
    var best = null, ba = -1;
    (function walk(a) {
      if (!a.length) return;
      if (a[0] && typeof a[0].lat === "number") {
        var b = window.L.latLngBounds(a), ar = (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest());
        if (ar > ba) { ba = ar; best = b; }
        return;
      }
      a.forEach(walk);
    })(l.getLatLngs());
    return (best || l.getBounds()).getCenter();
  }

  // 전체화면: 검색·지역 고르기·패널까지 한 덩어리(.apt-m-stage)로 화면을 채운다.
  // 브라우저 전체화면을 쓰고, 안 되는 곳(아이폰 사파리 등)은 화면 고정으로 대신한다.
  function bindFullscreen() {
    var L = window.L, stage = $("apt-map-stage");
    if (!L || !stage || !M.map) return;
    var native = !!(stage.requestFullscreen || stage.webkitRequestFullscreen);
    var btn;
    function fsEl() { return document.fullscreenElement || document.webkitFullscreenElement; }
    function isOn() { return stage.classList.contains("apt-m-full"); }
    function apply(on) {
      stage.classList.toggle("apt-m-full", on);
      document.documentElement.classList.toggle("apt-m-noscroll", on && !fsEl());
      if (btn) {
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.setAttribute("aria-label", on ? "전체화면 끝내기" : "전체화면으로 보기");
        btn.title = on ? "전체화면 끝내기 (Esc)" : "전체화면으로 보기";
        btn.innerHTML = on ? "&#x2715;" : "&#x26F6;";
      }
      if (on) M.map.scrollWheelZoom.enable();
      if (TOUCH) M.map.dragging[on ? "enable" : "disable"]();
      $("apt-map-hint").hidden = !TOUCH || on;
      setTimeout(function () { M.map.invalidateSize(); }, 60);
    }
    function enter() {
      apply(true);
      if (native) {
        var req = stage.requestFullscreen || stage.webkitRequestFullscreen;
        try { var r = req.call(stage); if (r && r.catch) r.catch(function () {}); } catch (e) { /* 화면 고정으로 남는다 */ }
      }
    }
    function exit() {
      if (fsEl()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
      apply(false);
    }
    M.exitFull = function () { if (isOn()) exit(); };
    var Ctl = L.Control.extend({
      options: { position: "topleft" },
      onAdd: function () {
        var box = L.DomUtil.create("div", "leaflet-bar apt-m-fsbar");
        btn = L.DomUtil.create("a", "apt-m-fs", box);
        btn.href = "#";
        btn.setAttribute("role", "button");
        L.DomEvent.disableClickPropagation(box);
        L.DomEvent.on(btn, "click", function (e) { L.DomEvent.preventDefault(e); if (isOn()) exit(); else enter(); });
        return box;
      }
    });
    M.map.addControl(new Ctl());
    apply(false);
    function sync() { if (!fsEl() && isOn() && native && !document.documentElement.classList.contains("apt-m-noscroll")) apply(false); else if (isOn()) apply(true); }
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (isOn() && !fsEl()) apply(false);
      else if ($("apt-map-panel").contains(document.activeElement) && M.sel && M.sel.type !== "home") { renderHome(); restyle(); $("apt-map").focus({ preventScroll: true }); }
    });
  }

  /* 지하철 노선: transit.json의 paths(OpenStreetMap 선로 모양)를 노선 색으로 그린다. paths가 없으면 edges(이웃 역끼리 곧게 이은 선)로.
     같은 색 선이 한 덩어리로 보이게 노선마다 하나의 MultiPolyline으로 묶고, 아래에 바탕색 테두리를 깔아
     급지 색 위에서도 선이 떠 보이게 한다. */
  function buildLines() {
    var L = window.L, T = M.transit;
    M.lines = null; M.lineCore = [];
    if (!T || (!T.edges && !T.paths)) return;
    var by = {}, all = [];
    if (T.paths) {
      // 실제 선로 모양(OpenStreetMap 노선 자료를 줄인 것)
      Object.keys(T.paths).forEach(function (k) {
        T.paths[k].forEach(function (seg) { (by[k] = by[k] || []).push(seg); all.push(seg); });
      });
    } else T.edges.forEach(function (e) {
      var a = T.stations[e[1]], b = T.stations[e[2]], seg = [[a[1], a[2]], [b[1], b[2]]];
      (by[e[0]] = by[e[0]] || []).push(seg); all.push(seg);
    });
    M.lines = L.layerGroup();
    M.lineCase = L.polyline(all, { pane: "aptLines", interactive: false, className: "apt-m-line-case", lineCap: "round", lineJoin: "round", opacity: 1 }).addTo(M.lines);
    Object.keys(by).forEach(function (k) {
      var pl = L.polyline(by[k], { pane: "aptLines", color: lineColor(Number(k)), className: "apt-m-line", lineCap: "round", lineJoin: "round" });
      pl.bindTooltip(T.lines[k], { sticky: true, className: "apt-m-tip" });
      M.lineCore.push(pl.addTo(M.lines));
    });
  }
  function buildBiz() {
    var L = window.L;
    M.biz = L.layerGroup();
    BIZ.forEach(function (b) {
      var nm = b.n;
      // 원은 눌리지 않게 둔다(interactive: false). 원이 클릭을 먹으면 그 아래 구·동을 고를 수 없다. 이름은 이름표가 보여 준다.
      L.circle(b.c, { pane: "aptLines", radius: b.r, weight: b.main ? 1.6 : 1.2, dashArray: "4 4", fillOpacity: 1, interactive: false,
        className: "apt-m-biz" + (b.main ? " apt-m-biz-main" : "") }).addTo(M.biz);
      // 이름표는 원 위쪽 가장자리에 붙인다(가운데 동 이름·단지 점을 덜 가리게).
      var top = L.latLng(b.c[0] + b.r / 111320, b.c[1]);
      L.marker(top, { pane: "aptTags", interactive: false, keyboard: false,
        icon: L.divIcon({ className: "apt-m-biztag", html: "", iconSize: [0, 0] }) })
        .on("add", function (e) {
          var el2 = e.target.getElement(); if (!el2) return;
          clear(el2).appendChild(h("span", { class: b.main ? "apt-m-biztag-main" : "", text: nm }));
        }).addTo(M.biz);
    });
  }

  // 손가락 한 번으로 페이지를 내리다 지도에 걸리지 않게, 터치 화면에서는 두 손가락으로만 움직인다(전체화면은 예외).
  var TOUCH = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  function build() {
    var L = window.L, el = $("apt-map");
    if (!L || !el) { if (el) el.textContent = "지도 라이브러리를 불러오지 못했다."; return; }
    M.map = L.map(el, { zoomSnap: 0.5, minZoom: 8, maxZoom: 17, maxBounds: [[36.4, 125.4], [38.7, 128.4]], attributionControl: true, preferCanvas: false, scrollWheelZoom: false, dragging: !TOUCH })
      .fitBounds(CAPITAL, { padding: [8, 8] });
    // 페이지를 스크롤하다 지도에 걸리지 않게, 지도를 한 번 누른 뒤에만 휠 확대를 켠다.
    M.map.on("click focus", function () { M.map.scrollWheelZoom.enable(); });
    M.map.on("mouseout blur", function () { M.map.scrollWheelZoom.disable(); });
    M.map.attributionControl.setPrefix(false);
    M.map.attributionControl.addAttribution("경계: 통계청 SGIS(공공누리 1유형), 가공 vuski/admdongkor(CC BY 4.0) · 역: 국가철도공단 레일포털 · 선로 모양·단지 위치: OpenStreetMap(ODbL) · 지도: Leaflet");
    // 배경 지도(도로·지명): OpenStreetMap 표준 타일(키 없음, 출처 표기 필수). 늘 깔되 회색으로 옅게 누르고,
    // 멀리서 볼 때는 더 옅게 한다. 다크 테마에서는 반전한다(apt.css).
    var tattr = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> 기여자';
    M.tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: tattr, className: "apt-m-tiles" }).addTo(M.map);
    // 층: 급지 색(overlayPane, 배경과 섞임) < 노선·업무지구 < 역·단지·관심 단지 < 이름표
    M.map.createPane("aptLines").style.zIndex = 420;
    M.map.createPane("aptPoints").style.zIndex = 440;
    M.map.createPane("aptTags").style.zIndex = 460;
    // 커서를 올린 구·동의 경계: 색 층(곱하기로 섞임) 밖의 별도 층에 밝은 테두리 + 진한 선 두 겹으로 그려 어떤 색 위에서도 보이게 한다.
    M.map.createPane("aptHover").style.zIndex = 430;
    M.map.getPane("aptHover").style.pointerEvents = "none";
    function hoverOn(layer) {
      hoverOff();
      M.hover = L.geoJSON(layer.feature, { pane: "aptHover", interactive: false, style: function () { return { className: "apt-m-hover-case", weight: 6, fill: false }; } }).addTo(M.map);
      M.hover2 = L.geoJSON(layer.feature, { pane: "aptHover", interactive: false, style: function () { return { className: "apt-m-hover", weight: 2.4, fill: false }; } }).addTo(M.map);
    }
    function hoverOff() { if (M.hover) { M.map.removeLayer(M.hover); M.map.removeLayer(M.hover2); M.hover = M.hover2 = null; } }
    M.map.getPane("aptTags").style.pointerEvents = "none";

    M.sgg = L.geoJSON(M.geo.sgg, {
      style: function () { return { weight: 0.6, fillOpacity: 1 }; },
      onEachFeature: function (f, layer) {
        var code = f.properties.sgg;
        layer.on("add", function () { var e = layer.getElement(); if (e) e.setAttribute("class", regionClass(code) + " leaflet-interactive"); });
        layer.bindTooltip(function () {
          var r = M.region[code], nm = (M.names[code] || (f.properties.sidonm + " " + f.properties.sggnm));
          return r ? nm + " · " + METRICS[M.metric].text(r) : nm + " · 지표 없음";
        }, { sticky: true, className: "apt-m-tip" });
        layer.on("click", function () { selectRegion(code, f.properties); });
        layer.on("mouseover", function () { hoverOn(layer); });
        layer.on("mouseout", hoverOff);
      }
    }).addTo(M.map);
    // 처음 열 때는 서울 전체가 들어오게 맞춘다(경기·인천은 옮기거나 줄이면 보인다).
    var seoul = null;
    M.sgg.eachLayer(function (l) { if (String(l.feature.properties.sgg).indexOf("11") === 0) seoul = seoul ? seoul.extend(l.getBounds()) : L.latLngBounds(l.getBounds().getSouthWest(), l.getBounds().getNorthEast()); });
    if (seoul) M.map.fitBounds(seoul, { padding: [10, 10], animate: false });
    L.geoJSON(M.geo.sido, { interactive: false, style: function () { return { className: "apt-m-sido", weight: 1.4, fill: false }; } }).addTo(M.map);

    M.dong = L.geoJSON(M.geo.dong, {
      style: function (f) { return { className: dongClass(f), weight: 0.6, fillOpacity: 1 }; },
      onEachFeature: function (f, layer) {
        var nm = f.properties.adm_nm.split(" ").pop();
        layer.on("add", function () { var e = layer.getElement(); if (e) e.setAttribute("class", dongClass(f) + " leaflet-interactive"); });
        layer.bindTooltip(function () {
          var k = hkey(f.properties.sgg, nm), g = M.dongGrade[k];
          return place(f.properties.sgg, nm) + " · " + (g ? gradeText(g) : "동 급지 없음");
        }, { sticky: true, className: "apt-m-tip" });
        layer.on("click", function () { selectRegion(f.properties.sgg); });
        layer.on("mouseover", function () { hoverOn(layer); });
        layer.on("mouseout", hoverOff);
      }
    });
    // 행정동 중심점: OSM에서 못 찾은 단지를 동 중심 근처에 놓는 데 쓴다(정확한 위치가 아니다).
    M.dongCenter = {};
    M.dong.eachLayer(function (l) {
      var p = l.feature.properties, k = hkey(p.sgg, p.adm_nm.split(" ").pop());
      (M.dongCenter[k] = M.dongCenter[k] || []).push(mainCenter(l));
    });
    M.sggCenter = {};
    M.sgg.eachLayer(function (l) { M.sggCenter[l.feature.properties.sgg] = mainCenter(l); });
    M.cx = L.layerGroup();      // 윤곽이 없는 단지의 점
    M.cxDot = L.layerGroup();   // 윤곽이 있는 단지: 멀리서 볼 때의 점
    M.cxShape = L.layerGroup(); // 윤곽이 있는 단지: 확대했을 때의 실제 단지 윤곽
    M.markers = {};
    M.outlined = 0;
    var SH = (M.shapes && M.shapes.s) || {};
    M.change = {};
    var PL = (M.places && M.places.p) || {};
    M.approx = 0;
    M.S.market.complexes.forEach(function (c, i) {
      var ll, pl = PL[c.id], approx = !pl;
      if (pl) ll = L.latLng(pl[0], pl[1]);
      else {
        // 위치를 못 찾은 단지: 동 중심 둘레에 흩어 놓는다(실제 위치가 아니라서 점선 테두리로 구분한다).
        var pts = M.dongCenter[c.sgg + "|" + dkey(c.umd)], base;
        if (pts) base = L.latLng(pts.reduce(function (a, p) { return a + p.lat; }, 0) / pts.length, pts.reduce(function (a, p) { return a + p.lng; }, 0) / pts.length);
        else base = M.sggCenter[c.sgg];
        if (!base) return;
        var ang = (i * 137.5) * Math.PI / 180, rr = 0.0035 * (1 + (i % 3));
        ll = L.latLng(base.lat + Math.sin(ang) * rr, base.lng + Math.cos(ang) * rr * 1.25);
        M.approx++;
      }
      var n = c.sizes.reduce(function (a, z) { return a + z.n24; }, 0);
      var ch = M.change[c.id] = cxChange(c);
      var m = L.circleMarker(ll, { pane: "aptPoints", radius: Math.max(5, Math.min(14, 3 + Math.sqrt(n) * 1.3)), weight: M.bench[c.id] ? 3 : 1.5,
        className: "apt-m-cx apt-m-ch-" + chKey(ch.v) + (M.bench[c.id] ? " apt-m-bench" : "") + (approx ? " apt-m-approx" : ""), fillOpacity: 1 });
      var z = c.sizes.filter(function (z) { return z.area >= 80 && z.area <= 90; })[0] || c.sizes[c.sizes.length - 1];
      m.bindTooltip(c.name + (c.hh ? " (" + c.hh.toLocaleString("ko-KR") + "세대)" : "") + " · " + z.area + "㎡ " + won(z.med) + " · " + chText(ch) + (M.bench[c.id] ? " · 기준 단지" : "") + (approx ? " · 위치 근사(동 안 어딘가)" : ""), { className: "apt-m-tip" });
      m.on("click", function () { selectComplex(c.id); });
      M.markers[c.id] = m;
      // 이름이 1대1로 맞아 OSM 단지 경계(또는 그 단지 건물들)가 있으면, 확대했을 때 점 대신 그 윤곽을 그린다.
      if (!approx && SH[c.id]) {
        var poly = L.polygon(SH[c.id], { pane: "aptPoints", weight: M.bench[c.id] ? 2.6 : 1.4, fillOpacity: 0.6,
          className: "apt-m-cx apt-m-shape apt-m-ch-" + chKey(ch.v) + (M.bench[c.id] ? " apt-m-bench" : "") });
        poly.bindTooltip(m.getTooltip().getContent(), { className: "apt-m-tip", sticky: true });
        poly.on("click", function () { selectComplex(c.id); });
        poly.addTo(M.cxShape);
        m.addTo(M.cxDot);
        M.outlined++;
      } else m.addTo(M.cx);
    });

    buildLines();
    buildBiz();

    M.labels = L.layerGroup();
    Object.keys(M.region).forEach(function (code) {
      if (!M.sggCenter[code]) return;
      L.marker(M.sggCenter[code], { pane: "aptTags", interactive: false, keyboard: false,
        icon: L.divIcon({ className: "apt-m-label", html: "", iconSize: [0, 0] }) })
        .on("add", function (e) {
          var el2 = e.target.getElement(); if (!el2) return;
          clear(el2).appendChild(h("span", { text: M.region[code].label.replace(/^(성남|용인|수원|안양|인천|부산|대구|대전) /, "") }));
        })
        .addTo(M.labels);
    });

    // 전철역: 흰 점에 노선 색 테두리, 환승역은 조금 크게 진한 테두리(거리 계산은 하지 않는다).
    M.stations = L.layerGroup();
    if (M.transit) M.transit.stations.forEach(function (st, i) {
      var x = st[3].length > 1;
      L.circleMarker([st[1], st[2]], { pane: "aptPoints", radius: x ? 4.5 : 3.2, weight: x ? 1.8 : 1.6,
        color: x ? null : lineColor(st[3][0]), className: "apt-m-stn" + (x ? " apt-m-stn-x" : ""), fillOpacity: 1 })
        .bindTooltip(stationText(i), { className: "apt-m-tip" }).addTo(M.stations);
    });

    // 관심 단지: 어느 배율에서든 노란 테두리 점으로 보인다.
    M.favs = L.layerGroup().addTo(M.map);
    drawFavs();
    document.addEventListener("apt:fav", function () {
      drawFavs();
      if (M.sel && M.sel.type === "complex") selectComplex(M.sel.id, false, M.sel.area);
    });

    function zoomLayers() {
      var z = M.map.getZoom(), detail = z >= 11;
      toggle(M.lines, M.show.lines && z >= 9.5);
      toggle(M.biz, M.show.biz);
      if (M.lines) {
        var w = z < 10.5 ? 1.4 : z < 12 ? 2.2 : z < 13.5 ? 3 : 3.8;
        M.lineCase.setStyle({ weight: w + 2.4 });
        M.lineCore.forEach(function (l) { l.setStyle({ weight: w, opacity: z < 10.5 ? 0.7 : 0.92 }); });
      }
      // 동 단위 색은 급지 지표를 볼 때만 겹친다(다른 지표는 구 단위로만 모은다).
      toggle(M.dong, M.metric === "grade" && z >= 10.5);
      toggle(M.stations, z >= 11.5);
      toggle(M.cx, z >= 10);
      toggle(M.cxDot, z >= 10 && z < SHAPE_Z);
      toggle(M.cxShape, z >= SHAPE_Z);
      // 단지 점이 역 점을 가리지 않게, 역 점을 맨 위로 올린다.
      if (M.map.hasLayer(M.stations)) M.stations.eachLayer(function (l) { if (l.bringToFront) l.bringToFront(); });
      M.favs.eachLayer(function (l) { if (l.bringToFront) l.bringToFront(); });
      toggle(M.labels, z >= 9.5 && !detail);
      // 멀리서는 배경 지도를 더 옅게(지역 색이 먼저 읽히게), 확대하면 진하게(도로·지명이 읽히게).
      M.tiles.setOpacity(z < 10.5 ? 0.5 : z < 12 ? 0.8 : 1);
      el.classList.toggle("apt-m-detail", detail);
      // 지역 색칠을 끄면 색만 투명하게 한다. 경계와 누르기·말풍선은 그대로 된다.
      el.classList.toggle("apt-m-nofill", !M.show.fill);
    }
    function toggle(layer, on) { if (!layer) return; if (on && !M.map.hasLayer(layer)) layer.addTo(M.map); else if (!on && M.map.hasLayer(layer)) M.map.removeLayer(layer); }
    M.zoomLayers = zoomLayers;
    M.map.on("zoomend", zoomLayers);
    zoomLayers();
    renderLegend();
    renderHome();
  }

  /* ── 컨트롤 ─────────────────────────────────────────── */
  var VIEWS = {
    all: { bounds: CAPITAL },
    seoul: { codes: function () { return Object.keys(M.region).filter(function (c) { return c.indexOf("11") === 0; }); } },
    south: { codes: function () { return ["41135", "41131", "41290", "41450", "41463", "41465", "41117", "41173", "11650", "11680"]; } }
  };
  function fitCodes(codes) {
    var b = null;
    M.sgg.eachLayer(function (l) { if (codes.indexOf(l.feature.properties.sgg) >= 0) b = b ? b.extend(l.getBounds()) : window.L.latLngBounds(l.getBounds().getSouthWest(), l.getBounds().getNorthEast()); });
    if (b) M.map.fitBounds(b, { padding: [16, 16] });
  }
  function bindControls() {
    Array.prototype.forEach.call(document.querySelectorAll('input[name="mapMetric"]'), function (r) {
      r.addEventListener("change", function () { if (r.checked) { M.metric = r.value; restyle(); if (M.zoomLayers) M.zoomLayers(); if (M.sel && M.sel.type === "home") renderHome(); } });
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-map-view]"), function (b) {
      b.addEventListener("click", function () {
        var v = VIEWS[b.getAttribute("data-map-view")];
        if (v.bounds) M.map.fitBounds(v.bounds); else fitCodes(v.codes());
      });
    });
    var sel = $("apt-map-region");
    clear(sel).appendChild(h("option", { value: "", text: "지역 고르기" }));
    M.S.market.regions.slice().sort(function (a, b) { return a.code < b.code ? -1 : 1; }).forEach(function (r) {
      sel.appendChild(h("option", { value: r.code, text: r.label }));
    });
    sel.addEventListener("change", function () { if (sel.value) { selectRegion(sel.value); fitCodes([sel.value]); } });
  }
  function renderLegend() {
    var box = clear($("apt-map-legend"));
    box.appendChild(h("span", { class: "apt-m-legend-title", text: METRICS[M.metric].label }));
    legendItems(M.metric).forEach(function (it) {
      box.appendChild(h("span", { class: "apt-m-key" }, [h("span", { class: "apt-m-sw apt-m-b" + it.b }), it.t]));
    });
    box.appendChild(h("span", { class: "apt-m-key" }, [h("span", { class: "apt-m-sw apt-m-bx" }), "지표 없음"]));
    var w = chWindows();
    var cxl = h("span", { class: "apt-m-legend-row" }, [h("span", { class: "apt-m-legend-title", text: "단지 점: ㎡당 시세 등락 (" + w.recent + ", 그 전 6개월 대비)" })]);
    CH_STEPS.forEach(function (x) { cxl.appendChild(h("span", { class: "apt-m-key" }, [h("span", { class: "apt-m-dot apt-m-ch-" + x[1] }), x[2]])); });
    cxl.appendChild(h("span", { class: "apt-m-key" }, [h("span", { class: "apt-m-dot apt-m-ch-x" }), "거래 적어 판단 보류"]));
    if (M.outlined) cxl.appendChild(h("span", { class: "apt-m-key", title: "OpenStreetMap에서 이름이 1대1로 맞은 단지는 크게 확대하면 점 대신 실제 단지 윤곽으로 보인다" },
      [h("span", { class: "apt-m-dot apt-m-dot-shape" }), "확대하면 실제 단지 윤곽 (" + M.outlined.toLocaleString("ko-KR") + "곳)"]));
    if (M.approx) cxl.appendChild(h("span", { class: "apt-m-key", title: "OpenStreetMap에서 같은 이름의 단지를 찾지 못해 동 안 어딘가에 놓은 점" },
      [h("span", { class: "apt-m-dot apt-m-dot-approx" }), "점선 테두리: 위치 근사 (" + M.approx.toLocaleString("ko-KR") + "곳)"]));
    box.appendChild(cxl);
    var lay = h("span", { class: "apt-m-layers" });
    [["fill", "지역 색칠", "apt-m-sw-fill"], ["lines", "지하철 노선", "apt-m-sw-line"], ["biz", "업무지구", "apt-m-sw-biz"]].forEach(function (x) {
      var cb = h("input", { type: "checkbox", checked: M.show[x[0]] ? "checked" : null });
      cb.addEventListener("change", function () { M.show[x[0]] = cb.checked; if (M.zoomLayers) M.zoomLayers(); });
      lay.appendChild(h("label", { class: "apt-m-key apt-m-toggle" }, [cb, h("span", { class: "apt-m-sw " + x[2] }), x[1]]));
    });
    box.appendChild(lay);
  }

  /* ── 오른쪽 패널 ────────────────────────────────────── */
  /* 휴대폰: 고른 지역·단지는 아래에서 올라오는 패널로 보인다. 처음 안내(home)는 지도 아래에 그대로 둔다. */
  function sheet(on) { $("apt-map-panel").classList.toggle("apt-m-sheet", !!on); }
  function panel(home) {
    var p = clear($("apt-map-panel"));
    sheet(!home);
    p.scrollTop = 0;
    if (!home) {
      var x = h("button", { type: "button", class: "apt-m-close", "aria-label": "패널 닫기", text: "✕" });
      x.addEventListener("click", function () { renderHome(); restyle(); $("apt-map").focus({ preventScroll: true }); });
      p.appendChild(x);
    }
    return p;
  }
  function drawFavs() {
    if (!M.favs || !window.AptFav) return;
    M.favs.clearLayers();
    window.AptFav.all().forEach(function (f) {
      var c = M.S.byId[f.id], mk = M.markers[f.id];
      if (!c || !mk) return;
      window.L.circleMarker(mk.getLatLng(), { pane: "aptPoints", radius: Math.max(7, mk.getRadius() + 3), weight: 3, className: "apt-m-fav", fillOpacity: 1 })
        .bindTooltip("관심 단지 · " + c.name, { className: "apt-m-tip" })
        .on("click", function () { selectComplex(f.id, false, f.area); })
        .addTo(M.favs);
    });
  }
  function stat(label, value, sub) {
    return h("div", { class: "apt-m-stat" }, [h("span", { class: "apt-m-stat-l", text: label }), h("strong", { text: value }), sub ? h("span", { class: "apt-m-stat-s", text: sub }) : null]);
  }
  function renderHome() {
    M.sel = { type: "home" };
    var p = panel(true), rs = M.S.market.regions.slice();
    p.appendChild(h("h3", { class: "apt-m-h", text: "지역이나 단지를 눌러 보세요" }));
    p.appendChild(h("p", { class: "ru-muted", text: "색은 위에서 고른 지표다. 확대하면 행정동 급지와 단지 점이 보인다. 점 크기는 24개월 거래 건수, 점 색은 최근 6개월 ㎡당 시세 등락(빨강 상승, 파랑 하락)이다." }));
    var top = rs.filter(function (r) { return r.ppp_yoy !== null && r.ppp_yoy !== undefined; })
      .sort(function (a, b) { return b.ppp_yoy - a.ppp_yoy; }).slice(0, 5);
    if (top.length) {
      p.appendChild(h("p", { class: "apt-m-sub", text: "평당가가 1년 새 가장 많이 오른 곳" }));
      p.appendChild(h("ol", { class: "apt-m-list" }, top.map(function (r) {
        var b = h("button", { type: "button", class: "apt-m-link", text: r.label });
        b.addEventListener("click", function () { selectRegion(r.code); fitCodes([r.code]); });
        return h("li", null, [b, h("span", { text: pct(r.ppp_yoy, true) + " · " + won(r.ppp6) })]);
      })));
    }
  }

  /* ── 기간 선택과 과거 10년 자료(history.json, 매일 조금씩 채워진다) ───── */
  var PERIODS = [[12, "1년"], [24, "2년"], [60, "5년"], [120, "10년"]];
  M.period = 24;
  function ymAdd(ym, k) { var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + k; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + "-" + (m < 9 ? "0" : "") + (m + 1); }
  function histIdx(ym, base) { return (+ym.slice(0, 4) - +base.slice(0, 4)) * 12 + (+ym.slice(5, 7)) - (+base.slice(5, 7)); }
  function loadHist() {
    if (!M.histP) M.histP = fetch("/apt/data/history.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      .then(function (hj) { M.hist = hj || { meta: {}, regions: {}, cx: {} }; M.hist.meta = M.hist.meta || {}; return M.hist; });
    return M.histP;
  }
  function periodMonths() {
    var mm = M.S.market.months, end = mm[mm.length - 1], out = [];
    for (var k = M.period - 1; k >= 0; k--) out.push(ymAdd(end, -k));
    return out;
  }
  /* 달 목록에 맞춰 최근 자료(market.json)와 과거 자료(history.json)를 잇는다. */
  function series(months, recent, past) {
    var mm = M.S.market.months, pos = {};
    mm.forEach(function (m, i) { pos[m] = i; });
    return months.map(function (m) { return pos[m] !== undefined ? recent(pos[m]) : M.hist ? past(m) : null; });
  }
  function periodBar(redraw) {
    var box = h("div", { class: "apt-tabs apt-m-tabs apt-m-period", role: "group", "aria-label": "그래프 기간" }, [h("span", { class: "apt-switch-label", text: "기간" })]);
    PERIODS.forEach(function (x) {
      var on = M.period === x[0];
      var b = h("button", { type: "button", class: "apt-m-chip" + (on ? " apt-m-chip-on" : ""), "aria-pressed": on ? "true" : "false", text: x[1] });
      b.addEventListener("click", function () {
        M.period = x[0];
        if (x[0] > M.S.market.months.length && !M.hist) loadHist().then(redraw); else redraw();
      });
      box.appendChild(b);
    });
    return box;
  }
  function histNote(months, hasPast) {
    if (M.period <= M.S.market.months.length) return null;
    var meta = (M.hist && M.hist.meta) || {}, first = months[0], ff = meta.filled_from;
    if (ff && ff <= first) return null;
    var t = !meta.updated ? "과거 자료는 2026-12-13부터 매일 남는 조회 한도 안에서 채운다. 그 전까지는 최근 2년만 보인다."
      : "과거 자료는 매일 최근 달부터 거꾸로 채우는 중이다" + (ff ? "(지금 " + ff + "부터 빈틈없이 찼다)." : ".") + " 빈 달은 그래프가 끊겨 보인다.";
    if (!hasPast && meta.updated) t += " 이 단지는 과거 거래가 아직 없거나 그 무렵 다른 이름이었다.";
    return h("p", { class: "apt-m-note", text: t });
  }

  function comboChart(months, bars, lines, barLabel) {
    var W = 520, H = 210, Lp = 58, R = 40, T = 10, B = 26, n = months.length;
    var g = s("svg", { viewBox: "0 0 " + W + " " + H, class: "apt-chart", role: "img", "aria-label": lines.map(function (l) { return l.label; }).join(", ") + "와 " + barLabel + " 월별 추이" });
    var bmax = Math.max.apply(null, bars.map(function (v) { return v || 0; }).concat([1]));
    var lv = [];
    lines.forEach(function (l) { l.vals.forEach(function (v) { if (v !== null && v !== undefined) lv.push(v); }); });
    var lo = lv.length ? Math.min.apply(null, lv) : 0, hi = lv.length ? Math.max.apply(null, lv) : 1;
    var pad = (hi - lo) * 0.15 || hi * 0.05 || 1; lo -= pad; hi += pad;
    var bw = (W - Lp - R) / n;
    var x = function (j) { return Lp + bw * (j + 0.5); };
    var yb = function (v) { return H - B - (H - T - B) * v / bmax; };
    var yl = function (v) { return T + (H - T - B) * (1 - (v - lo) / (hi - lo)); };
    for (var t = 0; t <= 3; t++) {
      var v = lo + (hi - lo) * t / 3;
      g.appendChild(s("line", { x1: Lp, x2: W - R, y1: yl(v), y2: yl(v), class: "apt-grid" }));
      if (lv.length) g.appendChild(s("text", { x: Lp - 6, y: yl(v) + 4, "text-anchor": "end", class: "apt-axis", text: won(Math.round(v / 100) * 100) }));
    }
    g.appendChild(s("text", { x: W - R + 6, y: yb(bmax) + 4, class: "apt-axis", text: bmax + "건" }));
    bars.forEach(function (v, j) {
      if (!v) return;
      g.appendChild(s("rect", { x: x(j) - bw * 0.35, y: yb(v), width: Math.max(1, bw * 0.7), height: Math.max(0, H - B - yb(v)), class: "apt-m-bar" },
        [s("title", { text: months[j] + " " + barLabel + " " + v + "건" })]));
    });
    var dotR = n > 60 ? 1.4 : n > 30 ? 1.9 : 2.4;
    lines.forEach(function (l) {
      var d = "", pen = false;
      l.vals.forEach(function (v, j) { if (v === null || v === undefined) { pen = false; return; } d += (pen ? "L" : "M") + x(j).toFixed(1) + "," + yl(v).toFixed(1); pen = true; });
      if (d) g.appendChild(s("path", { d: d, class: "apt-line " + l.cls }));
      l.vals.forEach(function (v, j) { if (v !== null && v !== undefined) g.appendChild(s("circle", { cx: x(j), cy: yl(v), r: dotR, class: "apt-dot " + l.cls }, [s("title", { text: months[j] + " " + l.label + " " + won(v) })])); });
    });
    [0, Math.floor((n - 1) / 2), n - 1].forEach(function (j) {
      g.appendChild(s("text", { x: x(j), y: H - 7, "text-anchor": j === 0 ? "start" : j === n - 1 ? "end" : "middle", class: "apt-axis", text: months[j] }));
    });
    var legend = h("ul", { class: "apt-legend" }, lines.filter(function (l) { return l.vals.some(function (v) { return v !== null && v !== undefined; }); })
      .map(function (l) { return h("li", null, [h("span", { class: "apt-sw " + l.cls }), l.label + "(왼쪽)"]); })
      .concat([h("li", null, [h("span", { class: "apt-sw apt-m-sw-bar" }), barLabel + "(막대)"])]));
    var box = g;
    if (window.AptChartHover) box = window.AptChartHover.attach(g, { W: W, H: H, x0: Lp, x1: W - R, y0: T, y1: H - B, n: n, xOf: x,
      rows: function (j) {
        var items = [];
        lines.forEach(function (l) { var v = l.vals[j]; if (v !== null && v !== undefined) items.push({ label: l.label, value: won(v), cls: l.cls, y: yl(v) }); });
        if (bars[j]) items.push({ label: barLabel, value: bars[j] + "건", cls: "apt-m-sw-bar" });
        return { title: months[j], items: items };
      } });
    return h("div", null, [box, legend]);
  }
  /* 지역 차트: 거래량 막대 + 매매 평당가, (단지 집계 지역은) 전세 평당가 */
  function regionChart(r) {
    var box = h("div", { class: "apt-m-chartbox" });
    function draw() {
      clear(box);
      var months = periodMonths(), hr = (M.hist && M.hist.regions[r.code]) || {};
      var row = function (m) { return hr[m] || null; };
      var bars = series(months, function (i) { return r.monthly[i] ? r.monthly[i].n : null; }, function (m) { return row(m) ? row(m)[0] : null; });
      var ppp = series(months, function (i) { return r.monthly[i] ? r.monthly[i].ppp : null; }, function (m) { return row(m) ? row(m)[2] : null; });
      var jp = series(months, function (i) { return r.monthly[i] ? r.monthly[i].jp : null; }, function (m) { return row(m) ? row(m)[3] : null; });
      box.appendChild(periodBar(draw));
      box.appendChild(comboChart(months, bars, [{ vals: ppp, label: "매매 평당가 중위", cls: "apt-c1" }, { vals: jp, label: "전세 평당가 중위", cls: "apt-c0" }], "거래량"));
      var note = histNote(months, true); if (note) box.appendChild(note);
    }
    draw();
    return box;
  }
  /* 단지 차트: 거래 건수 막대 + 매매·전세 월 중위 */
  function complexChart(c, z) {
    var box = h("div", { class: "apt-m-chartbox" });
    function draw() {
      clear(box);
      var months = periodMonths(), hz = (M.hist && M.hist.cx[c.id] && M.hist.cx[c.id][String(z.area)]) || {}, base = (M.hist && M.hist.meta.base) || "2016-01";
      function pick(rows, k) { var by = {}; (rows || []).forEach(function (x) { by[x[0]] = x; }); return function (m) { var x = by[histIdx(m, base)]; return x ? x[k] : null; }; }
      var bars = series(months, function (i) { return z.t ? z.t[i] : null; }, pick(hz.t, 2));
      var mm = series(months, function (i) { return z.m[i]; }, pick(hz.t, 1));
      var jj = series(months, function (i) { return z.j ? z.j[i] : null; }, pick(hz.j, 1));
      box.appendChild(periodBar(draw));
      box.appendChild(comboChart(months, bars, [{ vals: mm, label: "매매 월 중위", cls: "apt-c1" }, { vals: jj, label: "전세 월 중위", cls: "apt-c0" }], "매매 건수"));
      var note = histNote(months, !!(hz.t || hz.j)); if (note) box.appendChild(note);
    }
    draw();
    return box;
  }

  function selectRegion(code, props) {
    var r = M.region[code];
    M.sel = { type: "region", id: code };
    restyle();
    var p = panel();
    var nm = r ? r.label : props ? props.sidonm + " " + props.sggnm : code;
    p.appendChild(h("h3", { class: "apt-m-h" }, [nm + " ", r && r.grade ? h("span", { class: "apt-grade", "data-g": Math.floor(r.grade), text: "구 전체 " + gradeText(r.grade) }) : null]));
    var list = gradeList(code);
    if (list.length) {
      p.appendChild(h("p", { class: "apt-m-sub", text: "이 구의 동별 급지 (실거래 기준)" }));
      p.appendChild(h("p", { class: "apt-m-grades" }, list.map(function (x, i) {
        return h("span", null, [(i ? " · " : "") + x.place + " ", h("b", { text: gradeText(x.grade) })]);
      })));
    }
    if (!r) {
      p.appendChild(h("p", { class: "ru-muted", text: "이 지역은 아직 실거래 지표가 없다. 다음 데이터 갱신(매일)에 채워진다." }));
      return;
    }
    p.appendChild(h("div", { class: "apt-m-stats" }, [
      stat("6개월 중위 평당가", won(r.ppp6), "1년 전 대비 " + pct(r.ppp_yoy, true)),
      stat("12개월 거래", (r.n12 || 0).toLocaleString("ko-KR") + "건", "전년 대비 " + pct(r.yoy, true)),
      stat("해제 거래 비율", pct(r.cancel_ratio), r.newhigh_ratio !== null && r.newhigh_ratio !== undefined ? "신고가 비율 " + pct(r.newhigh_ratio) : null)]));
    p.appendChild(regionChart(r));
    var cxs = M.S.market.complexes.filter(function (c) { return c.sgg === code; });
    var bands = sizeBands(cxs);
    if (bands.length) {
      p.appendChild(h("p", { class: "apt-m-sub", text: "평형대별 6개월 중위 시세 (이 구 단지 실거래)" }));
      p.appendChild(h("div", { class: "ru-table-wrap" }, [h("table", { class: "ru-table apt-m-table" }, [
        h("thead", null, [h("tr", null, ["평형대", "매매 중위", "평당가", "전세 중위", "6개월 거래"].map(function (t, i) { return h("th", { scope: "col", class: i ? "num" : null, text: t }); }))]),
        h("tbody", null, bands.map(function (b) { return h("tr", null, [h("td", { text: b.label }), h("td", { class: "num", text: won(b.med) }), h("td", { class: "num", text: won(b.ppp) }), h("td", { class: "num", text: won(b.jeonse) }), h("td", { class: "num", text: b.n + "건" })]); }))])]));
    }
    if (cxs.length) {
      p.appendChild(h("p", { class: "apt-m-sub", text: "이 지역 단지 (거래 많은 순)" }));
      cxs.sort(function (a, b) { return tot(b) - tot(a); });
      p.appendChild(h("ul", { class: "apt-m-list" }, cxs.slice(0, 12).map(function (c) {
        var b = h("button", { type: "button", class: "apt-m-link", text: c.name });
        b.addEventListener("click", function () { selectComplex(c.id, true); });
        return h("li", null, [b, h("span", { text: place(c.sgg, c.umd) + " · " + tot(c) + "건" })]);
      })));
    } else {
      p.appendChild(h("p", { class: "ru-muted", text: "이 지역은 지역 단위 거래량·평당가와 동별 급지만 보여 준다. 단지별 시세와 한계 시세 계산은 " + M.S.config.regions.map(function (x) { return x.name; }).join("·") + " 단지만 대상이다." }));
    }
  }
  /* 한 구의 동 급지(같은 급지의 동은 하나로 묶음), 높은 급지 순 */
  function gradeList(code) {
    var by = {};
    M.S.grades.forEach(function (g) {
      if (g.sgg !== code || !g.umd || g.umd === "*" || g.name) return;
      var k = String(g.grade), u = g.umd.replace(/\d+가$/, "");
      by[k] = by[k] || []; if (by[k].indexOf(u) < 0) by[k].push(u);
    });
    return Object.keys(by).map(function (k) { return { grade: Number(k), place: gu(code) + " " + by[k].join("·") }; })
      .sort(function (a, b) { return a.grade - b.grade; });
  }
  /* 평형대별 시세: 단지·평형마다 6개월 중위가를 거래 건수로 가중한 중앙값. 평당가도 같은 방식(3.3㎡당). */
  var BANDS = [["60㎡ 이하", 0, 60.5], ["60~85㎡", 60.5, 85.5], ["85~135㎡", 85.5, 135.5], ["135㎡ 초과", 135.5, 1e9]];
  function wmed(pts) {
    var n = 0; pts.forEach(function (x) { n += x[1]; });
    if (!n) return null;
    pts.sort(function (a, b) { return a[0] - b[0]; });
    var acc = 0; for (var i = 0; i < pts.length; i++) { acc += pts[i][1]; if (acc >= n / 2) return pts[i][0]; }
    return pts[pts.length - 1][0];
  }
  function sizeBands(cxs) {
    return BANDS.map(function (b) {
      var pm = [], pp = [], pj = [], n = 0;
      cxs.forEach(function (c) { c.sizes.forEach(function (z) {
        if (z.area < b[1] || z.area >= b[2]) return;
        if (z.med && z.n6) { pm.push([z.med, z.n6]); pp.push([z.med / z.area * 3.3058, z.n6]); n += z.n6; }
        if (z.jeonse && z.jn) pj.push([z.jeonse, z.jn]);
      }); });
      return { label: b[0], med: wmed(pm), ppp: pp.length ? Math.round(wmed(pp)) : null, jeonse: wmed(pj), n: n };
    }).filter(function (x) { return x.n >= 3; });
  }
  function tot(c) { return c.sizes.reduce(function (a, z) { return a + z.n24; }, 0); }

  function selectComplex(id, fly, area) {
    var c = M.S.byId[id];
    if (!c) return;
    M.sel = { type: "complex", id: id, area: area };
    restyle();
    if (fly && M.markers[id]) M.map.setView(M.markers[id].getLatLng(), Math.max(M.map.getZoom(), M.shapes && M.shapes.s && M.shapes.s[id] ? SHAPE_Z + 0.5 : 13));
    var z = c.sizes.filter(function (s2) { return s2.area === area; })[0] || c.sizes.filter(function (s2) { return s2.area >= 80 && s2.area <= 90; })[0] || c.sizes[c.sizes.length - 1];
    var p = panel();
    p.appendChild(h("h3", { class: "apt-m-h" }, [c.name + " ", h("span", { class: "apt-grade", "data-g": c.grade ? Math.floor(c.grade) : "", text: c.grade ? (c.g.own ? "단지 " : "동네 ") + Number(c.grade).toFixed(1) : "미정" }),
      c.g.own ? h("span", { class: "ru-small ru-muted", text: " 동네 " + (c.dongGrade ? Number(c.dongGrade).toFixed(1) : "미정") }) : c.grade ? h("span", { class: "ru-tag", text: "단지 거래 부족" }) : null]));
    p.appendChild(h("p", { class: "ru-muted", text: place(c.sgg, c.umd) + (c.built ? " · " + c.built + "년 준공" : "") + (c.hh ? " · " + c.hh.toLocaleString("ko-KR") + "세대" : "") + (M.bench[c.id] ? " · 기준 단지" : "") }));
    var ch = M.change[c.id] || cxChange(c), cw = chWindows();
    p.appendChild(h("p", { class: "apt-m-chline" }, [h("span", { class: "apt-m-dot apt-m-ch-" + chKey(ch.v) }),
      ch.v === null ? "시세 등락 판단 보류: 최근 6개월 " + ch.rn + "건, 그 전 6개월 " + ch.pn + "건으로 거래가 적다(각각 " + CH_MIN + "건 이상일 때 계산)."
        : "㎡당 시세 " + pct(ch.v, true) + " (" + cw.recent + " " + ch.rn + "건, " + cw.prev + " " + ch.pn + "건 비교)"]));
    complexActions(p, c, z);
    // 평형별 시세: 평형마다 6개월 중위·평당가·전세 중위를 한 표로. 평형을 누르면 아래 값과 그래프가 그 평형으로 바뀐다.
    p.appendChild(h("p", { class: "apt-m-sub", text: "평형별 시세 (평형을 누르면 아래 그래프가 바뀐다)" }));
    var sb = h("tbody");
    c.sizes.forEach(function (s2) {
      var b = h("button", { type: "button", class: "apt-m-chip" + (s2 === z ? " apt-m-chip-on" : ""), "aria-pressed": s2 === z ? "true" : "false", text: s2.area + "㎡" });
      b.addEventListener("click", function () { selectComplex(id, false, s2.area); });
      var ref = s2.med ? s2.med : s2.last ? s2.last.price : null;
      sb.appendChild(h("tr", { class: s2 === z ? "apt-m-row-on" : null }, [h("td", null, [b]),
        h("td", { class: "num" }, [s2.med ? won(s2.med) : s2.last ? h("span", { class: "ru-muted", text: "마지막 " + won(s2.last.price) }) : "–"]),
        h("td", { class: "num", text: ref ? won(Math.round(ref / s2.area * 3.3058)) : "–" }),
        h("td", { class: "num", text: won(s2.jeonse) }),
        h("td", { class: "num", text: (s2.n6 || 0) + "건" })]));
    });
    p.appendChild(h("div", { class: "ru-table-wrap" }, [h("table", { class: "ru-table apt-m-table apt-m-sizes" }, [
      h("thead", null, [h("tr", null, ["평형", "6개월 중위", "평당가", "전세 중위", "6개월 거래"].map(function (t, i) { return h("th", { scope: "col", class: i ? "num" : null, text: t }); }))]), sb])]));
    p.appendChild(h("div", { class: "apt-m-stats" }, [
      stat("6개월 중위", won(z.med), "거래 " + z.n6 + "건"),
      stat("마지막 실거래", z.last ? won(z.last.price) : "–", z.last ? z.last.date : null),
      stat("전세 중위", won(z.jeonse), z.jeonse && z.med ? "전세가율 " + pct(z.jeonse / z.med) : null)]));
    // 월별 값과 최근 거래는 그 지역 파일을 받은 뒤 그린다.
    var later = h("div", null, [h("p", { class: "ru-muted ru-small", text: "월별 시세를 불러오는 중" })]);
    p.appendChild(later);
    M.S.detail(c.sgg).then(function () { clear(later); complexMore(later, c, z); })
      .catch(function () { clear(later).appendChild(h("p", { class: "ru-muted", text: "월별 시세를 불러오지 못했다. 다시 눌러 달라." })); });
  }
  function complexMore(p, c, z) {
    p.appendChild(complexChart(c, z));
    var rec = (c.recent || []).filter(function (t) { return t[1] === z.area; });
    if (!rec.length) rec = c.recent || [];
    if (rec.length) {
      p.appendChild(h("p", { class: "apt-m-sub", text: "최근 실거래(해제 제외, 직거래는 시세 계산에서 뺌)" }));
      var tb = h("table", { class: "ru-table apt-m-table" }, [h("thead", null, [h("tr", null, ["계약일", "전용", "층", "거래가"].map(function (t) { return h("th", { scope: "col", class: t === "거래가" ? "num" : null, text: t }); }))])]);
      var body = h("tbody");
      rec.forEach(function (t) { body.appendChild(h("tr", null, [h("td", { text: t[0] }), h("td", { text: t[1] + "㎡" }), h("td", { text: t[2] === null || t[2] === undefined ? "–" : t[2] + "층" }), h("td", { class: "num" }, [won(t[3]), t[4] ? h("span", { class: "ru-tag", text: "직거래" }) : null])])); });
      tb.appendChild(body);
      p.appendChild(h("div", { class: "ru-table-wrap" }, [tb]));
    }
  }
  function complexActions(p, c, z) {
    var id = c.id;
    var actions = [["my", "지금 집으로"], ["t", "비교할 집으로"]].map(function (x) {
      var go = h("button", { type: "button", class: "ru-btn", text: x[1] });
      go.addEventListener("click", function () { if (M.exitFull) M.exitFull(); sheet(false); M.S.setHome(x[0], c, z.area); });
      return go;
    });
    if (window.AptFav) {
      var on = window.AptFav.has(id);
      var fav = h("button", { type: "button", class: "ru-btn apt-m-favbtn", "aria-pressed": on ? "true" : "false", text: on ? "★ 관심 단지에서 빼기" : "☆ 관심 단지에 담기" });
      fav.addEventListener("click", function () { if (window.AptFav.has(id)) window.AptFav.remove(id); else window.AptFav.add(id, z.area, c.name); });
      actions.push(fav);
    }
    p.appendChild(h("div", { class: "apt-m-actions" }, actions));
    var pl = M.places && M.places.p && M.places.p[id];
    var shp = M.shapes && M.shapes.s && M.shapes.s[id];
    p.appendChild(h("p", { class: "apt-m-note", text: shp
      ? "지도의 윤곽은 OpenStreetMap에서 이름이 1대1로 맞은 이 단지의 실제 경계다(크게 확대하면 점 대신 보인다)."
      : pl
      ? "지도의 점은 OpenStreetMap에서 같은 이름으로 찾은 단지 위치다" + (pl[2] === 2 ? "(이름 일부가 맞은 경우라 확인이 필요하다)." : ".")
      : "OpenStreetMap에서 이 단지를 찾지 못해 점을 동 안 어딘가에 놓았다. 정확한 단지 위치가 아니다." }));
  }

  /* ── 검색: 페이지에 있는 시군구·행정동·단지 이름 ─────────── */
  function nrm(t) { return String(t || "").replace(/\s+/g, "").toLowerCase(); }
  function buildIndex() {
    var idx = [];
    Object.keys(M.names).forEach(function (code) {
      if (!M.sggCenter[code]) return;
      idx.push({ kind: "지역", label: M.names[code], sub: "", key: nrm(M.names[code]) + "|" + nrm(gu(code)), go: function () { selectRegion(code); fitCodes([code]); } });
    });
    M.dong.eachLayer(function (l) {
      var pr = l.feature.properties, nm = pr.adm_nm.split(" ").pop(), sgg = pr.sgg;
      idx.push({ kind: "동", label: place(sgg, nm), sub: "", key: nrm(nm) + "|" + nrm(place(sgg, nm)),
        go: function () {
          if (M.metric !== "grade") { var r = document.querySelector('input[name="mapMetric"][value="grade"]'); if (r) { r.checked = true; M.metric = "grade"; restyle(); } }
          M.map.fitBounds(l.getBounds(), { padding: [24, 24], maxZoom: 14 });
          selectRegion(sgg);
        } });
    });
    M.S.market.complexes.forEach(function (c) {
      idx.push({ kind: "단지", label: c.name, sub: place(c.sgg, c.umd) + (c.hh ? " · " + c.hh.toLocaleString("ko-KR") + "세대" : ""), key: nrm(c.name), n: tot(c),
        go: function () { selectComplex(c.id, true); } });
    });
    M.index = idx;
  }
  function searchHits(q) {
    var k = nrm(q);
    if (!k) return [];
    var rank = { "지역": 0, "동": 1, "단지": 2 };
    return M.index.filter(function (x) { return x.key.indexOf(k) >= 0; })
      .map(function (x) { return { x: x, s: (x.key.indexOf(k) === 0 ? 0 : 10) + rank[x.kind] }; })
      .sort(function (a, b) { return a.s - b.s || (b.x.n || 0) - (a.x.n || 0) || (a.x.label < b.x.label ? -1 : 1); })
      .slice(0, 8).map(function (y) { return y.x; });
  }
  function bindSearch() {
    var q = $("apt-map-q"), list = $("apt-map-hits");
    if (!q || !list) return;
    buildIndex();
    var hits = [], on = -1;
    function close() { list.hidden = true; q.setAttribute("aria-expanded", "false"); q.removeAttribute("aria-activedescendant"); on = -1; }
    function pick(x) { if (!x) return; q.value = x.label; close(); x.go(); }
    function mark() {
      Array.prototype.forEach.call(list.children, function (li, i) { li.setAttribute("aria-selected", i === on ? "true" : "false"); });
      if (on >= 0) q.setAttribute("aria-activedescendant", "apt-map-hit-" + on); else q.removeAttribute("aria-activedescendant");
    }
    function show() {
      hits = searchHits(q.value); on = -1; clear(list);
      if (!q.value.trim()) { close(); return; }
      if (!hits.length) list.appendChild(h("li", { class: "apt-m-hit-none", text: "맞는 지역·동·단지가 없다" }));
      hits.forEach(function (x, i) {
        var li = h("li", { id: "apt-map-hit-" + i, role: "option", class: "apt-m-hit", "aria-selected": "false" },
          [h("span", { class: "apt-m-hit-kind", text: x.kind }), h("span", { class: "apt-m-hit-name", text: x.label }), x.sub ? h("span", { class: "apt-m-hit-sub", text: x.sub }) : null]);
        li.addEventListener("mousedown", function (e) { e.preventDefault(); pick(x); });
        list.appendChild(li);
      });
      list.hidden = false; q.setAttribute("aria-expanded", "true");
    }
    q.addEventListener("input", show);
    q.addEventListener("focus", function () { if (q.value.trim()) show(); });
    q.addEventListener("blur", function () { setTimeout(close, 100); });
    q.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" && hits.length) { on = (on + 1) % hits.length; mark(); e.preventDefault(); }
      else if (e.key === "ArrowUp" && hits.length) { on = (on - 1 + hits.length) % hits.length; mark(); e.preventDefault(); }
      else if (e.key === "Enter") { pick(hits[on >= 0 ? on : 0]); e.preventDefault(); }
      else if (e.key === "Escape") { close(); }
    });
  }

  // 관심 단지 목록에서 "지도"를 누르면 지도로 올라가 그 단지를 연다.
  window.AptMap = {
    showComplex: function (id, area) {
      if (!M.map) return;
      var st = $("apt-map-stage");
      if (st && st.scrollIntoView) st.scrollIntoView({ behavior: "smooth", block: "start" });
      selectComplex(id, true, area);
    }
  };

  /* ── 시작 ───────────────────────────────────────────── */
  function start(S) {
    if (M.S || !$("apt-map")) return;
    prepare(S);
    // 역 자료는 없어도 지도는 그린다(교통 지표만 빈다).
    var transit = fetch("/apt/data/transit.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    var places = fetch("/apt/data/places.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    var shapes = fetch("/apt/data/shapes.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    Promise.all([getGeo("sgg.json"), getGeo("sido.json"), getGeo("dong.json"), transit, places, shapes])
      .then(function (g) { M.geo = { sgg: g[0], sido: g[1], dong: g[2] }; M.transit = g[3]; M.places = g[4]; M.shapes = g[5]; build(); bindControls(); bindSearch(); bindFullscreen(); })
      .catch(function (e) { if (window.console) console.error(e); $("apt-map").textContent = "지도를 그리지 못했다: " + (e.message || e); });
  }
  if (window.AptData) start(window.AptData);
  document.addEventListener("apt:data", function (e) { start(e.detail); });
})();

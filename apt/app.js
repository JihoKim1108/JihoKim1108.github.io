/* 급지 비교 화면. 데이터: /apt/data/*.json. 급지는 실거래로 계산(calc.js computeGrades). 계산: calc.js(AptCalc). 금액 단위 만원. */
(function () {
  "use strict";
  var C = window.AptCalc;
  var BASE = "/apt/data/";
  var STORE = "apt.inputs.v1";
  var DEFAULTS = { minArea: 59, rate: 4.2, moving: 500, toheo: "keep", order: "sell_first" };
  var S = { market: null, policy: null, config: null, grades: [], byLabel: {}, byId: {}, regionName: {}, scTarget: null };

  /* ── dom helpers ─────────────────────────────────────── */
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

  function won(v) {
    if (v === null || v === undefined || isNaN(v)) return "–";
    var neg = v < 0, a = Math.abs(Math.round(v)), eok = Math.floor(a / 10000), man = a % 10000, out;
    if (eok && man) out = eok + "억 " + man.toLocaleString("ko-KR") + "만";
    else if (eok) out = eok + "억";
    else out = man.toLocaleString("ko-KR") + "만";
    return (neg ? "−" : "") + out;
  }
  function pct(v) { return v === null || v === undefined ? "–" : (v * 100).toFixed(1) + "%"; }
  function signed(v) { return v === null || v === undefined ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + won(Math.abs(v)); }

  /* 급지는 소수점(1.0이 가장 높음, 5.0이 가장 낮음). */
  function gradeText(g) { return Number(g).toFixed(1) + "급지"; }
  /* 지역 이름은 구와 동을 붙여서: 서초구 반포동, 수지구 풍덕천동, 과천시 별양동 */
  function place(sgg, umd) {
    var r = String(S.regionName[sgg] || "").split(" ").pop();
    return (r ? r + " " : "") + (umd || "");
  }

  /* ── load ────────────────────────────────────────────── */
  function getJSON(name) { return fetch(BASE + name, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error(name + " " + r.status); return r.json(); }); }
  function load() {
    Promise.all([getJSON("market.json"), getJSON("policy.json"), getJSON("config.json")])
      .then(function (res) {
        S.market = res[0]; S.policy = res[1]; S.config = res[2];
        // 지도와 지역 표는 수도권(서울 11, 인천 28, 경기 41)만 쓴다. 예전 데이터에 남은 지방 지역은 여기서 뺀다.
        var cap = function (code) { return /^(11|28|41)/.test(String(code)); };
        S.market.regions = (S.market.regions || []).filter(function (r) { return cap(r.code); });
        S.market.complexes = (S.market.complexes || []).filter(function (c) { return cap(c.sgg); });
        if (S.market.dongs) S.market.dongs = S.market.dongs.filter(function (d) { return cap(d.sgg); });
        // 급지: 84㎡ 환산 실거래 중위가 하나로 동·구 급지를 계산한다(calc.js priceGrade·computeGrades).
        S.grades = C.computeGrades(S.market);
        (S.config.map_regions || []).concat(S.config.regions).forEach(function (r) { S.regionName[r.code] = r.name; });
        S.market.complexes.forEach(function (c) {
          c.grade = C.gradeOf(S.grades, c);
          c.place = place(c.sgg, c.umd);
          var label = c.name + " · " + c.place;
          c.label = label; S.byLabel[label] = c; S.byId[c.id] = c;
          // 예전 표기(단지 · 동 · 구)로 저장된 입력도 찾는다.
          var old = c.name + " · " + c.umd + " · " + (S.regionName[c.sgg] || c.sgg);
          if (!S.byLabel[old]) S.byLabel[old] = c;
        });
        renderGrades();
        var dl = clear($("apt-complex-list"));
        S.market.complexes.forEach(function (c) { dl.appendChild(h("option", { value: c.label })); });
        showMeta();
        showPolicyStatus();
        restore();
        bind();
        render();
        window.AptData = S;
        try { document.dispatchEvent(new CustomEvent("apt:data", { detail: S })); } catch (e) { /* old browser */ }
      })
      .catch(function (e) {
        $("apt-data-pill").textContent = "데이터를 불러오지 못했다";
        $("apt-data-pill").setAttribute("data-state", "warn");
        $("apt-data-when").textContent = String(e.message || e);
      });
  }

  function showMeta() {
    var m = S.market.meta, pill = $("apt-data-pill");
    $("apt-sample").hidden = !m.sample;
    if (m.sample) { pill.textContent = "예시 데이터"; pill.setAttribute("data-state", "warn"); }
    else { pill.textContent = "국토부 실거래"; pill.setAttribute("data-state", "ok"); }
    $("apt-data-when").textContent = "계약월 " + m.trade_from + " ~ " + m.end_ym + " · 갱신 " + m.generated_at.replace("T", " ").slice(0, 16);
    // 한계 시세 계산에 쓰는 지역이 실패했을 때만 눈에 띄게 알린다. 나머지는 갱신 시각 옆에 작게 적는다.
    var detail = {}, stale = m.stale_regions || [];
    (S.config.regions || []).forEach(function (r) { detail[r.code] = 1; });
    var main = stale.filter(function (c) { return detail[c]; }), side = stale.filter(function (c) { return !detail[c]; });
    $("apt-warn").hidden = !main.length;
    if (main.length) $("apt-warn-text").textContent = "한계 시세 계산에 쓰는 " + staleText(main);
    var notes = (side.length ? [staleText(side)] : []).concat((m.warnings || []).filter(function (w) {
      // 지역 실패는 위에서 이름으로 적었고, 예전 형식의 오류 원문은 화면에 싣지 않는다.
      return !/^\d{5}|이전 값을 표시|시군구 \d+곳|Error|Exception/.test(w);
    }));
    $("apt-data-note").textContent = notes.join(" ");
  }
  function staleText(codes) {
    var names = codes.map(function (c) { return S.regionName[c] || c; });
    var who = names.length > 3 ? names.slice(0, 3).join("·") + " 등 " + names.length + "곳" : names.join("·");
    var last = who.charCodeAt(who.length - 1), batchim = last >= 0xAC00 && (last - 0xAC00) % 28 > 0;
    return who + (batchim ? "은" : "는") + " 새 데이터를 받지 못해 이전 값을 표시합니다.";
  }
  function todayISO() { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  /* 토허 만료 30일 전부터, 그리고 만료 뒤에 자동으로 경고한다. 정책 파일은 사람이 고치기 때문이다. */
  function showPolicyStatus() {
    var st = C.policyStatus(S.policy, todayISO()), box = $("apt-policy-warn");
    box.hidden = st.state === "ok";
    box.setAttribute("data-state", st.state);
    if (st.state === "ok") return;
    $("apt-policy-warn-title").textContent = st.state === "expired" ? "정책 정보가 오래됨" : "곧 만료, 정책 확인 필요";
    $("apt-policy-warn-text").textContent = st.state === "expired"
      ? "토지거래허가구역 지정이 " + st.until + "에 끝난 것으로 적혀 있다. 아래 계산은 그 전 정책 기준이다."
      : "토지거래허가구역 지정이 " + st.until + "에 끝난다(" + st.days + "일 남음). 연장 여부를 확인해야 한다.";
  }

  /* ── inputs ──────────────────────────────────────────── */
  var NUMS = ["myArea", "sellPrice", "existingLoan", "myJeonse", "capGainsTax", "cash", "income", "otherDebtPay", "rate", "moving", "minArea", "tPrice"];
  function forms() { return [$("apt-form"), $("apt-target")]; }
  function read() {
    var u = {};
    forms().forEach(function (f) {
      Array.prototype.forEach.call(f.elements, function (el) {
        if (!el.name) return;
        if (el.type === "radio") { if (el.checked) u[el.name] = el.value; }
        else if (el.type === "checkbox") u[el.name] = el.checked;
        else u[el.name] = el.value;
      });
    });
    var o = document.querySelector('input[name="order"]:checked');
    u.order = o ? o.value : "sell_first";
    NUMS.forEach(function (k) { u[k] = u[k] === "" || u[k] === undefined ? null : Number(u[k]); });
    return u;
  }
  function save(u) { try { localStorage.setItem(STORE, JSON.stringify(u)); } catch (e) { /* private mode */ } }
  function restore() {
    var u = DEFAULTS;
    try { var t = localStorage.getItem(STORE); if (t) u = Object.assign({}, DEFAULTS, JSON.parse(t)); } catch (e) { /* ignore */ }
    forms().concat([document.querySelector(".apt-tabs")]).forEach(function (f) {
      Array.prototype.forEach.call(f.querySelectorAll("input,select"), function (el) {
        var v = u[el.name];
        if (v === undefined || v === null) return;
        if (el.type === "radio") el.checked = String(v) === el.value;
        else if (el.type === "checkbox") el.checked = !!v;
        else if (el.tagName !== "SELECT") el.value = v;
      });
    });
    fillAreas(u.tArea);
  }
  function fillAreas(want) {
    var sel = $("apt-target").elements.tArea, c = S.byLabel[$("apt-target").elements.tComplex.value];
    clear(sel);
    if (!c) { sel.appendChild(h("option", { value: "", text: "단지를 먼저 고르기" })); return; }
    c.sizes.forEach(function (z) { sel.appendChild(h("option", { value: z.area, text: z.area + "㎡" + (z.med ? " · " + won(z.med) : " · 최근 거래 없음") })); });
    var pick = c.sizes.filter(function (z) { return String(z.area) === String(want); })[0] ||
      c.sizes.reduce(function (a, b) { return Math.abs(b.area - 84) < Math.abs(a.area - 84) ? b : a; });
    sel.value = pick.area;
  }

  var timer = null;
  function bind() {
    var schedule = function () { window.clearTimeout(timer); timer = window.setTimeout(render, 120); };
    forms().forEach(function (f) { f.addEventListener("input", schedule); f.addEventListener("change", schedule); f.addEventListener("submit", function (e) { e.preventDefault(); }); });
    $("apt-target").elements.tComplex.addEventListener("change", function () { fillAreas(); S.scTarget = null; render(); });
    document.querySelector(".apt-tabs").addEventListener("change", render);
  }

  /* ── shared derived values ───────────────────────────── */
  function policyNow(u) { return C.effectivePolicy(S.policy, u.toheo === "off"); }
  function size(c, area) { return c && c.sizes.filter(function (z) { return z.area === Number(area); })[0]; }
  function myHome(u) {
    var c = S.byLabel[u.myComplex];
    if (!c) return null;
    var z = size(c, u.myArea) || c.sizes.reduce(function (a, b) { return Math.abs(b.area - (u.myArea || 84)) < Math.abs(a.area - (u.myArea || 84)) ? b : a; });
    return { c: c, z: z };
  }
  function userObj(u) {
    var my = myHome(u);
    var sellPrice = u.sellPrice !== null ? u.sellPrice : (my && my.z.med) || 0;
    return Object.assign({}, u, { sellPrice: sellPrice, cash: u.cash || 0, homeSgg: my ? my.c.sgg : null });
  }
  function calcOpts(u) { return { moving: u.moving || 0, income: u.income || 0, otherDebtPay: u.otherDebtPay || 0, rate: u.rate || 4 }; }
  /* 후보 거르기: 6개월 3건 이상, 단지 24개월 20건 이상, 지역 평당가의 60% 이상(calc.js candidateOk) */
  function filterOpts() {
    var rp = {};
    (S.market.regions || []).forEach(function (r) { if (r.ppp6) rp[r.code] = r.ppp6; });
    return { minN6: 3, minTrades24: 20, minPppRatio: 0.6, regionPpp: rp };
  }
  function medCell(z, price) { return [won(price), h("span", { class: "ru-muted ru-small", text: " · " + (z.n6 || 0) + "건" })]; }

  function kpi(label, value, src) {
    return h("div", { class: "ru-kpi" }, [h("span", { class: "ru-kpi-label", text: label }), h("span", { class: "ru-kpi-value", text: value }), src ? h("span", { class: "ru-kpi-src", text: src }) : null]);
  }
  function chipGrade(g) {
    return h("span", { class: "apt-grade", "data-g": g ? Math.floor(g) : "", text: g ? gradeText(g) : "미정" });
  }
  function gradeLabel(c) { return c.grade ? gradeText(c.grade) : "미정"; }
  function gradeOfX(x) { return gradeText(x.grade); }
  /* 동별 급지 표(방법 설명 안): 계산에 쓴 84㎡ 환산가와 거래 건수까지 보여 줘 누구나 다시 계산할 수 있게 한다. */
  function renderGrades() {
    var out = $("apt-grades-out");
    if (!out) return;
    clear(out);
    var rows = S.grades.filter(function (g) { return g.umd && g.umd !== "*"; })
      .sort(function (a, b) { return a.grade - b.grade || b.p84 - a.p84; });
    if (!rows.length) { out.appendChild(h("p", { class: "ru-muted", text: "급지를 계산한 동이 없다." })); return; }
    var done = {}, left = {};
    rows.forEach(function (g) { done[g.sgg + "|" + g.umd] = 1; });
    S.market.complexes.forEach(function (c) { if (!done[c.sgg + "|" + c.umd]) left[place(c.sgg, c.umd)] = 1; });
    out.appendChild(table(["동", "급지", "84㎡ 환산 중위가", "거래"], rows.map(function (g) {
      return h("tr", null, [
        h("td", { "data-label": "동", text: place(g.sgg, g.umd) }),
        h("td", { "data-label": "급지" }, [chipGrade(g.grade)]),
        h("td", { class: "num", "data-label": "84㎡ 환산", text: won(g.p84) }),
        h("td", { class: "num", "data-label": "거래", text: g.n + "건 · " + g.win + "개월" })]);
    }), "실거래로 급지를 계산한 동 " + rows.length + "곳"));
    var l = Object.keys(left);
    if (l.length) out.appendChild(h("p", { class: "ru-muted ru-small", text: "최근 12개월 거래가 5건이 안 돼 미정으로 둔 동 " + l.length + "곳: " + l.join(", ") }));
  }
  function lowTag(z) { return z && z.n6 < 3 ? h("span", { class: "ru-tag", text: "표본 " + z.n6 + "건" }) : null; }

  /* ── render ──────────────────────────────────────────── */
  function render() {
    if (!S.market) return;
    var u = read(); save(u);
    var p = policyNow(u), user = userObj(u), my = myHome(u);
    var fundsSell = C.myFunds(user, "sell_first");

    var k = clear($("apt-kpis"));
    k.appendChild(kpi("내 자금(먼저 팔고 사기)", won(fundsSell.total), "보유 현금 + 매도가 − 대출 − 비용"));
    k.appendChild(kpi("지금 집 시세", my && my.z.med ? won(my.z.med) : (user.sellPrice ? won(user.sellPrice) : "–"),
      my && my.z.med ? my.c.name + " " + my.z.area + "㎡ 6개월 중위 · " + my.z.n6 + "건" : "매도 예상가 기준"));
    k.appendChild(kpi("지금 집 급지", my && my.c.grade ? gradeLabel(my.c) : "–", my ? my.c.place : "단지를 고르면 표시"));

    var target = renderLimit(u, p, user, my);
    renderBench(u, p, user, my, fundsSell);
    renderScenario(u, p, user, target);
    renderReach(u, p, user, fundsSell);
    renderScatter(u, my, target);
    renderVolume();
    renderPolicy(p);
  }

  function renderLimit(u, p, user, my) {
    var out = clear($("apt-limit-out"));
    var c = S.byLabel[u.tComplex], z = c && size(c, $("apt-target").elements.tArea.value);
    if (!c || !z) { out.appendChild(h("p", { class: "ru-muted", text: "비교할 단지를 고르면 결과가 나온다." })); return null; }
    if (!c.grade) { out.appendChild(h("p", { class: "ru-muted", text: "이 단지가 있는 동(" + c.place + ")은 최근 12개월 40~135㎡ 거래가 5건이 안 돼 급지를 정하지 않았다." })); return null; }
    var price = u.tPrice || z.med;
    if (!price) { out.appendChild(h("p", { class: "ru-muted", text: "이 평형은 최근 6개월 거래가 없다. 호가를 넣어 달라." })); return null; }
    var t = { sgg: c.sgg, umd: c.umd, name: c.name, area: z.area, price: price, grade: c.grade, jeonse: z.jeonse, label: c.label };
    var r = C.limitPrice(p, S.market.complexes, S.grades, t, Object.assign({ minArea: u.minArea || 0, gradeFor: function (x) { return x.grade; } }, calcOpts(u), filterOpts()));

    var k = h("div", { class: "ru-kpis", style: "--ru-kpi-n:3" });
    k.appendChild(kpi("이 집 필요 현금(실거주)", won(r.mine.cash), gradeLabel(c) + " · " + won(price) + " · 대출 " + won(r.mine.loan)));
    k.appendChild(kpi("총액 기준 한계 시세", r.byTotal ? won(r.byTotal.price) : "–", r.byTotal ? r.byTotal.c.name + " " + r.byTotal.s.area + "㎡ · " + gradeOfX(r.byTotal) : "상급지 후보 없음"));
    k.appendChild(kpi("현금 기준 한계", r.byCash ? won(r.byCash.cash) : "–", r.byCash ? r.byCash.c.name + " " + r.byCash.s.area + "㎡ · " + gradeOfX(r.byCash) : "상급지 후보 없음"));
    out.appendChild(k);

    var msg;
    if (!r.byTotal) msg = "등급표에서 이 집보다 높은 급지의 단지가 없다.";
    else if (r.cashSignal) msg = "이 집을 사는 데 드는 현금이면 " + r.byCash.c.name + " " + r.byCash.s.area + "㎡(" + gradeOfX(r.byCash) + ")를 살 수 있다. 호가가 한계 시세에 닿았다는 신호다.";
    else msg = "상급지에서 가장 적게 드는 곳(" + r.byCash.c.name + " " + r.byCash.s.area + "㎡)보다 필요 현금이 " + won(r.byCash.cash - r.mine.cash) + " 적다. 아직 한계 시세 아래다.";
    if (r.byTotal && r.totalSignal !== r.cashSignal) msg += " 총액과 현금 기준의 결론이 다르다. 집값 구간마다 대출 상한이 달라서 생기는 차이다.";
    out.appendChild(h("p", { class: "apt-signal", "data-on": r.cashSignal ? "1" : "0", text: msg }));

    if (r.list.length) {
      var rows = r.list.slice(0, 10).map(function (x) {
        var btn = h("button", { type: "button", class: "ru-btn apt-mini", text: "시나리오" });
        btn.addEventListener("click", function () { S.scTarget = { sgg: x.c.sgg, umd: x.c.umd, name: x.c.name, area: x.s.area, price: x.price, jeonse: x.s.jeonse, label: x.c.label, grade: x.grade }; render(); $("scenario").scrollIntoView(); });
        return h("tr", null, [
          h("td", { "data-label": "단지" }, [x.c.name + " ", h("span", { class: "ru-muted ru-small", text: x.c.place }), " ", lowTag(x.s)]),
          h("td", { "data-label": "급지" }, [chipGrade(x.grade)]),
          h("td", { class: "num", "data-label": "평형", text: x.s.area + "㎡" }),
          h("td", { class: "num", "data-label": "6개월 중위" }, medCell(x.s, x.price)),
          h("td", { class: "num", "data-label": "필요 현금", text: won(x.cash) }),
          h("td", { class: "num", "data-label": "이 집 대비", text: signed(x.cash - r.mine.cash) }),
          h("td", { class: "num", "data-label": "갭 모드", text: x.gapCash === null ? "토허" : won(x.gapCash) }),
          h("td", { "data-label": "" }, [btn])]);
      });
      out.appendChild(table(["단지", "급지", "평형", "6개월 중위", "필요 현금", "이 집 대비", "갭 모드", ""], rows,
        "상급지 후보 " + r.list.length + "개 중 필요 현금이 적은 10개. 6개월 거래 3건 이상, 24개월 거래 20건 이상인 단지만 넣고, 지역 평당가의 60%에 못 미치는 거래는 뺐다. '이 집 대비'가 0 이하면 이 집과 같은 현금이나 더 적은 현금으로 살 수 있다."));
    }
    return t;
  }

  function table(heads, rows, caption) {
    var numCols = { "평형": 1, "6개월 중위": 1, "필요 현금": 1, "이 집 대비": 1, "갭 모드": 1, "내 자금 대비": 1, "전세 중위": 1, "최근 12개월": 1, "전년 대비": 1, "해제 비율": 1, "신고가 비율": 1, "평당가": 1 };
    return h("div", { class: "ru-table-wrap" }, [h("table", { class: "ru-table ru-stack" }, [
      caption ? h("caption", { text: caption }) : null,
      h("thead", null, [h("tr", null, heads.map(function (t) { return h("th", { class: numCols[t] ? "num" : null, scope: "col", text: t }); }))]),
      h("tbody", null, rows)])]);
  }

  function benchList() {
    return S.config.benchmarks.map(function (b) {
      var c = S.byId[(S.market.benchmarks || {})[b.label]];
      return { b: b, c: c, z: c && size(c, b.area) };
    });
  }

  function renderBench(u, p, user, my, funds) {
    var out = clear($("apt-bench-out")), opts = calcOpts(u);
    var rows = benchList().map(function (x) {
      if (!x.c || !x.z || !x.z.med) return h("tr", null, [h("td", { "data-label": "단지", text: x.b.label }), h("td", { colspan: "6", class: "ru-muted", text: "실거래 자료에서 찾지 못했거나 최근 6개월 거래가 없다" })]);
      var live = C.requiredCash(p, x.c.sgg, x.z.med, x.z.area, Object.assign({ mode: "live" }, opts));
      var gap = C.gapAllowed(p, x.c.sgg) && x.z.jeonse ? C.requiredCash(p, x.c.sgg, x.z.med, x.z.area, { mode: "gap", jeonse: x.z.jeonse }) : null;
      var diff = funds.total - live.cash;
      return h("tr", null, [
        h("td", { "data-label": "단지" }, [x.b.label + " ", lowTag(x.z)]),
        h("td", { class: "num", "data-label": "평형", text: x.z.area + "㎡" }),
        h("td", { class: "num", "data-label": "6개월 중위", text: won(x.z.med) }),
        h("td", { class: "num", "data-label": "전세 중위", text: x.z.jeonse ? won(x.z.jeonse) : "–" }),
        h("td", { class: "num", "data-label": "필요 현금", text: won(live.cash) }),
        h("td", { class: "num", "data-label": "내 자금 대비" }, [h("span", { class: "apt-diff", "data-pos": diff >= 0 ? "1" : "0", text: (diff >= 0 ? "여유 " : "부족 ") + won(Math.abs(diff)) })]),
        h("td", { class: "num", "data-label": "갭 모드", text: gap ? won(gap.cash) : "토허" })]);
    });
    out.appendChild(table(["단지", "평형", "6개월 중위", "전세 중위", "필요 현금", "내 자금 대비", "갭 모드"], rows,
      "내 자금은 먼저 팔고 사는 순서 기준. 갭 모드는 토허가 해제된 지역에서만 계산한다."));

    // chart: benchmark median − my home median, monthly
    var months = S.market.months || [];
    var mine = my && my.z && my.z.m;
    var lines = benchList().filter(function (x) { return x.z && x.z.m; }).map(function (x, i) {
      return { label: x.b.label, i: i, pts: x.z.m.map(function (v, j) { return v && (!mine || mine[j]) ? v - (mine ? mine[j] : 0) : null; }) };
    });
    S.benchChart = { months: months, lines: lines, title: mine ? "기준 단지 시세 − 지금 집 시세 (월별 중위)" : "기준 단지 월별 중위 시세 (지금 집을 고르면 차이로 바뀐다)" };
    drawBenchChart();
  }
  function drawBenchChart() {
    var c = S.benchChart, box = $("apt-bench-chart");
    if (!c || !box) return;
    clear(box);
    box.appendChild(h("h3", { text: c.title }));
    box.appendChild(lineChart(c.months, c.lines, box.clientWidth));
  }
  // y-axis labels: short 억/만 text, so the left margin can fit them
  function axisWon(v) {
    if (Math.abs(v) < 1e-6) return "0";
    var neg = v < 0, a = Math.abs(v), out;
    if (a >= 10000) { var e = a / 10000; out = (Math.abs(e - Math.round(e)) < 1e-9 ? Math.round(e) : e.toFixed(1)) + "억"; }
    else out = Math.round(a).toLocaleString("ko-KR") + "만";
    return (neg ? "−" : "") + out;
  }
  function niceStep(span) {
    var raw = span / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  }

  function lineChart(months, lines, boxW) {
    // draw at the box's real width so 11px labels stay 11px on phones
    var W = boxW > 0 ? Math.max(300, Math.min(960, Math.round(boxW))) : 720;
    var H = W < 520 ? 220 : 260, R = 12, T = 12, B = 28;
    var vals = [];
    lines.forEach(function (l) { l.pts.forEach(function (v) { if (v !== null) vals.push(v); }); });
    if (!vals.length || months.length < 2) return h("p", { class: "ru-muted", text: "그릴 데이터가 없다." });
    var lo = Math.min.apply(null, vals.concat([0])), hi = Math.max.apply(null, vals);
    if (hi - lo < 1000) hi = lo + 1000;
    var step = niceStep(hi - lo);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    var ticks = [];
    for (var tv = lo; tv <= hi + step / 2; tv += step) ticks.push(Math.round(tv));
    var labels = ticks.map(axisWon);
    var widest = Math.max.apply(null, labels.map(function (t) { return t.replace(/[억만]/g, "").length * 6.6 + (/[억만]/.test(t) ? 11 : 0); }));
    var L = Math.ceil(widest) + 12;
    var x = function (j) { return L + (W - L - R) * j / (months.length - 1); };
    var y = function (v) { return T + (H - T - B) * (1 - (v - lo) / (hi - lo)); };
    var g = s("svg", { viewBox: "0 0 " + W + " " + H, class: "apt-chart", role: "img", "aria-label": "월별 추이 그래프" });
    ticks.forEach(function (v, t) {
      g.appendChild(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "apt-grid" }));
      g.appendChild(s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", class: "apt-axis", text: labels[t] }));
    });
    if (lo < 0 && hi > 0) g.appendChild(s("line", { x1: L, x2: W - R, y1: y(0), y2: y(0), class: "apt-zero" }));
    [0, Math.floor((months.length - 1) / 2), months.length - 1].forEach(function (j) {
      g.appendChild(s("text", { x: x(j), y: H - 8, "text-anchor": j === 0 ? "start" : j === months.length - 1 ? "end" : "middle", class: "apt-axis", text: months[j] }));
    });
    lines.forEach(function (l) {
      var d = "", pen = false;
      l.pts.forEach(function (v, j) { if (v === null) { pen = false; return; } d += (pen ? "L" : "M") + x(j).toFixed(1) + "," + y(v).toFixed(1); pen = true; });
      g.appendChild(s("path", { d: d, class: "apt-line apt-c" + l.i }));
      l.pts.forEach(function (v, j) { if (v !== null) g.appendChild(s("circle", { cx: x(j), cy: y(v), r: 2.5, class: "apt-dot apt-c" + l.i }, [s("title", { text: l.label + " " + months[j] + " " + won(v) })])); });
    });
    var legend = h("ul", { class: "apt-legend" }, lines.map(function (l) { return h("li", null, [h("span", { class: "apt-sw apt-c" + l.i }), l.label]); }));
    var box = g;
    if (window.AptChartHover) box = window.AptChartHover.attach(g, { W: W, H: H, x0: L, x1: W - R, y0: T, y1: H - B, n: months.length, xOf: x,
      rows: function (j) {
        var items = [];
        lines.forEach(function (l) { var v = l.pts[j]; if (v !== null && v !== undefined) items.push({ label: l.label, value: won(v), cls: "apt-c" + l.i, y: y(v) }); });
        return { title: months[j], items: items };
      } });
    return h("div", null, [box, legend]);
  }

  function renderScenario(u, p, user, limitTarget) {
    var out = clear($("apt-sc-out"));
    var t = S.scTarget || limitTarget;
    if (!t) { out.appendChild(h("p", { class: "ru-muted", text: "위 한계 시세에서 비교할 집을 고르거나, 후보 표의 '시나리오' 버튼을 누르면 계산한다." })); return; }
    var order = u.order || "sell_first";
    var r = C.scenario(p, user, t, order);
    out.appendChild(h("p", null, [h("b", { text: "대상: " }), t.name + " " + t.area + "㎡ · " + won(t.price) + (t.grade ? " · " + gradeText(t.grade) : "")]));

    var grid = h("div", { class: "ru-grid-2" });
    // funds
    var f = h("div", { class: "ru-card" }, [h("h3", { text: "내 자금 " + won(r.funds.total) })]);
    f.appendChild(h("ul", { class: "apt-lines" }, r.funds.parts.filter(function (x) { return x[1]; }).map(function (x) { return h("li", null, [h("span", { text: x[0] }), h("span", { class: "num", text: signed(x[1]) })]); })));
    grid.appendChild(f);
    // need waterfall
    var n = r.need, steps = [["매수가", n.price], ["취득세 등", n.tax], ["중개보수", n.fee], ["이사·인테리어", n.moving], ["주담대", -n.loan]];
    var w = h("div", { class: "ru-card" }, [h("h3", { text: "필요 현금 " + won(n.cash) })]);
    w.appendChild(waterfall(steps, n.cash, r.funds.total));
    if (n.loanInfo) w.appendChild(h("p", { class: "ru-small ru-muted", text: "대출 한도 " + won(n.loan) + " = " + ({ ltv: "LTV", cap: "금액 상한", dsr: "DSR" })[n.loanInfo.by] + " 기준 (" + n.loanInfo.rule + ")" }));
    else if (order === "rent_out") w.appendChild(h("p", { class: "ru-small ru-muted", text: "지금 집을 팔지 않으면 주담대를 받을 수 없다고 보고 대출 0으로 계산했다." }));
    grid.appendChild(w);
    out.appendChild(grid);

    var sf = r.shortfall;
    out.appendChild(h("p", { class: "apt-signal", "data-on": sf <= 0 ? "1" : "0", text: sf <= 0 ? "이 순서로는 현금이 " + won(-sf) + " 남는다." : "이 순서로는 현금이 " + won(sf) + " 모자란다." }));

    // policy switch compare
    var keep = C.scenario(S.policy, user, t, order), off = C.scenario(C.effectivePolicy(S.policy, true), user, t, order);
    var cmp = h("div", { class: "ru-grid-2" }, [
      h("div", { class: "ru-card" }, [h("h3", { text: "현행 유지" }), h("p", { text: "실거주 필요 현금 " + won(keep.need.cash) + ". 전세 끼고 사기는 불가." })]),
      h("div", { class: "ru-card" }, [h("h3", { text: "해제 가정" }), h("p", { text: off.gap ? "실거주 " + won(off.need.cash) + " 또는 전세 끼고 " + won(off.gap.cash) + ". 차이 " + won(off.need.cash - off.gap.cash) + "이 전세 레버리지로 얻는 여유다." : "실거주 " + won(off.need.cash) + ". 이 평형의 최근 전세 거래가 없어 갭 모드를 계산하지 못했다." }),
        h("p", { class: "ru-small ru-muted", text: "조정대상지역·투기과열지구가 그대로라면 LTV 40%, 금액 상한, 소유권 이전 조건부 전세대출 금지는 남는다고 가정했다." })])]);
    out.appendChild(h("h3", { text: "토허가 해제된다면" }));
    out.appendChild(cmp);

    out.appendChild(h("h3", { text: "일정" }));
    out.appendChild(r.timeline.length ? h("ol", { class: "apt-timeline" }, r.timeline.map(function (x) { return h("li", null, [h("time", { datetime: x[0], text: x[0] }), " " + x[1]]); }))
      : h("p", { class: "ru-muted", text: "내 조건에 매수 잔금일을 넣으면 실거주 종료일과 처분 기한을 날짜로 계산한다." }));
    out.appendChild(h("h3", { text: "확인할 위험" }));
    out.appendChild(h("ul", null, r.risks.map(function (x) { return h("li", { text: x }); })));
  }

  function waterfall(steps, cash, funds) {
    var max = Math.max.apply(null, [steps[0][1], funds, cash].concat(1));
    var acc = 0, rows = [];
    steps.forEach(function (st) {
      if (!st[1]) return;
      var from = acc, to = acc + st[1]; acc = to;
      rows.push(bar(st[0], Math.min(from, to), Math.abs(st[1]), st[1] < 0 ? "neg" : "pos", signed(st[1])));
    });
    rows.push(bar("필요 현금", 0, cash, "total", won(cash)));
    rows.push(bar("내 자금", 0, Math.max(0, funds), "funds", won(funds)));
    function bar(label, start, len, kind, txt) {
      return h("div", { class: "apt-wf-row" }, [h("span", { class: "apt-wf-label", text: label }),
        h("span", { class: "apt-wf-track" }, [h("span", { class: "apt-wf-bar", "data-k": kind, style: "margin-left:" + (100 * Math.max(0, start) / max).toFixed(2) + "%;width:" + Math.max(0.5, 100 * len / max).toFixed(2) + "%" })]),
        h("span", { class: "apt-wf-val num", text: txt })]);
    }
    return h("div", { class: "apt-wf", role: "img", "aria-label": "필요 현금 구성" }, rows);
  }

  function renderReach(u, p, user, funds) {
    var out = clear($("apt-reach-out")), opts = calcOpts(u), fo = filterOpts(), list = [];
    S.market.complexes.forEach(function (c) {
      c.sizes.forEach(function (z) {
        if (!z.med || z.area < (u.minArea || 0) || !C.candidateOk(c, z, fo)) return;
        var r = C.requiredCash(p, c.sgg, z.med, z.area, Object.assign({ mode: "live" }, opts));
        if (r.cash <= funds.total) list.push({ c: c, z: z, cash: r.cash });
      });
    });
    list.sort(function (a, b) { return (a.c.grade || 9) - (b.c.grade || 9) || b.z.med - a.z.med; });
    if (!funds.total) { out.appendChild(h("p", { class: "ru-muted", text: "내 조건에 보유 현금이나 매도 예상가를 넣으면 계산한다." })); return; }
    if (!list.length) { out.appendChild(h("p", { class: "ru-muted", text: "내 자금으로 실거주 매수가 가능한 단지가 데이터 안에 없다." })); return; }
    out.appendChild(table(["단지", "급지", "평형", "6개월 중위", "필요 현금", "내 자금 대비"], list.slice(0, 20).map(function (x) {
      return h("tr", null, [h("td", { "data-label": "단지" }, [x.c.name + " ", h("span", { class: "ru-muted ru-small", text: x.c.place }), " ", lowTag(x.z)]),
        h("td", { "data-label": "급지" }, [chipGrade(x.c.grade)]), h("td", { class: "num", "data-label": "평형", text: x.z.area + "㎡" }),
        h("td", { class: "num", "data-label": "6개월 중위" }, medCell(x.z, x.z.med)), h("td", { class: "num", "data-label": "필요 현금", text: won(x.cash) }),
        h("td", { class: "num", "data-label": "내 자금 대비", text: "여유 " + won(funds.total - x.cash) })]);
    }), "가능한 단지·평형 " + list.length + "개 중 급지가 높은 20개. 거래가 드문 단지와 지역 시세에서 크게 벗어난 거래는 뺐다."));
  }

  function renderScatter(u, my, target) {
    var box = clear($("apt-scatter"));
    var pts = [];
    var benchIds = {};
    Object.keys(S.market.benchmarks || {}).forEach(function (k) { benchIds[S.market.benchmarks[k]] = k; });
    S.market.complexes.forEach(function (c) {
      if (!c.grade) return;
      var zs = c.sizes.filter(function (z) { return z.med; });
      if (!zs.length) return;
      var z = zs.reduce(function (a, b) { return Math.abs(b.area - 84) < Math.abs(a.area - 84) ? b : a; });
      var n = zs.reduce(function (a, b) { return a + b.n6; }, 0);
      pts.push({ c: c, ppp: z.med / z.area * 3.3058, n: n, kind: benchIds[c.id] ? "bench" : (my && my.c.id === c.id) ? "mine" : (target && target.label === c.label) ? "target" : "" });
    });
    if (!pts.length) { box.appendChild(h("p", { class: "ru-muted", text: "그릴 데이터가 없다." })); return; }
    var W = 720, H = 300, L = 56, R = 16, T = 12, B = 32;
    var xs = pts.map(function (p) { return p.ppp; }), lo = Math.min.apply(null, xs) * 0.95, hi = Math.max.apply(null, xs) * 1.03;
    var x = function (v) { return L + (W - L - R) * (v - lo) / (hi - lo); };
    var y = function (g) { return T + (H - T - B) * (Math.min(g, 5) - 0.8) / 4.4; };
    var g = s("svg", { viewBox: "0 0 " + W + " " + H, class: "apt-chart", role: "img", "aria-label": "급지와 평당가 산점도" });
    [1, 2, 3, 4, 5].forEach(function (gr) {
      g.appendChild(s("line", { x1: L, x2: W - R, y1: y(gr), y2: y(gr), class: "apt-grid" }));
      g.appendChild(s("text", { x: L - 6, y: y(gr) + 4, "text-anchor": "end", class: "apt-axis", text: gr.toFixed(1) + "급지" }));
    });
    for (var t = 0; t <= 4; t++) {
      var v = lo + (hi - lo) * t / 4;
      g.appendChild(s("text", { x: x(v), y: H - 10, "text-anchor": t === 0 ? "start" : t === 4 ? "end" : "middle", class: "apt-axis", text: "평당 " + won(Math.round(v / 100) * 100) }));
    }
    pts.sort(function (a, b) { return (a.kind ? 1 : 0) - (b.kind ? 1 : 0); });
    pts.forEach(function (p, i) {
      var jitter = ((i * 37) % 11 - 5) * 1.2;
      var r = Math.max(3, Math.min(12, 2 + Math.sqrt(p.n) * 1.6));
      g.appendChild(s("circle", { cx: x(p.ppp).toFixed(1), cy: (y(p.c.grade) + jitter).toFixed(1), r: r.toFixed(1), class: "apt-pt" + (p.kind ? " apt-pt-" + p.kind : "") },
        [s("title", { text: p.c.name + " (" + p.c.place + ") · " + gradeLabel(p.c) + " · 평당 " + won(Math.round(p.ppp)) + " · 6개월 " + p.n + "건" })]));
      if (p.kind) g.appendChild(s("text", { x: x(p.ppp) + r + 3, y: y(p.c.grade) + jitter + 4, class: "apt-pt-label", text: p.kind === "bench" ? benchIds[p.c.id] : p.c.name }));
    });
    box.appendChild(g);
    box.appendChild(h("ul", { class: "apt-legend" }, [h("li", null, [h("span", { class: "apt-sw apt-sw-bench" }), "기준 단지"]), h("li", null, [h("span", { class: "apt-sw apt-sw-mine" }), "지금 집"]), h("li", null, [h("span", { class: "apt-sw apt-sw-target" }), "비교할 집"])]));
  }

  function renderVolume() {
    var out = clear($("apt-vol-out"));
    var vw = S.market.vol_window, short = function (ym) { return ym.slice(2).replace("-", "."); };
    var nLabel = vw ? "12개월 (" + short(vw[0]) + "~" + short(vw[1]) + ")" : "최근 12개월";
    out.appendChild(table(["지역", nLabel, "전년 대비", "해제 비율", "신고가 비율", "월별 거래"], S.market.regions.map(function (r) {
      var yoy = r.yoy;
      return h("tr", null, [h("td", { "data-label": "지역", text: r.name }), h("td", { class: "num", "data-label": nLabel, text: r.n12.toLocaleString("ko-KR") + "건" }),
        h("td", { class: "num", "data-label": "전년 대비" }, [yoy === null ? "–" : h("span", { class: "ru-chg " + (yoy > 0 ? "up" : yoy < 0 ? "down" : "flat"), text: (yoy > 0 ? "+" : "") + (yoy * 100).toFixed(1) + "%" })]),
        h("td", { class: "num", "data-label": "해제 비율", text: pct(r.cancel_ratio) }), h("td", { class: "num", "data-label": "신고가 비율", text: pct(r.newhigh_ratio) }),
        h("td", { "data-label": "월별 거래" }, [spark(r.monthly, vw && vw[1])])]);
    })));
    if (window.ResearchUI && window.ResearchUI.moreRows) window.ResearchUI.moreRows(out.querySelector("table"), 10, "전체 지역 보기");
  }
  function spark(monthly, lastFull) {
    var W = 120, H = 28, max = Math.max.apply(null, monthly.map(function (m) { return m.n; }).concat(1)), bw = W / monthly.length;
    return s("svg", { viewBox: "0 0 " + W + " " + H, class: "apt-spark", width: W, height: H, role: "img", "aria-label": "월별 거래 건수" }, monthly.map(function (m, i) {
      var bh = H * m.n / max;
      var prov = lastFull && m.ym > lastFull;  // 신고 기한(계약 후 30일)이 안 지난 달
      return s("rect", { x: (i * bw + 0.5).toFixed(1), y: (H - bh).toFixed(1), width: (bw - 1).toFixed(1), height: bh.toFixed(1), class: prov ? "prov" : "" },
        [s("title", { text: m.ym + " " + m.n + "건" + (prov ? " (아직 신고 중)" : "") })]);
    }));
  }

  function renderPolicy(p) {
    var out = clear($("apt-pol-out"));
    out.appendChild(h("p", { class: "ru-notice", text: S.policy.notice + " (정책 표 확인일 " + S.policy.updated + ")" }));
    var yes = function (b) { return b ? "예" : "아니오"; };
    out.appendChild(table(["지역", "토지거래허가", "조정대상", "투기과열", "주담대 규칙"], Object.keys(p.regions).map(function (k) {
      var r = p.regions[k], rule = (r.adjusted || r.speculative) ? p.loan.regulated : p.loan.capital_area;
      return h("tr", null, [h("td", { "data-label": "지역", text: r.name }), h("td", { "data-label": "토지거래허가", text: r.toheo ? "예 (" + r.toheo_until + "까지)" : "아니오(해제 가정)" }),
        h("td", { "data-label": "조정대상", text: yes(r.adjusted) }), h("td", { "data-label": "투기과열", text: yes(r.speculative) }),
        h("td", { "data-label": "주담대 규칙", text: rule.label + " · LTV " + Math.round(rule.ltv * 100) + "%" })]);
    })));
    var R = S.policy.rules, T = R.temp_two_home;
    out.appendChild(table(["의무·기한", "내용"], [
      ["토지거래허가", "실거주 " + R.residence_years + "년. " + R.toheo_move_in_note],
      ["주담대", "실행일부터 " + R.mortgage_move_in_months + "개월 안에 전입, 1주택자는 " + R.dispose_months + "개월 안에 지금 집 처분"],
      ["일시적 2주택 · 양도세", "두 집이 모두 조정대상지역이면 " + T.short_years + "년, 아니면 " + T.years + "년. " + T.gains_tax.acquired_from + " 이후 새 집을 취득하고 " + T.gains_tax.sold_from + " 이후 지금 집을 팔 때 적용. " + T.gains_tax.contract_by + "까지 계약하고 계약금을 냈으면 " + T.years + "년"],
      ["일시적 2주택 · 취득세", "두 집이 모두 조정대상지역이면 " + T.short_years + "년, 아니면 " + T.years + "년. " + T.acquisition_tax.acquired_from + " 이후 취득분부터 적용. " + T.acquisition_tax.contract_by + "까지 계약하고 계약금을 냈으면 " + T.years + "년"]
    ].map(function (x) { return h("tr", null, [h("td", { "data-label": "구분", text: x[0] }), h("td", { "data-label": "내용", text: x[1] })]); })));
    out.appendChild(h("ul", { class: "ru-small ru-muted" }, S.policy.sources.map(function (x) {
      return h("li", null, [x.text + " ", x.url ? h("a", { href: x.url, rel: "noopener", text: "출처" }) : null, x.checked ? " · 확인 " + x.checked : " · 출처 URL 확인 필요"]);
    })));
  }

  var lastW = 0, resizeT = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeT);
    resizeT = setTimeout(function () {
      var box = $("apt-bench-chart"), w = box ? box.clientWidth : 0;
      if (w && Math.abs(w - lastW) > 24) { lastW = w; drawBenchChart(); }
    }, 150);
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load); else load();
})();

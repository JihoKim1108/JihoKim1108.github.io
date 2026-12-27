/* 급지 비교 화면. 데이터: /apt/data/*.json. 급지는 실거래로 계산(calc.js computeGrades). 계산: calc.js(AptCalc). 금액 단위 만원. */
(function () {
  "use strict";
  var C = window.AptCalc, Q = window.AptSearch;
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
          c.g = C.gradesFor(S.grades, c);
          c.grade = c.g.grade; c.dongGrade = c.g.dong;
          c.place = place(c.sgg, c.umd);
          var label = c.name + " · " + c.place;
          c.label = label; S.byLabel[label] = c; S.byId[c.id] = c;
          // 예전 표기(단지 · 동 · 구)로 저장된 입력도 찾는다.
          var old = c.name + " · " + c.umd + " · " + (S.regionName[c.sgg] || c.sgg);
          if (!S.byLabel[old]) S.byLabel[old] = c;
        });
        renderGrades();
        S.market.complexes.forEach(function (c) { c.n = c.sizes.reduce(function (a, z) { return a + (z.n24 || 0); }, 0); });
        showMeta();
        showPolicyStatus();
        restore();
        bindCombos();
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

  /* 월별 값과 최근 거래는 지역별 파일(cx/<시군구>.json)에 있다. 필요할 때 한 번만 받아 단지에 붙인다.
     나누기 전 형식의 market.json이면 이미 붙어 있으므로 바로 끝난다. */
  var parts = {};
  S.detail = function (sgg) {
    var list = S.market.complexes.filter(function (c) { return c.sgg === sgg; });
    if (!list.length || list[0].sizes.every(function (z) { return z.m; })) return Promise.resolve();
    if (!parts[sgg]) parts[sgg] = getJSON("cx/" + sgg + ".json").then(function (d) {
      list.forEach(function (c) {
        var x = (d.cx || {})[c.id] || { recent: [], z: {} };
        c.recent = x.recent;
        c.sizes.forEach(function (z) { var v = x.z[z.area] || [[], [], [], []]; z.m = v[0]; z.t = v[1]; z.j = v[2]; z.jt = v[3]; });
      });
    }).catch(function (e) { delete parts[sgg]; throw e; });
    return parts[sgg];
  };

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
    var have = {};
    S.market.complexes.forEach(function (c) { have[c.sgg] = 1; });
    var wait = (S.config.regions || []).filter(function (r) { return !have[r.code]; }).map(function (r) { return r.name; });
    if (wait.length) notes.push(wait.join("·") + "의 단지별 시세는 다음 갱신부터 나온다.");
    $("apt-data-note").textContent = notes.join(" ");
    // 정책 표에 없는 지역은 대출 규칙을 모르므로 계산에서 뺀다. 조용히 빼지 않고 알린다.
    var noPol = Object.keys(have).filter(function (k) { return !C.hasPolicy(S.policy, k); });
    if (noPol.length) {
      S.market.complexes = S.market.complexes.filter(function (c) { return C.hasPolicy(S.policy, c.sgg); });
      $("apt-warn").hidden = false;
      $("apt-warn-text").textContent += " 정책 정보가 없어 계산에서 뺀 지역: " + noPol.map(function (k) { return S.regionName[k] || k; }).join("·") + ".";
    }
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
  /* 입력한 글자로 단지 찾기: 목록 표기 그대로이거나, 부분 일치가 한 곳뿐일 때 */
  S.find = function (text) { return text ? S.byLabel[text] || Q.only(S.market.complexes, text) : null; };
  S.whyNone = function (q) {
    var names = (S.config.regions || []).map(function (r) { return r.name; }), have = {}, others = [];
    (S.config.regions || []).forEach(function (r) { have[r.code] = 1; });
    (S.config.map_regions || []).forEach(function (r) { if (!have[r.code]) others.push(r.name); });
    (S.market.dongs || []).forEach(function (d) { if (!have[d.sgg] && d.umd) others.push(d.umd); });
    return Q.why(q, names, others);
  };
  S.combo = function (inp, onPick) { return Q.combo(inp, { list: function () { return S.market.complexes; }, why: S.whyNone, onPick: onPick }); };
  function fire(el) { el.dispatchEvent(new Event("change", { bubbles: true })); }
  var MINE = ["myComplex", "cash", "existingLoan", "income", "sellPrice", "tComplex"];
  function restore() {
    var u = DEFAULTS, saved = null;
    try { var t = localStorage.getItem(STORE); if (t) { saved = JSON.parse(t); u = Object.assign({}, DEFAULTS, saved); } } catch (e) { /* ignore */ }
    fill(u);
    $("apt-restored").hidden = !(saved && MINE.some(function (k) { return saved[k] !== null && saved[k] !== undefined && saved[k] !== ""; }));
    if (u.tComplex) $("apt-target-box").open = true;
  }
  function fill(u) {
    forms().concat([$("apt-order")]).forEach(function (f) {
      Array.prototype.forEach.call(f.querySelectorAll("input"), function (el) {
        var v = u[el.name];
        if (v === undefined || v === null) return;
        if (el.type === "radio") el.checked = String(v) === el.value;
        else if (el.type === "checkbox") el.checked = !!v;
        else el.value = v;
      });
    });
    fillAreas("my", u.myArea); fillAreas("t", u.tArea);
  }
  function reset() {
    try { localStorage.removeItem(STORE); } catch (e) { /* private mode */ }
    forms().forEach(function (f) { f.reset(); });
    (S.combos || []).forEach(function (c) { c.clear(); });
    S.scTarget = null; fill(DEFAULTS); $("apt-more").open = false; $("apt-target-box").open = false;
    $("apt-restored").hidden = true;
    render(); $("apt-form").elements.myComplex.focus();
  }
  /* 평형 고르기: which = "my"(지금 집) 또는 "t"(비교할 집) */
  function fillAreas(which, want) {
    var f = which === "my" ? $("apt-form") : $("apt-target"), sel = f.elements[which + "Area"], c = S.find(f.elements[which + "Complex"].value);
    clear(sel);
    if (!c) { sel.appendChild(h("option", { value: "", text: "단지를 먼저 고르기" })); return; }
    c.sizes.forEach(function (z) { sel.appendChild(h("option", { value: z.area, text: z.area + "㎡" + (z.med ? " · " + won(z.med) : " · 최근 거래 없음") })); });
    var near = Number(want) || 84;
    sel.value = c.sizes.reduce(function (a, b) { return Math.abs(b.area - near) < Math.abs(a.area - near) ? b : a; }).area;
  }
  /* 지도·관심 단지에서 지금 집·비교할 집으로 넣기 */
  S.setHome = function (which, c, area) {
    var f = which === "my" ? $("apt-form") : $("apt-target");
    f.elements[which + "Complex"].value = c.label;
    if (which === "t") $("apt-target-box").open = true;
    fillAreas(which, area); S.scTarget = null; render();
    var sec = $(which === "my" ? "me" : "limit"); if (sec.scrollIntoView) sec.scrollIntoView({ block: "start" });
  };
  function bindCombos() {
    var a = $("apt-form").elements.myComplex, b = $("apt-target").elements.tComplex;
    S.combos = [S.combo(a, function () { fire(a); }), S.combo(b, function () { fire(b); })];
    $("apt-reset").addEventListener("click", reset);
  }

  var timer = null;
  function bind() {
    var schedule = function () { window.clearTimeout(timer); timer = window.setTimeout(render, 120); };
    forms().forEach(function (f) { f.addEventListener("input", schedule); f.addEventListener("change", schedule); f.addEventListener("submit", function (e) { e.preventDefault(); }); });
    [["my", $("apt-form")], ["t", $("apt-target")]].forEach(function (x) {
      var last = x[1].elements[x[0] + "Complex"].value;
      ["input", "change"].forEach(function (ev) {
        x[1].elements[x[0] + "Complex"].addEventListener(ev, function () {
          var c = S.find(this.value), id = c ? c.id : "";
          if (id === last) return;
          last = id; fillAreas(x[0]); S.scTarget = null; render();
        });
      });
    });
    ["apt-order", "reach"].forEach(function (id) { $(id).addEventListener("change", render); });
    var box = $("apt-bench-chart"), seen = function () { if (!S.benchSeen) { S.benchSeen = true; benchChart(); } };
    if (window.IntersectionObserver) new IntersectionObserver(function (es, o) { if (es.some(function (e) { return e.isIntersecting; })) { o.disconnect(); seen(); } }, { rootMargin: "600px" }).observe(box);
    else seen();
  }

  /* ── shared derived values ───────────────────────────── */
  function policyNow(u) { return C.effectivePolicy(S.policy, u.toheo === "off"); }
  function size(c, area) { return c && c.sizes.filter(function (z) { return z.area === Number(area); })[0]; }
  function nearest(c, area) { return size(c, area) || c.sizes.reduce(function (a, b) { return Math.abs(b.area - (area || 84)) < Math.abs(a.area - (area || 84)) ? b : a; }); }
  function myHome(u) {
    var c = S.find(u.myComplex);
    if (!c) return null;
    var z = nearest(c, u.myArea);
    return { c: c, z: z, name: c.name + " " + z.area + "㎡", price: u.sellPrice !== null ? u.sellPrice : z.med || null };
  }
  /* 비교할 집. 비어 있으면 지금 집을 기준으로 한다. */
  function targetHome(u, my) {
    if (!u.tComplex) return my ? { c: my.c, z: my.z, price: my.price, mine: true } : null;
    var c = S.find(u.tComplex);
    if (!c) return null;
    var z = nearest(c, Number(u.tArea) || 84);
    return { c: c, z: z, price: u.tPrice || z.med || null, mine: !!my && my.c === c && my.z === z };
  }
  function userObj(u) {
    var my = myHome(u);
    var sellPrice = my ? my.price || 0 : u.sellPrice || 0;
    return Object.assign({}, u, { sellPrice: sellPrice, cash: u.cash || 0, homeSgg: my ? my.c.sgg : null });
  }
  /* 자금이 준비되지 않았을 때: 이유와 바로 가는 버튼 */
  function askFunds(ready) {
    var b = h("button", { type: "button", class: "ru-btn apt-mini", text: ready.need === "sellPrice" ? "매도 예상가 넣기" : "보유 현금 넣기" });
    b.addEventListener("click", function () { if (ready.need === "sellPrice") $("apt-more").open = true; $("apt-form").elements[ready.need].focus(); });
    return h("p", { class: "ru-notice apt-ask" }, [ready.why + " ", b]);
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
  /* 단지 급지와 동네(동) 급지를 함께: "단지 3.1 · 동네 4.3" */
  function gradePair(c) {
    if (!c.grade) return chipGrade(null);
    return h("span", { class: "apt-gpair" }, [h("span", { class: "apt-grade", "data-g": Math.floor(c.grade), text: (c.g.own ? "단지 " : "동네 ") + Number(c.grade).toFixed(1) }),
      c.g.own ? h("span", { class: "ru-small ru-muted", text: " 동네 " + (c.dongGrade ? Number(c.dongGrade).toFixed(1) : "미정") }) : h("span", { class: "ru-tag", text: "단지 거래 부족" })]);
  }
  function gradeLabel(c) { return c.grade ? gradeText(c.grade) : "미정"; }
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
    var ready = Q.fundsReady(u, my), funds = ready.ok ? C.myFunds(user, "sell_first") : null;
    Array.prototype.forEach.call(document.querySelectorAll(".apt-money"), function (o) { o.textContent = Q.moneyText(o.parentNode.querySelector("input").value); });

    var tg = targetHome(u, my), res = renderLimit(u, p, tg);
    $("apt-target-now").textContent = tg && !tg.mine ? tg.c.name + " " + tg.z.area + "㎡" : "비어 있으면 지금 집 기준";
    var k = clear($("apt-kpis")), fact = function (l, v) { k.appendChild(h("li", null, [h("span", { text: l }), h("b", { text: v })])); };
    fact("내 자금(먼저 팔고 사기)", ready.ok ? won(funds.total) : ready.need === "cash" ? "내 조건 입력 후 계산" : "매도 예상가 필요");
    if (my && tg && !tg.mine) { fact("지금 집 " + my.name, my.price ? won(my.price) : "최근 거래 없음"); fact("지금 집 급지", gradeLabel(my.c)); }
    if (!ready.ok && ready.need === "sellPrice") $("apt-limit-out").appendChild(askFunds(ready));

    renderReach(u, p, res, ready, funds);
    var best = res && res.r.best, t = S.scTarget || (res && !tg.mine ? res.t : best ? asTarget(best) : null);
    renderScenario(u, p, user, t, ready);
    renderBench(u, p, my, ready, funds);
    renderScatter(u, my, res && res.t);
    renderVolume();
    renderPolicy(p);
  }

  function asTarget(x) { return { sgg: x.c.sgg, umd: x.c.umd, name: x.c.name, area: x.s.area, price: x.price, jeonse: x.s.jeonse, label: x.c.label, grade: x.grade }; }
  function sizeName(x) { return x.c.name + " " + x.s.area + "㎡"; }
  function renderLimit(u, p, tg) {
    var out = clear($("apt-limit-out")), say = function (x) { out.appendChild(h("p", { class: "ru-muted", text: x })); return null; };
    if (!tg) return say(u.tComplex ? "비교할 집을 찾지 못했다. 아래 '비교할 집 바꾸기'에서 목록에 있는 단지를 골라 달라." : "지금 집 단지를 고르면 같은 현금으로 갈 수 있는 곳이 여기에 나온다.");
    var c = tg.c, z = tg.z, price = tg.price;
    if (!c.grade || !c.dongGrade) return say("이 단지가 있는 동(" + c.place + ")은 최근 12개월 40~135㎡ 거래가 5건이 안 돼 급지를 정하지 않았다.");
    if (!price) return tg.mine ? null : say(c.name + " " + z.area + "㎡는 최근 6개월 거래가 없다. 호가를 넣어 달라.");
    var t = { sgg: c.sgg, umd: c.umd, name: c.name, area: z.area, price: price, grade: c.grade, dong: c.dongGrade, jeonse: z.jeonse, label: c.label };
    var r = C.limitPrice(p, S.market.complexes, S.grades, t, Object.assign({ minArea: u.minArea || 0, gradesFor: function (x) { return x.g; } }, calcOpts(u), filterOpts()));
    var b = r.best;
    out.appendChild(h("p", { class: "ru-answer", text: b ? "이 집을 살 현금이면 " + b.c.umd + " " + b.s.area + "㎡(" + gradeText(b.grade) + ")까지 갈 수 있다."
      : "이 집을 살 현금으로 갈 수 있는 더 높은 급지는 분석 지역 안에 없다." }));
    var row = function (l, a, v) { return h("tr", null, [h("th", { scope: "row", text: l }), h("td", null, a), b ? h("td", null, v()) : null]); };
    out.appendChild(h("div", { class: "ru-table-wrap" }, [h("table", { class: "ru-table apt-vs" }, [
      h("thead", null, [h("tr", null, [h("th", { scope: "col" }, [h("span", { class: "ru-sr", text: "항목" })]), h("th", { scope: "col", text: tg.mine ? "지금 집" : "비교할 집" }), b ? h("th", { scope: "col", text: "갈 수 있는 가장 좋은 곳" }) : null])]),
      h("tbody", null, [
        row("단지", [c.name + " " + z.area + "㎡"], function () { return [sizeName(b)]; }),
        row("급지", [gradePair(c)], function () { return [gradePair(b.c)]; }),
        row("가격", [won(price)], function () { return medCell(b.s, b.price); }),
        row("필요 현금", [won(r.mine.cash)], function () { return [won(b.cash)]; }),
        row("대출", [won(r.mine.loan)], function () { return [won(b.price ? C.requiredCash(p, b.c.sgg, b.price, b.s.area, Object.assign({ mode: "live" }, calcOpts(u))).loan : null)]; })])])]));

    var msg;
    if (!r.list.length) msg = "분석 지역 안에 이 집보다 더 높은 급지가 부족하다. 비교할 후보가 없어 한계 시세를 내지 않는다.";
    else if (r.few) msg = "분석 지역 안에 바로 위 급지가 부족하다(" + r.near.length + "곳, " + C.LIMIT.minCandidates + "곳 이상이어야 계산). 한계 시세는 내지 않고 갈 수 있는 곳만 보여준다.";
    else if (r.signal) msg = "한계 시세 " + won(r.limit) + ". 이 집 가격 " + won(price) + "이 그 이상이라, 평수를 줄이면 바로 위 급지로 갈 수 있는 금액에 닿았다.";
    else msg = "한계 시세 " + won(r.limit) + ". 이 집 가격 " + won(price) + "은 그보다 " + won(r.limit - price) + " 낮다.";
    out.appendChild(h("p", { class: "apt-signal", "data-on": r.signal ? "1" : "0", text: msg }));
    out.appendChild(h("details", { class: "apt-est" }, [h("summary", { text: "한계 시세란" }), h("p", { class: "ru-small ru-muted", text: "평수를 줄여서라도 바로 위 급지로 갈 수 있는 금액이다. 이 집보다 급지가 " + C.LIMIT.gradeGap + "~" + C.LIMIT.nearGap + " 높은 곳" + (r.few ? "" : " " + r.near.length + "곳") + "의 가격을 싼 순으로 세운 하위 25% 값을 쓴다. 더 높은 급지는 이 값에 넣지 않고 갈 수 있는 곳에만 보여준다."
      + (r.lowest && !r.few ? " 참고로 그중 가장 싼 곳은 " + sizeName(r.lowest) + " " + won(r.lowest.price) + "(" + gradeText(r.lowest.grade) + ")이다." : "") })]));
    return { t: t, r: r };
  }

  function table(heads, rows, caption, more) {
    var numCols = { "평형": 1, "6개월 중위": 1, "필요 현금": 1, "부족액": 1, "대출액": 1, "월 상환액": 1, "이 집 대비": 1, "갭 모드": 1, "내 자금 대비": 1, "전세 중위": 1, "최근 12개월": 1, "전년 대비": 1, "해제 비율": 1, "신고가 비율": 1, "평당가": 1 };
    more = more || { n: 99, phone: true };
    window.setTimeout(function () { if (window.ResearchUI) window.ResearchUI[more.phone ? "phoneRows" : "moreRows"](tb, more.n, more.label, true); }, 0);
    var tb = h("table", { class: "ru-table ru-compact" }, [
      caption ? h("caption", { text: caption }) : null,
      h("thead", null, [h("tr", null, heads.map(function (t) { return h("th", { class: numCols[t] ? "num" : null, scope: "col", text: t }); }))]),
      h("tbody", null, rows)]);
    return h("div", { class: "ru-table-wrap" }, [tb]);
  }

  function benchList() {
    return S.config.benchmarks.map(function (b) {
      var c = S.byId[(S.market.benchmarks || {})[b.label]];
      return { b: b, c: c, z: c && size(c, b.area) };
    });
  }

  function renderBench(u, p, my, ready, funds) {
    var out = clear($("apt-bench-out")), opts = calcOpts(u);
    var rows = benchList().map(function (x) {
      if (!x.c || !x.z || !x.z.med) return h("tr", null, [h("td", { "data-label": "단지", text: x.b.label }), h("td", { colspan: "6", class: "ru-muted", text: "실거래 자료에서 찾지 못했거나 최근 6개월 거래가 없다" })]);
      var live = C.requiredCash(p, x.c.sgg, x.z.med, x.z.area, Object.assign({ mode: "live" }, opts));
      var gap = C.gapAllowed(p, x.c.sgg) && x.z.jeonse ? C.requiredCash(p, x.c.sgg, x.z.med, x.z.area, { mode: "gap", jeonse: x.z.jeonse }) : null;
      var diff = ready.ok ? funds.total - live.cash : null;
      return h("tr", null, [
        h("td", { "data-label": "단지" }, [x.b.label + " ", lowTag(x.z)]),
        h("td", { class: "num", "data-label": "평형", text: x.z.area + "㎡" }),
        h("td", { class: "num", "data-label": "6개월 중위", text: won(x.z.med) }),
        h("td", { class: "num ru-opt", "data-label": "전세 중위", text: x.z.jeonse ? won(x.z.jeonse) : "–" }),
        h("td", { class: "num", "data-label": "필요 현금", text: won(live.cash) }),
        h("td", { class: "num", "data-label": "내 자금 대비" }, [diff === null ? h("span", { class: "ru-muted", text: "내 조건 입력 후 계산" }) : h("span", { class: "apt-diff", "data-pos": diff >= 0 ? "1" : "0", text: (diff >= 0 ? "여유 " : "부족 ") + won(Math.abs(diff)) })]),
        h("td", { class: "num ru-opt", "data-label": "갭 모드", text: gap ? won(gap.cash) : "토허" })]);
    });
    out.appendChild(table(["단지", "평형", "6개월 중위", "전세 중위", "필요 현금", "내 자금 대비", "갭 모드"], rows,
      "내 자금은 먼저 팔고 사는 순서 기준. 갭 모드(전세를 끼고 사기)는 토지거래허가가 없는 지역에서만 계산한다."));

    S.benchArgs = { my: my };
    if (S.benchSeen) benchChart();
  }
  /* 기준 단지 그래프: 화면에 가까워지면 필요한 지역의 월별 값만 받아 그린다. */
  function benchChart() {
    var my = S.benchArgs.my, need = {};
    benchList().forEach(function (x) { if (x.c) need[x.c.sgg] = 1; });
    if (my) need[my.c.sgg] = 1;
    Promise.all(Object.keys(need).map(S.detail)).then(function () { if (S.benchArgs.my === my) benchLines(my); })
      .catch(function () { clear($("apt-bench-chart")).appendChild(h("p", { class: "ru-muted", text: "월별 시세를 불러오지 못했다. 새로고침해 달라." })); });
  }
  function benchLines(my) {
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
    box.appendChild(h("p", { class: "ru-small ru-muted", text: c.title }));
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

  function renderScenario(u, p, user, t, ready) {
    var top = clear($("apt-sc-cmp")), out = clear($("apt-sc-out"));
    $("apt-order").hidden = !t || !ready.ok;
    if (!t) { top.appendChild(h("p", { class: "ru-muted", text: "지금 집을 고르거나, 갈 수 있는 곳 목록의 '시나리오' 버튼을 누르면 계산한다." })); return; }
    top.appendChild(h("p", null, [h("b", { text: "살 집: " }), t.name + " " + t.area + "㎡ · " + won(t.price) + (t.grade ? " · " + gradeText(t.grade) : "")]));
    if (!ready.ok) { top.appendChild(askFunds(ready)); return; }
    var order = u.order || "sell_first";
    var cmpRows = C.compareOrders(p, user, t), r = cmpRows.filter(function (x) { return x.order === order; })[0].result;
    var short = function (x) { return h("span", { class: "apt-diff", "data-pos": x.shortfall > 0 ? "0" : "1", text: x.shortfall > 0 ? won(x.shortfall) + " 부족" : won(-x.shortfall) + " 남음" }); };

    var least = cmpRows.filter(function (x) { return x.least; });
    top.appendChild(table(["순서", "부족액", "필요 현금", "대출액", "월 상환액", "처분 기한", "가장 큰 위험"], cmpRows.map(function (x) {
      return h("tr", { class: x.least ? "apt-row-least" : null }, [
        h("td", { "data-label": "순서" }, [x.label + " ", x.least ? h("span", { class: "ru-tag", text: "부족액 최소" }) : null]),
        h("td", { class: "num", "data-label": "" }, [short(x)]),
        h("td", { class: "num", "data-label": "필요 현금", text: won(x.need) }),
        h("td", { class: "num", "data-label": "대출", text: x.loan ? won(x.loan) : "0" }),
        h("td", { class: "num", "data-label": "월 상환", text: x.monthly ? won(x.monthly) : "0" }),
        h("td", { "data-label": "처분 기한", text: x.deadline }),
        h("td", { "data-label": "위험", text: x.risk })]);
    }), "부족액이 가장 작은 순서: " + least.map(function (x) { return x.label; }).join(", ") + (least.length > 1 ? "(같음)" : "") + ". 월 상환액은 금리 " + (user.rate || 4) + "%, " + S.policy.loan.term_years + "년 원리금균등."));
    out.appendChild(h("details", { class: "ru-details apt-sc-sens", open: S.sensOpen ? "" : null }, [h("summary", { text: "조건이 바뀌면 얼마나 달라지나" }), h("div", { class: "ru-details-body" }, [table(["조건이 바뀌면", "부족액", "월 상환액"], C.sensitivity(p, user, t, order).map(function (x) {
      return h("tr", null, [h("td", { "data-label": "조건", text: x.label }),
        h("td", { class: "num", "data-label": "" }, [short(x)]),
        h("td", { class: "num", "data-label": "월 상환", text: x.monthly ? won(x.monthly) : "0" })]);
    }), "위에서 고른 순서(" + r_label(order) + ") 기준. 양도세는 넣은 값 그대로다." + (order === "rent_out" ? " 지금 집을 팔지 않으므로 매도가는 영향을 주지 않는다." : ""))])]));
    out.lastChild.addEventListener("toggle", function (e) { S.sensOpen = e.target.open; });
    var shell = out;
    out = h("div", { class: "ru-details-body" });
    shell.appendChild(h("details", { class: "ru-details apt-sc-more", open: S.scOpen ? "" : null }, [h("summary", { text: r_label(order) + " 상세 계산" }), out]));
    shell.lastChild.addEventListener("toggle", function (e) { S.scOpen = e.target.open; });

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

  function r_label(order) { return { sell_first: "먼저 팔고 사기", buy_first: "먼저 사고 팔기", rent_out: "지금 집은 세 주고 이사" }[order]; }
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

  function picked(name) { var o = document.querySelector('input[name="' + name + '"]:checked'); return o && o.value; }
  /* 갈 수 있는 곳: 이 집 살 현금 기준(상급지 후보) 또는 내 자금 기준. 기본 5곳, 펼치면 20곳까지. */
  function renderReach(u, p, res, ready, funds) {
    var out = clear($("apt-reach-out")), opts = calcOpts(u), fo = filterOpts(), by = picked("reachBy"), sort = picked("reachSort"), list, base, cap;
    if (by === "funds") {
      if (!ready.ok) { out.appendChild(askFunds(ready)); return; }
      list = [];
      S.market.complexes.forEach(function (c) {
        c.sizes.forEach(function (z) {
          if (!z.med || z.area < (u.minArea || 0) || !C.candidateOk(c, z, fo)) return;
          var r = C.requiredCash(p, c.sgg, z.med, z.area, Object.assign({ mode: "live" }, opts));
          if (r.cash <= funds.total) list.push({ c: c, s: z, price: z.med, cash: r.cash, grade: c.grade });
        });
      });
      base = funds.total; cap = "내 자금 " + won(base) + "(먼저 팔고 사는 순서)으로 실거주 매수가 가능한 " + list.length + "곳";
    } else {
      if (!res) { out.appendChild(h("p", { class: "ru-muted", text: "지금 집이나 비교할 집을 고르면 목록이 나온다." })); return; }
      base = res.r.mine.cash; list = (res.r.reach.length ? res.r.reach : res.r.list).slice();
      cap = res.r.reach.length ? "이 집을 살 현금 " + won(base) + "으로 갈 수 있는 상급지 " + list.length + "곳(전체 후보 " + res.r.list.length + "곳)" : "이 집을 살 현금으로 갈 수 있는 상급지는 없다. 후보 " + list.length + "곳";
      if (!res.r.reach.length) sort = "cash";
    }
    if (!list.length) { out.appendChild(h("p", { class: "ru-muted", text: by === "funds" ? "내 자금으로 실거주 매수가 가능한 단지가 데이터 안에 없다." : "분석 지역 안에 이 집보다 더 높은 급지 후보가 없다." })); return; }
    list.sort(sort === "cash" ? function (a, b) { return a.cash - b.cash; } : function (a, b) { return (a.grade || 9) - (b.grade || 9) || b.price - a.price; });
    var shown = list.slice(0, 20);
    out.appendChild(table(["단지", "급지", "평형", "6개월 중위", "필요 현금", by === "funds" ? "내 자금 대비" : "이 집 대비", ""], shown.map(function (x) {
      var btn = h("button", { type: "button", class: "ru-btn apt-mini", text: "시나리오", "aria-label": sizeName(x) + " 갈아타기 시나리오 보기" });
      btn.addEventListener("click", function () { S.scTarget = asTarget(x); render(); $("scenario").scrollIntoView(); });
      return h("tr", null, [
        h("td", { "data-label": "단지" }, [x.c.name + " ", h("span", { class: "ru-muted ru-small", text: x.c.place }), " ", lowTag(x.s)]),
        h("td", { "data-label": "" }, [gradePair(x.c)]),
        h("td", { class: "num", "data-label": "", text: x.s.area + "㎡" }),
        h("td", { class: "num", "data-label": "" }, medCell(x.s, x.price)),
        h("td", { class: "num", "data-label": "필요 현금", text: won(x.cash) }),
        h("td", { class: "num", "data-label": "", text: x.cash <= base ? won(base - x.cash) + " 여유" : won(x.cash - base) + " 더 필요" }),
        h("td", { class: "ru-act", "data-label": "" }, [btn])]);
    }), cap + (list.length > shown.length ? " 중 " + shown.length + "곳까지 보여준다." : ".") + (by === "funds" ? " 거래가 드문 단지와 지역 시세에서 크게 벗어난 거래는 뺐다." : " 단지 급지가 " + C.LIMIT.gradeGap + " 이상 높고 동 급지도 더 높은 곳만 넣는다."),
      { n: 5, label: "더 보기" }));
  }

  function renderScatter(u, my, target) {
    var box = clear($("apt-scatter"));
    var pts = [];
    var benchIds = {};
    Object.keys(S.market.benchmarks || {}).forEach(function (k) { benchIds[S.market.benchmarks[k]] = k; });
    S.market.complexes.forEach(function (c) {
      if (!c.dongGrade) return;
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
    var used = [];
    function labelY(lx, ly) { while (used.some(function (q) { return Math.abs(q[0] - lx) < 150 && Math.abs(q[1] - ly) < 14; })) ly += 14; used.push([lx, ly]); return ly; }
    pts.forEach(function (p, i) {
      var jitter = ((i * 37) % 11 - 5) * 1.2;
      var r = Math.max(3, Math.min(12, 2 + Math.sqrt(p.n) * 1.6));
      g.appendChild(s("circle", { cx: x(p.ppp).toFixed(1), cy: (y(p.c.dongGrade) + jitter).toFixed(1), r: r.toFixed(1), class: "apt-pt" + (p.kind ? " apt-pt-" + p.kind : "") },
        [s("title", { text: p.c.name + " (" + p.c.place + ") · 동네 " + gradeText(p.c.dongGrade) + " · 평당 " + won(Math.round(p.ppp)) + " · 6개월 " + p.n + "건" })]));
      if (p.kind) g.appendChild(s("text", { x: x(p.ppp) + r + 3, y: labelY(x(p.ppp) + r, y(p.c.dongGrade) + jitter + 4), class: "apt-pt-label", text: p.kind === "bench" ? benchIds[p.c.id] : p.c.name }));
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
      return h("tr", null, [h("td", { "data-label": "지역", text: r.name }), h("td", { class: "num", "data-label": "12개월", text: r.n12.toLocaleString("ko-KR") + "건" }),
        h("td", { class: "num", "data-label": "전년 대비" }, [yoy === null ? "–" : h("span", { class: "ru-chg " + (yoy > 0 ? "up" : yoy < 0 ? "down" : "flat"), text: (yoy > 0 ? "+" : yoy < 0 ? "−" : "") + Math.abs(yoy * 100).toFixed(1) + "%" })]),
        h("td", { class: "num ru-opt", "data-label": "해제 비율", text: pct(r.cancel_ratio) }), h("td", { class: "num", "data-label": "신고가", text: pct(r.newhigh_ratio) }),
        h("td", { class: "ru-opt", "data-label": "월별 거래" }, [spark(r.monthly, vw && vw[1])])]);
    }), null, { n: window.matchMedia && window.matchMedia("(max-width: 640px)").matches ? 5 : 10, label: "전체 지역 보기" }));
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
        h("td", { class: "ru-opt", "data-label": "조정대상", text: yes(r.adjusted) }), h("td", { class: "ru-opt", "data-label": "투기과열", text: yes(r.speculative) }),
        h("td", { "data-label": "주담대 규칙", text: rule.label + " · LTV " + Math.round(rule.ltv * 100) + "%" })]);
    }), null, { n: 5, label: "전체 지역 보기", phone: true }));
    var R = S.policy.rules, T = R.temp_two_home;
    out.appendChild(table(["의무·기한", "내용"], [
      ["토지거래허가", "실거주 " + R.residence_years + "년. " + R.toheo_move_in_note],
      ["주담대", "실행일부터 " + R.mortgage_move_in_months + "개월 안에 전입, 1주택자는 " + R.dispose_months + "개월 안에 지금 집 처분"],
      ["일시적 2주택 · 양도세", "두 집이 모두 조정대상지역이면 " + T.short_years + "년, 아니면 " + T.years + "년. " + T.gains_tax.acquired_from + " 이후 새 집을 취득하고 " + T.gains_tax.sold_from + " 이후 지금 집을 팔 때 적용. " + T.gains_tax.contract_by + "까지 계약하고 계약금을 냈으면 " + T.years + "년"],
      ["일시적 2주택 · 취득세", "두 집이 모두 조정대상지역이면 " + T.short_years + "년, 아니면 " + T.years + "년. " + T.acquisition_tax.acquired_from + " 이후 취득분부터 적용. " + T.acquisition_tax.contract_by + "까지 계약하고 계약금을 냈으면 " + T.years + "년"]
    ].map(function (x) { return h("tr", null, [h("td", { "data-label": "구분", text: x[0] }), h("td", { "data-label": "내용", text: x[1] })]); })));
    out.appendChild(h("details", { class: "apt-est" }, [h("summary", { text: "정책 출처 " + S.policy.sources.length + "건과 확인일" }), h("ul", { class: "ru-small ru-muted" }, S.policy.sources.map(function (x) {
      return h("li", null, [x.text + " ", x.url ? h("a", { href: x.url, rel: "noopener", text: "출처" }) : null, x.checked ? " · 확인 " + x.checked : " · 출처 URL 확인 필요"]);
    }))]));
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

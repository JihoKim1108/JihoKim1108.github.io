/* 내 포트폴리오: 입력값은 이 브라우저 안에서만 계산하고 저장한다. 목표 비중은 /kr-analyst-weekly/decision.json. */
(function (root) {
  "use strict";
  var KINDS = [
    { id: "kr_etf", name: "한국 ETF(코스피 전체)", cls: "kr" }, { id: "kr_chip", name: "한국 반도체 종목·ETF", cls: "kr", chip: 1 }, { id: "kr_stock", name: "한국 다른 종목·ETF", cls: "kr" },
    { id: "us_etf", name: "미국 ETF(시장 전체)", cls: "us", usd: 1 }, { id: "us_chip", name: "미국 반도체 종목·ETF", cls: "us", chip: 1, usd: 1 }, { id: "us_stock", name: "미국 다른 종목·ETF", cls: "us", usd: 1 },
    { id: "bond_kr", name: "국고채·한국 채권", cls: "bond" }, { id: "bond_us", name: "미국 국채", cls: "bond", usd: 1 }, { id: "gold", name: "금", cls: "gold", usd: 1 },
    { id: "cash", name: "원화 현금·예금", cls: "cash" }, { id: "cash_usd", name: "달러 현금", cls: "cash", usd: 1 }];
  var CLASSES = [["kr", "한국 주식"], ["us", "미국 주식"], ["bond", "국채"], ["gold", "금"], ["cash", "현금"]];
  var BY = {}; KINDS.forEach(function (k) { BY[k.id] = k; });

  function summarize(rows, chipShare) {
    var s = { total: 0, by: { kr: 0, us: 0, bond: 0, gold: 0, cash: 0 }, chip: 0, usd: 0, hidden: 0, top: null };
    rows.forEach(function (r) {
      var k = BY[r.kind], v = r.amount || 0;
      if (!k || v <= 0) return;
      s.total += v; s.by[k.cls] += v;
      if (k.usd) s.usd += v;
      if (k.chip) s.chip += v;
      if (r.kind === "kr_etf" && chipShare) { s.chip += v * chipShare / 100; s.hidden += v * chipShare / 100; }
      if (/_(chip|stock)$/.test(r.kind) && r.name && (!s.top || v > s.top.amount)) s.top = { name: r.name, amount: v };
    });
    return s;
  }
  /* 목표와의 차이(만원). 모든 자산이 5%p 안쪽이면 far=false. */
  function gaps(s, target) {
    var far = false, list = CLASSES.map(function (c) {
      var now = s.total ? s.by[c[0]] / s.total * 100 : 0, diff = target[c[0]] / 100 * s.total - s.by[c[0]];
      if (Math.abs(now - target[c[0]]) >= 5) far = true;
      return { id: c[0], name: c[1], have: s.by[c[0]], now: now, target: target[c[0]], diff: diff };
    });
    return { far: far, list: list };
  }
  /* 새로 넣을 돈: 팔지 않고, 목표보다 모자란 자산에 모자란 만큼의 비율로 나눈다. */
  function spread(s, target, add) {
    var need = CLASSES.map(function (c) { return Math.max(0, target[c[0]] / 100 * (s.total + add) - s.by[c[0]]); });
    var sum = need.reduce(function (a, b) { return a + b; }, 0);
    return CLASSES.map(function (c, i) { return { id: c[0], name: c[1], amount: sum ? add * need[i] / sum : 0 }; }).filter(function (x) { return x.amount >= 0.5; });
  }
  /* 과거 위기의 자산별 원화 수익률을 지금 금액에 곱한다. */
  function stress(rows, ep) {
    var total = 0, chg = 0;
    rows.forEach(function (r) {
      var k = BY[r.kind], v = r.amount || 0;
      if (!k || v <= 0) return;
      total += v;
      var pct = r.kind === "cash" ? 0 : (r.kind === "cash_usd" || r.kind === "bond_us") ? ep.usd : ep[k.cls];
      chg += v * pct / 100;
    });
    return { change: chg, pct: total ? chg / total * 100 : 0 };
  }
  var API = { KINDS: KINDS, summarize: summarize, gaps: gaps, spread: spread, stress: stress };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; return; }

  var $ = function (id) { return document.getElementById(id); }, KEY = "note.portfolio.v1", DEC = null;
  var START = [{ name: "", kind: "kr_etf", amount: 0 }, { name: "", kind: "us_etf", amount: 0 }, { name: "", kind: "cash", amount: 0 }];
  var state = { rows: START.slice(), add: 0 };
  function load() { try { var s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && Array.isArray(s.rows)) state = { rows: s.rows.filter(function (r) { return BY[r.kind]; }), add: +s.add || 0 }; } catch (e) { /* 저장소를 못 쓰는 브라우저 */ } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* 무시 */ } }
  function won(v) { return Math.round(v).toLocaleString("ko-KR") + "만원"; }
  function pct(v) { var r = Math.round(v * 10) / 10; return (r < 0 ? "−" : "") + Math.abs(r).toLocaleString("ko-KR") + "%"; }
  function ga(w) { return w + ((w.charCodeAt(w.length - 1) - 0xac00) % 28 ? "이" : "가"); }
  function num(t) { return Math.max(0, parseFloat(String(t).replace(/[^0-9.]/g, "")) || 0); }
  function el(tag, text, cls) { var n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function money(input, get, set) {
    input.type = "text"; input.inputMode = "numeric"; input.autocomplete = "off"; input.value = get() ? get().toLocaleString("ko-KR") : "";
    input.addEventListener("input", function () { set(num(input.value)); save(); draw(); });
    input.addEventListener("blur", function () { input.value = get() ? get().toLocaleString("ko-KR") : ""; });
  }
  function drawRows() {
    var box = clear($("pf-rows"));
    state.rows.forEach(function (r, i) {
      var li = el("li"), sel = el("select"), name = el("input"), amt = el("input"), wrap = el("span", null, "pf-amt"), del = el("button", "삭제", "pf-del");
      var tag = (r.name || BY[r.kind].name) + " ";
      KINDS.forEach(function (k) { var o = el("option", k.name); o.value = k.id; o.selected = k.id === r.kind; sel.appendChild(o); });
      sel.setAttribute("aria-label", (i + 1) + "번째 종류");
      sel.addEventListener("change", function () { r.kind = sel.value; save(); draw(); });
      name.type = "text"; name.placeholder = "이름(선택)"; name.maxLength = 30; name.value = r.name; name.autocomplete = "off"; name.setAttribute("aria-label", (i + 1) + "번째 이름");
      name.addEventListener("input", function () { r.name = name.value.trim(); save(); draw(); });
      amt.setAttribute("aria-label", (i + 1) + "번째 금액(만원)");
      money(amt, function () { return r.amount; }, function (v) { r.amount = v; });
      wrap.appendChild(amt); wrap.appendChild(document.createTextNode(" 만원"));
      del.type = "button"; del.setAttribute("aria-label", tag + "삭제");
      del.addEventListener("click", function () { state.rows.splice(i, 1); save(); drawRows(); draw(); });
      [sel, name, wrap, del].forEach(function (x) { li.appendChild(x); });
      box.appendChild(li);
    });
  }
  function bar(node, vals) {
    clear(node);
    CLASSES.forEach(function (c) { var v = vals[c[0]]; if (v <= 0) return; var s = el("span", null, "k-" + c[0]); s.style.flexGrow = v; if (v >= 9) s.appendChild(el("em", Math.round(v) + "%")); node.appendChild(s); });
  }
  function draw() {
    if (!DEC) return;
    var s = summarize(state.rows, DEC.chip_share), g = gaps(s, DEC.target), has = s.total > 0;
    $("pf-total").textContent = has ? "합계 " + won(s.total) : "";
    $("pf-result").hidden = !has;
    $("pf-empty").hidden = has;
    var body = clear($("pf-body"));
    g.list.forEach(function (x) {
      var tr = el("tr"), th = el("th"); th.scope = "row"; th.appendChild(el("i", null, "k-" + x.id)); th.appendChild(document.createTextNode(x.name)); tr.appendChild(th);
      tr.appendChild(el("td", has ? pct(x.now) : "—", "num")); tr.appendChild(el("td", pct(x.target), "num"));
      tr.appendChild(el("td", !has ? "—" : Math.abs(x.diff) < 0.5 ? "그대로" : won(Math.abs(x.diff)) + (x.diff > 0 ? " 부족" : " 초과"), "num")); body.appendChild(tr);
    });
    $("pf-now-row").hidden = !has;
    var now = {}; g.list.forEach(function (x) { now[x.id] = x.now; }); bar($("pf-now"), now); bar($("pf-goal"), DEC.target);
    if (!has) return;
    var over = g.list.slice().sort(function (a, b) { return a.diff - b.diff; });
    $("pf-say").textContent = !g.far ? "모든 자산이 목표와 5%p 안쪽입니다. 지금은 옮기지 않아도 됩니다."
      : ga(over[0].name) + " 목표보다 " + won(-over[0].diff) + " 많고, " + ga(over[over.length - 1].name) + " " + won(over[over.length - 1].diff) + " 적습니다.";
    var add = clear($("pf-add-out"));
    if (state.add > 0) spread(s, DEC.target, state.add).forEach(function (x) { var li = el("li"); li.appendChild(el("span", x.name)); li.appendChild(el("b", won(x.amount))); add.appendChild(li); });
    var risk = clear($("pf-risk"));
    var fact = function (lab, val, note) { var li = el("li"); li.appendChild(el("span", lab)); li.appendChild(el("b", val)); li.appendChild(el("small", note)); risk.appendChild(li); };
    var cp = s.chip / s.total * 100, up = s.usd / s.total * 100;
    fact("반도체", pct(cp), "반 토막 나면 전체 " + pct(-cp / 2) + (s.hidden > 0 ? ". 코스피 ETF 속 " + won(s.hidden) + " 포함" : ""));
    fact("달러에 묶인 돈", pct(up), "환율이 10% 내리면 전체 " + pct(-up / 10));
    if (s.top) fact("가장 큰 종목: " + s.top.name, pct(s.top.amount / s.total * 100), "반 토막 나면 전체 " + pct(-s.top.amount / s.total * 50));
    var st = clear($("pf-stress"));
    DEC.episodes.forEach(function (e) {
      var r = stress(state.rows, e), tr = el("tr"), th = el("th", e.name); th.scope = "row"; th.appendChild(el("small", e.from.replace("-", ".") + "~" + e.to.replace("-", "."))); tr.appendChild(th);
      tr.appendChild(el("td", pct(r.pct), "num")); tr.appendChild(el("td", (r.change < 0 ? "−" : "+") + won(Math.abs(r.change)), "num")); st.appendChild(tr);
    });
  }
  /* 이번 달 비중과 이유. 문장은 decision.json에 코드가 만들어 둔 것을 그대로 보여 준다. */
  function list(id, rows, a, b) { var box = clear($(id)); (rows || []).forEach(function (r) { var li = el("li"); li.appendChild(el("b", r[a])); li.appendChild(el("span", r[b])); box.appendChild(li); }); return (rows || []).length > 0; }
  function explain(d) {
    $("pf-date").textContent = d.date + " 기준";
    if (d.title) $("pf-title").textContent = d.title;
    if (d.answer) $("pf-answer").textContent = d.answer;
    bar($("pf-target"), d.target);
    if (d.prev_label) $("pf-prev-label").textContent = d.prev_label;
    var body = clear($("pf-mix"));
    CLASSES.forEach(function (c) {
      var tr = el("tr"), th = el("th"), g = d.gap && d.gap[c[0]]; th.scope = "row"; th.appendChild(el("i", null, "k-" + c[0])); th.appendChild(document.createTextNode(c[1])); tr.appendChild(th);
      tr.appendChild(el("td", pct(d.target[c[0]]), "num")); tr.appendChild(el("td", d.prev_target ? pct(d.prev_target[c[0]]) : "—", "num"));
      tr.appendChild(el("td", g == null ? "—" : (g > 0 ? "+" : "") + pct(g), "num")); body.appendChild(tr);
    });
    list("pf-steps", d.steps, "title", "text"); $("sec-flip").hidden = !list("pf-flips", d.flips, "title", "text"); $("sec-contra").hidden = !list("pf-contra", d.objections, "title", "detail");
    $("pf-loss").hidden = !d.loss; $("pf-loss").textContent = d.loss || "";
    var t = clear($("pf-chip-text")); (d.chip_text || []).forEach(function (x) { t.appendChild(el("p", x)); });
    var f = clear($("pf-chip"));
    (d.chip_facts || []).forEach(function (x) { var li = el("li"), v = el("b", x.value); li.appendChild(el("span", x.label)); if (/^https:\/\/jihokim1108\.github\.io\//.test(x.href || "")) { var a = el("a", x.value); a.href = x.href; v = el("b"); v.appendChild(a); } li.appendChild(v); li.appendChild(el("small", x.note)); f.appendChild(li); });
    $("sec-chip").hidden = !(d.chip_text || []).length;
    document.querySelectorAll(".ru-jump ol a").forEach(function (a) { var s = document.getElementById(a.getAttribute("href").slice(1)); a.parentNode.hidden = !s || s.hidden; });
  }
  function init() {
    if (!$("pf-rows")) return;
    load(); drawRows();
    money($("pf-add"), function () { return state.add; }, function (v) { state.add = v; });
    $("pf-more").addEventListener("click", function () { state.rows.push({ name: "", kind: "kr_stock", amount: 0 }); save(); drawRows(); var a = $("pf-rows").lastChild.querySelector("select"); a.focus(); });
    $("pf-clear").addEventListener("click", function () { state = { rows: START.map(function (r) { return { name: "", kind: r.kind, amount: 0 }; }), add: 0 }; try { localStorage.removeItem(KEY); } catch (e) { /* 무시 */ } $("pf-add").value = ""; drawRows(); draw(); });
    fetch($("pf").getAttribute("data-src"), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (d) {
      if (!d || !d.target || !Array.isArray(d.episodes)) throw new Error("형식 오류");
      DEC = d; explain(d); draw();
    }).catch(function (e) { $("pf-date").textContent = "불러오지 못함"; $("pf-answer").textContent = "비중을 불러오지 못했습니다(" + e.message + "). 잠시 뒤 새로고침해 주세요."; });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})(this);

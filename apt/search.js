/* 단지 검색: 부분 일치, 띄어쓰기 무시, 못 찾은 이유. 화면(combo)과 테스트(node)가 함께 쓴다. */
(function (root) {
  "use strict";
  function norm(t) { return String(t || "").normalize("NFC").replace(/[\s·・()\-_.,]+/g, "").toLowerCase(); }
  /* list: [{name, place, n}] → 맞는 항목을 이름이 앞에서 맞는 것, 거래 많은 것 순서로 */
  function search(list, q) {
    var k = norm(q);
    if (!k) return [];
    return list.map(function (c) {
      var nm = norm(c.name), pl = norm(c.place), s = -1;
      if (nm === k || nm + pl === k) s = 0;
      else if (nm.indexOf(k) === 0) s = 1;
      else if (nm.indexOf(k) > 0) s = 2;
      else if ((nm + pl).indexOf(k) >= 0 || (pl + nm).indexOf(k) >= 0) s = 3;
      return { c: c, s: s };
    }).filter(function (x) { return x.s >= 0; })
      .sort(function (a, b) { return a.s - b.s || (b.c.n || 0) - (a.c.n || 0) || (a.c.name < b.c.name ? -1 : 1); })
      .map(function (x) { return x.c; });
  }
  /* 고른 것으로 볼 수 있는 단 하나의 단지. 이름 전체가 같은 곳이 하나거나, 맞는 곳이 하나뿐일 때 */
  function only(list, q) {
    var hits = search(list, q), k = norm(q);
    if (k.length < 2 || !hits.length) return null;
    var exact = hits.filter(function (c) { return norm(c.name) === k || norm(c.name) + norm(c.place) === k; });
    if (exact.length === 1) return exact[0];
    return hits.length === 1 ? hits[0] : null;
  }
  /* 은/는: 마지막 한글의 받침으로 고른다(㎡로 끝나면 '는') */
  function josa(w) { var c = String(w).charCodeAt(String(w).length - 1); return w + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? "은" : "는"); }
  /* 못 찾은 이유. regions: 단지까지 모으는 지역 이름, others: 단지는 안 모으는 지역·동 이름 */
  function why(q, regions, others) {
    var k = norm(q), out = others.filter(function (o) { var n = norm(o); return n && (k.indexOf(n) >= 0 || (k.length >= 2 && n.indexOf(k) >= 0)); })[0];
    var list = regions.join("·");
    if (out) return josa(out) + " 분석 지역 밖이다. 단지 시세는 " + list + "만 모은다.";
    return "이 이름의 단지를 찾지 못했다. 분석 지역(" + list + ") 밖이거나 최근 2년 거래가 없는 단지다. 이름 일부만 넣어 보거나, 비워 두고 매도 예상가를 직접 넣을 수 있다.";
  }
  /* 만원 단위 숫자를 읽기 쉬운 금액으로: 184000 → 18억 4,000만원 */
  function moneyText(v) {
    if (v === null || v === undefined || v === "" || isNaN(v)) return "";
    var a = Math.round(Math.abs(Number(v))), e = Math.floor(a / 10000), m = a % 10000;
    if (!a) return "0원";
    return (v < 0 ? "−" : "") + (e ? e.toLocaleString("ko-KR") + "억" + (m ? " " : "원") : "") + (m ? m.toLocaleString("ko-KR") + "만원" : "");
  }
  /* 자금 계산에 필요한 값이 들어왔는가. 미입력과 0원을 구분한다. */
  function fundsReady(u, home) {
    if (home && !home.price) return { ok: false, need: "sellPrice", why: josa(home.name) + " 최근 6개월 거래가 없다. 매도 예상가를 넣으면 계산한다." };
    if (u.cash === null || u.cash === undefined) return { ok: false, need: "cash", why: "내 조건 입력 후 계산" };
    return { ok: true };
  }
  var API = { norm: norm, search: search, only: only, why: why, moneyText: moneyText, fundsReady: fundsReady };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; return; }
  root.AptSearch = API;

  /* 입력 칸을 부분 일치 목록으로. opts: {list(), why(q), onPick(c)} */
  var seq = 0;
  root.AptSearch.combo = function (inp, opts) {
    var id = "apt-cb-" + (++seq), box = document.createElement("span"), ul = document.createElement("ul"), msg = document.createElement("span");
    box.className = "apt-cb"; ul.className = "apt-m-hits"; ul.id = id; ul.hidden = true; ul.setAttribute("role", "listbox"); ul.setAttribute("aria-label", "단지 검색 결과");
    msg.className = "apt-cb-msg"; msg.setAttribute("role", "status");
    inp.parentNode.insertBefore(box, inp); box.appendChild(inp); box.appendChild(ul); box.appendChild(msg);
    inp.removeAttribute("list");
    [["role", "combobox"], ["aria-autocomplete", "list"], ["aria-expanded", "false"], ["aria-controls", id], ["autocomplete", "off"], ["spellcheck", "false"]].forEach(function (a) { inp.setAttribute(a[0], a[1]); });
    var hits = [], on = -1, SHOW = 8;
    function close() { ul.hidden = true; on = -1; inp.setAttribute("aria-expanded", "false"); inp.removeAttribute("aria-activedescendant"); }
    function pick(c) { if (!c) return; inp.value = c.label; close(); msg.textContent = ""; opts.onPick(c); }
    function mark() {
      Array.prototype.forEach.call(ul.querySelectorAll("[role=option]"), function (li, i) { li.setAttribute("aria-selected", i === on ? "true" : "false"); if (i === on) li.scrollIntoView({ block: "nearest" }); });
      if (on >= 0) inp.setAttribute("aria-activedescendant", id + "-" + on); else inp.removeAttribute("aria-activedescendant");
    }
    function show() {
      var q = inp.value.trim();
      while (ul.firstChild) ul.removeChild(ul.firstChild);
      msg.textContent = "";
      if (!q) { close(); return; }
      var all = search(opts.list(), q);
      hits = all.slice(0, SHOW); on = hits.length === 1 ? 0 : -1;
      if (!hits.length) { close(); if (norm(q).length >= 2) msg.textContent = opts.why(q); return; }
      hits.forEach(function (c, i) {
        var li = document.createElement("li"), a = document.createElement("span"), b = document.createElement("span");
        li.id = id + "-" + i; li.setAttribute("role", "option"); li.className = "apt-m-hit";
        a.className = "apt-m-hit-name"; a.textContent = c.name; b.className = "apt-m-hit-sub"; b.textContent = c.place;
        li.appendChild(a); li.appendChild(b);
        li.addEventListener("mousedown", function (e) { e.preventDefault(); pick(c); });
        ul.appendChild(li);
      });
      if (all.length > SHOW) { var more = document.createElement("li"); more.className = "apt-m-hit-none"; more.setAttribute("role", "presentation"); more.textContent = "외 " + (all.length - SHOW) + "곳. 이름을 더 넣으면 좁혀진다"; ul.appendChild(more); }
      ul.hidden = false; inp.setAttribute("aria-expanded", "true"); mark();
    }
    inp.addEventListener("input", show);
    inp.addEventListener("keydown", function (e) {
      if (e.isComposing) return;
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && ul.hidden) show();
      if (e.key === "ArrowDown" && hits.length) { on = (on + 1) % hits.length; mark(); e.preventDefault(); }
      else if (e.key === "ArrowUp" && hits.length) { on = (on - 1 + hits.length) % hits.length; mark(); e.preventDefault(); }
      else if (e.key === "Enter") { if (!ul.hidden) { pick(hits[on >= 0 ? on : 0]); e.preventDefault(); } }
      else if (e.key === "Escape") close();
    });
    // 한 곳만 맞으면 목록에서 고르지 않고 나가도 그 단지로 정한다.
    inp.addEventListener("blur", function () {
      close();
      var c = only(opts.list(), inp.value);
      if (c && inp.value !== c.label) pick(c);
      else if (!c && inp.value.trim() && !msg.textContent) msg.textContent = "맞는 단지가 여러 곳이다. 목록에서 하나를 골라 달라.";
    });
    return { clear: function () { msg.textContent = ""; close(); } };
  };
})(this);

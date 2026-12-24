/* 관심 단지. 이 브라우저(localStorage)에만 저장한다. 서버로 보내는 것은 없다.
   저장: [{id, area, name, at}] — id는 market.json 단지 id(시군구|동|단지명), area는 보려는 전용면적.
   map.js는 window.AptFav로 담고 빼며, 바뀌면 "apt:fav" 이벤트가 나간다. 목록은 #apt-fav-out에 그린다. */
(function () {
  "use strict";
  var KEY = "apt.fav.v1";
  var C = window.AptCalc;
  var S = null;

  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(v) ? v.filter(function (x) { return x && typeof x.id === "string"; }) : [];
    } catch (e) { return []; }
  }
  var list = read();
  function fire() { try { document.dispatchEvent(new CustomEvent("apt:fav", { detail: list.slice() })); } catch (e) { /* old browser */ } }
  function write() { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* private mode: 이 화면에서만 유지 */ } fire(); }
  function idx(id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return i; return -1; }

  var Fav = {
    all: function () { return list.slice(); },
    has: function (id) { return idx(id) >= 0; },
    add: function (id, area, name) {
      if (idx(id) >= 0) return;
      list.push({ id: id, area: area || null, name: name || "", at: new Date().toISOString().slice(0, 10) });
      write();
    },
    remove: function (id) { var i = idx(id); if (i >= 0) { list.splice(i, 1); write(); } },
    setArea: function (id, area) { var i = idx(id); if (i >= 0 && list[i].area !== area) { list[i].area = area; write(); } }
  };
  window.AptFav = Fav;
  // 다른 탭에서 바꾼 것도 따라간다.
  window.addEventListener("storage", function (e) { if (e.key === KEY) { list = read(); fire(); } });

  /* ── 목록 ─────────────────────────────────────────────── */
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (attrs[k] === null || attrs[k] === undefined) return;
      if (k === "text") el.textContent = attrs[k]; else el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  function $(id) { return document.getElementById(id); }
  function won(v) { return v === null || v === undefined || isNaN(v) ? "–" : C.wonText(v); }
  function near(c, area) {
    var want = Number(area) || 84;
    return c.sizes.filter(function (z) { return z.area === Number(area); })[0] ||
      c.sizes.reduce(function (a, b) { return Math.abs(b.area - want) < Math.abs(a.area - want) ? b : a; });
  }

  function addForm() {
    var inp = h("input", { name: "favComplex", list: "apt-complex-list", placeholder: "단지명으로 찾기", "aria-label": "관심 단지로 담을 단지" });
    var btn = h("button", { type: "submit", class: "ru-btn apt-mini", text: "담기" });
    var msg = h("p", { class: "ru-small ru-muted apt-fav-msg", role: "status" });
    var f = h("form", { class: "apt-form apt-fav-add", autocomplete: "off" }, [inp, btn]);
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var c = S && S.byLabel[inp.value.trim()];
      if (!c) { msg.textContent = "목록에 있는 단지 이름을 골라 주세요."; return; }
      if (Fav.has(c.id)) { msg.textContent = c.name + "은(는) 이미 담겨 있다."; return; }
      Fav.add(c.id, near(c, 84).area, c.name);
      inp.value = ""; msg.textContent = c.name + "을(를) 담았다.";
    });
    return h("div", null, [f, msg]);
  }

  function row(f) {
    var c = S.byId[f.id];
    if (!c) {
      var gone = h("button", { type: "button", class: "ru-btn apt-mini", text: "빼기" });
      gone.addEventListener("click", function () { Fav.remove(f.id); });
      return h("tr", null, [h("td", { "data-label": "단지" }, [f.name || f.id.split("|").pop(), h("span", { class: "ru-small ru-muted", text: " · 최근 2년 거래가 없어 지금 자료에 없다" })]),
        h("td", { "data-label": "급지", text: "–" }), h("td", { "data-label": "평형", text: "–" }), h("td", { "data-label": "6개월 중위", class: "num", text: "–" }),
        h("td", { "data-label": "마지막 실거래", class: "num", text: "–" }), h("td", { "data-label": "전세 중위", class: "num", text: "–" }),
        h("td", { "data-label": "세대수", class: "num", text: "–" }), h("td", { class: "apt-fav-act" }, [gone])]);
    }
    var z = near(c, f.area);
    var sel = h("select", { "aria-label": c.name + " 전용면적" }, c.sizes.map(function (s2) {
      var o = h("option", { value: s2.area, text: s2.area + "㎡" });
      if (s2 === z) o.selected = true;
      return o;
    }));
    sel.addEventListener("change", function () { Fav.setArea(f.id, Number(sel.value)); });
    var see = h("button", { type: "button", class: "ru-btn apt-mini", text: "지도" });
    see.addEventListener("click", function () { if (window.AptMap) window.AptMap.showComplex(c.id, z.area); });
    var lim = h("button", { type: "button", class: "ru-btn apt-mini", text: "한계 시세" });
    lim.addEventListener("click", function () {
      var t = $("apt-target");
      if (!t) return;
      t.elements.tComplex.value = c.label;
      t.elements.tComplex.dispatchEvent(new Event("change", { bubbles: true }));
      var a = t.elements.tArea; if (a) { a.value = String(z.area); a.dispatchEvent(new Event("change", { bubbles: true })); }
      var sec = $("limit"); if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    var del = h("button", { type: "button", class: "ru-btn apt-mini", text: "빼기", "aria-label": c.name + " 관심 단지에서 빼기" });
    del.addEventListener("click", function () { Fav.remove(f.id); });
    var jr = z.jeonse && z.med ? " (" + (z.jeonse / z.med * 100).toFixed(0) + "%)" : "";
    return h("tr", null, [
      h("td", { "data-label": "단지" }, [h("strong", { text: c.name }), h("span", { class: "ru-small ru-muted", text: " " + c.place + (c.built ? " · " + c.built + "년" : "") })]),
      h("td", { "data-label": "급지" }, [h("span", { class: "apt-grade", "data-g": c.grade ? Math.floor(c.grade) : "", text: c.grade ? (c.g.own ? "단지 " : "동네 ") + Number(c.grade).toFixed(1) : "미정" }), h("span", { class: "ru-small ru-muted", text: c.g.own ? " 동네 " + (c.dongGrade ? Number(c.dongGrade).toFixed(1) : "미정") : c.grade ? " 단지 거래 부족" : "" })]),
      h("td", { "data-label": "평형" }, [sel]),
      h("td", { "data-label": "6개월 중위", class: "num" }, [won(z.med), h("span", { class: "ru-muted ru-small", text: " · " + (z.n6 || 0) + "건" })]),
      h("td", { "data-label": "마지막 실거래", class: "num" }, [z.last ? won(z.last.price) : "–", z.last ? h("span", { class: "ru-muted ru-small", text: " · " + z.last.date }) : null]),
      h("td", { "data-label": "전세 중위", class: "num", text: won(z.jeonse) + jr }),
      h("td", { "data-label": "세대수", class: "num", text: c.hh ? c.hh.toLocaleString("ko-KR") : "–" }),
      h("td", { class: "apt-fav-act" }, [see, lim, del])]);
  }

  function render() {
    var out = $("apt-fav-out");
    if (!out || !S) return;
    while (out.firstChild) out.removeChild(out.firstChild);
    out.appendChild(addForm());
    if (!list.length) {
      out.appendChild(h("p", { class: "ru-notice", text: "아직 담은 단지가 없다. 위에서 단지 이름으로 담거나, 지도에서 단지 점을 누르고 '관심 단지에 담기'를 누르면 된다." }));
      return;
    }
    var heads = ["단지", "급지", "평형", "6개월 중위", "마지막 실거래", "전세 중위", "세대수", ""];
    var num = { "6개월 중위": 1, "마지막 실거래": 1, "전세 중위": 1, "세대수": 1 };
    out.appendChild(h("div", { class: "ru-table-wrap" }, [h("table", { class: "ru-table apt-fav-table" }, [
      h("caption", { class: "ru-small ru-muted", text: "관심 단지 " + list.length + "곳 · 담은 순서" }),
      h("thead", null, [h("tr", null, heads.map(function (t) { return h("th", { scope: "col", class: num[t] ? "num" : null, text: t }); }))]),
      h("tbody", null, list.map(row))])]));
  }

  function start(data) { if (S) return; S = data; render(); }
  document.addEventListener("apt:fav", render);
  if (window.AptData) start(window.AptData);
  document.addEventListener("apt:data", function (e) { start(e.detail); });
})();

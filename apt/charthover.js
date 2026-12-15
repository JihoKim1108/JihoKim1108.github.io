/* 월별 그래프 위에 커서(손가락)를 올리면 그 달의 값을 말풍선으로 보여 준다.
   AptChartHover.attach(svg, { W, H, x0, x1, y0, y1, n, xOf(j), rows(j) → { title, items: [{ label, value, cls }] } })
   SVG 좌표(viewBox)로 받은 그래프 영역 위에 투명한 판을 깔고, 가장 가까운 달에 세로선과 점을 그린다.
   값은 전부 textContent로 넣는다. */
(function (root) {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  function sv(tag, attrs) { var e = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; }
  function attach(svg, o) {
    var wrap = document.createElement("div");
    wrap.className = "apt-hov-wrap";
    var tip = document.createElement("div");
    tip.className = "apt-hov-tip";
    tip.setAttribute("aria-hidden", "true");
    tip.hidden = true;
    var guide = sv("line", { class: "apt-hov-line", y1: o.y0, y2: o.y1, x1: 0, x2: 0, visibility: "hidden" });
    var dots = sv("g", { class: "apt-hov-dots" });
    var pad = sv("rect", { x: o.x0, y: o.y0, width: Math.max(1, o.x1 - o.x0), height: Math.max(1, o.y1 - o.y0), class: "apt-hov-pad" });
    svg.appendChild(guide); svg.appendChild(dots); svg.appendChild(pad);
    var last = -1;
    function hide() { last = -1; tip.hidden = true; guide.setAttribute("visibility", "hidden"); while (dots.firstChild) dots.removeChild(dots.firstChild); }
    function show(ev) {
      var r = svg.getBoundingClientRect();
      if (!r.width) return;
      var sx = (ev.clientX - r.left) * o.W / r.width, best = -1, bd = Infinity;
      for (var j = 0; j < o.n; j++) { var d = Math.abs(o.xOf(j) - sx); if (d < bd) { bd = d; best = j; } }
      if (best < 0) return;
      var info = o.rows(best);
      if (!info || !info.items.length) { hide(); return; }
      if (best !== last) {
        last = best;
        var gx = o.xOf(best);
        guide.setAttribute("x1", gx); guide.setAttribute("x2", gx); guide.setAttribute("visibility", "visible");
        while (dots.firstChild) dots.removeChild(dots.firstChild);
        info.items.forEach(function (it) { if (it.y !== undefined && it.y !== null) dots.appendChild(sv("circle", { cx: gx, cy: it.y, r: 4, class: "apt-hov-dot " + (it.cls || "") })); });
        while (tip.firstChild) tip.removeChild(tip.firstChild);
        var t = document.createElement("b"); t.textContent = info.title; tip.appendChild(t);
        info.items.forEach(function (it) {
          var row = document.createElement("span"); row.className = "apt-hov-row";
          var sw = document.createElement("i"); sw.className = "apt-hov-sw " + (it.cls || ""); row.appendChild(sw);
          row.appendChild(document.createTextNode(it.label + " "));
          var v = document.createElement("strong"); v.textContent = it.value; row.appendChild(v);
          tip.appendChild(row);
        });
      }
      tip.hidden = false;
      var wr = wrap.getBoundingClientRect(), px = (o.xOf(best) * r.width / o.W) + (r.left - wr.left);
      var tw = tip.offsetWidth, left = px + 12;
      if (left + tw > wr.width) left = px - 12 - tw;
      tip.style.left = Math.max(0, left) + "px";
      tip.style.top = Math.max(0, (ev.clientY - wr.top) - tip.offsetHeight - 10) + "px";
    }
    pad.addEventListener("pointermove", show);
    pad.addEventListener("pointerdown", show);
    pad.addEventListener("pointerleave", hide);
    wrap.appendChild(svg);
    wrap.appendChild(tip);
    return wrap;
  }
  root.AptChartHover = { attach: attach };
})(this);

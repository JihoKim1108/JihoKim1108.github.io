(function () {
  "use strict";
  function selectAgent(id, scroll) {
    document.querySelectorAll("[data-agent-panel]").forEach(function (p) {
      p.classList.toggle("active", p.getAttribute("data-agent-panel") === id);
    });
    document.querySelectorAll(".srow").forEach(function (r) { r.classList.toggle("selected", r.dataset.agent === id); });
    document.querySelectorAll(".chip-btn").forEach(function (b) { b.classList.toggle("active", b.dataset.agent === id); });
    if (scroll) { var el = document.getElementById("sec-agent-detail"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }
  document.querySelectorAll(".srow").forEach(function (r) { r.addEventListener("click", function () { selectAgent(r.dataset.agent, true); }); });
  document.querySelectorAll(".chip-btn").forEach(function (b) { b.addEventListener("click", function () { selectAgent(b.dataset.agent, false); }); });
  var first = document.querySelector(".srow");
  if (first) selectAgent(first.dataset.agent, false);

  document.querySelectorAll("a.anchor-link").forEach(function (a) {
    a.addEventListener("click", function () { var d = document.querySelector("details.all-anchors"); if (d) d.open = true; });
  });

  function selectThread(id, scroll) {
    document.querySelectorAll(".thread-btn").forEach(function (x) { x.classList.toggle("active", x.dataset.thread === id); });
    document.querySelectorAll("[data-thread-panel]").forEach(function (p) {
      p.classList.toggle("active", p.getAttribute("data-thread-panel") === id);
    });
    if (scroll) { var el = document.getElementById("sec-compare"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }
  document.querySelectorAll(".thread-btn").forEach(function (b) { b.addEventListener("click", function () { selectThread(b.dataset.thread, false); }); });
  document.querySelectorAll(".to-thread").forEach(function (l) {
    l.addEventListener("click", function (ev) {
      ev.preventDefault();
      selectThread(l.dataset.thread, true);
    });
  });
  document.querySelectorAll(".map-agent").forEach(function (b) { b.addEventListener("click", function () { selectThread(b.dataset.thread, true); }); });

  document.querySelectorAll(".to-tab").forEach(function (l) {
    l.addEventListener("click", function (ev) {
      ev.preventDefault();
      var t = document.getElementById(l.dataset.tab); if (t) { t.click(); t.scrollIntoView({ behavior: "smooth", block: "start" }); }
    });
  });

})();

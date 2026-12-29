/* 홈 카드: 최신 회차와 실제 마지막 갱신일, 갱신 지연 표시. 날짜 계산은 테스트(node)와 함께 쓴다. */
(function (root) {
  "use strict";
  var DAY = 86400000, LATE_DAYS = 2;
  function utc(iso) { return Date.parse(String(iso).slice(0, 10) + "T00:00:00Z"); }
  function iso(ms) { return new Date(ms).toISOString().slice(0, 10); }
  /* 가장 최근 예정일. weekly: 오늘을 포함한 지난 토요일, daily: 오늘 */
  function lastDue(kind, today) {
    var t = utc(today);
    if (kind === "daily") return iso(t);
    return iso(t - ((new Date(t).getUTCDay() + 1) % 7) * DAY);
  }
  /* 예정보다 2일 넘게 늦었는가. 주간 회차는 데이터 기준일(금)로 적히기도 해서 예정일 하루 전까지는 그 회차로 본다. */
  function overdue(kind, date, today) {
    var d = utc(date), t = utc(today);
    if (isNaN(d) || isNaN(t)) return false;
    if (kind === "daily") return t - d > LATE_DAYS * DAY;
    var due = utc(lastDue(kind, today));
    if (t - due <= LATE_DAYS * DAY) due -= 7 * DAY;   // 이번 예정일은 아직 여유가 있다
    return d < due - DAY;
  }
  /* 한국 시각의 오늘 */
  function todayKST(now) { return new Date((now || Date.now()) + 9 * 3600000).toISOString().slice(0, 10); }
  var API = { lastDue: lastDue, overdue: overdue, todayKST: todayKST };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; return; }
  root.HubDates = API;

  function getJSON(url) {
    if (!window.fetch) return Promise.reject(new Error("브라우저가 불러오기를 지원하지 않음"));
    var timeout = new Promise(function (_, no) { window.setTimeout(function () { no(new Error("응답 지연(8초)")); }, 8000); });
    return Promise.race([fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }), timeout]);
  }
  function showWhen(card, kind, date, held) {
    var el = card.querySelector("[data-hub-when]");
    if (!el || !date) return;
    el.textContent = "마지막 갱신 " + String(date).slice(0, 10) + " · " + (kind === "daily" ? "매일 갱신" : "매주 토요일 예정");
    if (held || overdue(kind, date, todayKST())) {
      var tag = document.createElement("span");
      tag.className = "ru-pill hub-late"; tag.setAttribute("data-state", "warn");
      tag.textContent = held ? "발행 지연" : "갱신 지연";
      el.appendChild(document.createTextNode(" ")); el.appendChild(tag);
    }
  }
  /* 핵심 숫자 2개와 직전 대비 변화 1개. 값이 없는 옛 형식이면 요약 문장을 그대로 둔다. */
  function facts(card, d) {
    var ul = card.querySelector(".ru-facts"), ch = card.querySelector(".ru-hub-change"), list = (d && Array.isArray(d.facts) ? d.facts : []).filter(function (x) { return x && x.label && x.value; }).slice(0, 2);
    while (ul.firstChild) ul.removeChild(ul.firstChild);
    list.forEach(function (x) {
      var li = document.createElement("li"), a = document.createElement("span"), b = document.createElement("b");
      a.textContent = x.label; b.textContent = x.value; li.appendChild(a); li.appendChild(b); ul.appendChild(li);
    });
    ul.hidden = !list.length;
    ch.hidden = !(d && d.change);
    ch.textContent = "";
    if (d && d.change) { var s = document.createElement("b"); s.textContent = "직전 대비 "; ch.appendChild(s); ch.appendChild(document.createTextNode(d.change)); }
    return list.length > 0;
  }
  function report(card) {
    var q = function (c) { return card.querySelector(c); };
    card.setAttribute("data-state", "loading");
    getJSON(card.getAttribute("data-hub-src")).then(function (d) {
      if (!d || !d.title || !(d.url || d.target)) throw new Error("형식 오류");
      q(".ru-latest-title").textContent = d.headline || d.title;
      q(".ru-latest-meta").textContent = [d.label, d.date].filter(Boolean).join(" · ");
      var has = facts(card, d), hold = d.hold ? "이번 주 발행 지연 · " + d.hold.reason + " 아래는 직전 회차다. " : "";
      q(".ru-latest-summary").textContent = hold + (has ? "" : d.summary || d.answer || "");
      q(".ru-latest-summary").hidden = has && !hold;
      if (d.url) q(".ru-latest-link").setAttribute("href", d.url);
      showWhen(card, "weekly", d.published || d.date, d.hold);
      card.setAttribute("data-state", "ok");
    }).catch(function (e) {
      card.setAttribute("data-state", "error");
      q(".ru-latest-title").textContent = "최신 회차 정보를 불러오지 못했습니다";
      q(".ru-latest-meta").textContent = "불러오기 실패: " + ((e && e.message) || "네트워크 오류");
      q(".ru-latest-summary").textContent = "아래 링크로 보고서를 직접 열 수 있습니다.";
    });
  }
  function apt(card) {
    getJSON(card.getAttribute("data-apt-meta")).then(function (m) {
      if (m.sample) { card.querySelector("[data-hub-when]").textContent = "예시 데이터 · 실거래 연결 전"; return; }
      showWhen(card, "daily", m.generated_at);
      if (m.card && m.card.headline && facts(card, m.card)) {
        card.querySelector(".ru-latest-title").textContent = m.card.headline;
        card.querySelector(".ru-latest-summary").hidden = true;
      }
    }).catch(function () { /* 카드의 고정 문구를 그대로 둔다 */ });
  }
  function init() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-hub-src]"), report);
    Array.prototype.forEach.call(document.querySelectorAll("[data-apt-meta]"), apt);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})(this);

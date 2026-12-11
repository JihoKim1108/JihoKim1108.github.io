/* 급지 비교 계산. 금액 단위는 모두 만원. 화면(app.js)과 테스트(node)가 함께 쓴다.
   추정치다: 세금·수수료는 상한·일반 규칙만 반영하고, 개인 사정(감면, 다른 부채 구조)은 넣지 않는다. */
(function (root) {
  "use strict";

  /* 대출 규칙: policy.loan.regulated / capital_area */
  function loanRule(policy, sgg) {
    var r = (policy.regions || {})[sgg] || {};
    var regulated = r.adjusted || r.speculative;
    return regulated ? policy.loan.regulated : policy.loan.capital_area;
  }

  function capFor(rule, price) {
    for (var i = 0; i < rule.caps.length; i++) {
      var c = rule.caps[i];
      if (c.upto === null || price <= c.upto) return c.cap;
    }
    return 0;
  }

  /* 원리금 균등, 연 이자율 pct, years년 → 연 상환액 1원당 빌릴 수 있는 원금 */
  function annuityFactor(pct, years) {
    var i = pct / 100 / 12, n = years * 12;
    if (i <= 0) return n / 12;
    return ((1 - Math.pow(1 + i, -n)) / i) / 12;
  }

  /* opts: {income, otherDebtPay, rate} (만원·연) — income이 없으면 DSR은 따지지 않는다 */
  function loanLimit(policy, sgg, price, opts) {
    opts = opts || {};
    var rule = loanRule(policy, sgg);
    var byLtv = Math.floor(price * rule.ltv);
    var byCap = capFor(rule, price);
    var out = { ltv: byLtv, cap: byCap, dsr: null, rule: rule.label };
    if (opts.income > 0) {
      var room = opts.income * policy.loan.dsr_ratio - (opts.otherDebtPay || 0);
      out.dsr = Math.max(0, Math.floor(room * annuityFactor((opts.rate || 4) + policy.loan.stress_add_pct, policy.loan.term_years)));
    }
    var cands = [["ltv", byLtv], ["cap", byCap]];
    if (out.dsr !== null) cands.push(["dsr", out.dsr]);
    cands.sort(function (a, b) { return a[1] - b[1]; });
    out.limit = cands[0][1];
    out.by = cands[0][0];
    return out;
  }

  /* 취득세(1주택·일시적 2주택 기준) + 지방교육세 + 농특세(전용 85㎡ 초과) */
  function acqTax(price, area) {
    var rate;
    if (price <= 60000) rate = 1;
    else if (price <= 90000) rate = (price / 10000) * 2 / 3 - 3;
    else rate = 3;
    var pct = rate + rate * 0.1 + (area > 85 ? 0.2 : 0);
    return Math.round(price * pct / 100);
  }

  /* 매매 중개보수 상한 + 부가세 10% */
  function brokerFee(price) {
    var r, cap = null;
    if (price < 5000) { r = 0.006; cap = 25; }
    else if (price < 20000) { r = 0.005; cap = 80; }
    else if (price < 90000) r = 0.004;
    else if (price < 120000) r = 0.005;
    else if (price < 150000) r = 0.006;
    else r = 0.007;
    var fee = price * r;
    if (cap !== null) fee = Math.min(fee, cap);
    return Math.round(fee * 1.1);
  }

  /* 집 한 채를 사는 데 드는 현금.
     mode "live": 실거주(주담대), "gap": 전세 끼고(주담대 없음), loanAllowed=false면 주담대 0 */
  function requiredCash(policy, sgg, price, area, o) {
    o = o || {};
    var mode = o.mode || "live";
    var tax = acqTax(price, area), fee = brokerFee(price), moving = mode === "live" ? (o.moving || 0) : 0;
    var res = { mode: mode, price: price, tax: tax, fee: fee, moving: moving, loan: 0, jeonse: 0, loanInfo: null };
    if (mode === "gap") {
      if (!o.jeonse) return null;
      res.jeonse = o.jeonse;
    } else if (o.loanAllowed !== false) {
      res.loanInfo = loanLimit(policy, sgg, price, o);
      res.loan = res.loanInfo.limit;
    }
    res.cash = price + tax + fee + moving - res.loan - res.jeonse;
    return res;
  }

  /* 토허 스위치를 반영한 지역 정책. toheoOff=true면 모든 지역의 토허를 해제로 본다 */
  function effectivePolicy(policy, toheoOff) {
    if (!toheoOff) return policy;
    var p = JSON.parse(JSON.stringify(policy));
    Object.keys(p.regions).forEach(function (k) { p.regions[k].toheo = false; });
    return p;
  }

  function gapAllowed(policy, sgg) {
    var r = (policy.regions || {})[sgg];
    return !(r && r.toheo);
  }

  /* 내 자금. order: "sell_first" | "buy_first" | "rent_out" */
  function myFunds(u, order) {
    var cash = u.cash || 0;
    if (order === "rent_out") {
      var fromRent = (u.myJeonse || 0) - (u.existingLoan || 0);
      return { total: cash + fromRent, parts: [["보유 현금", cash], ["내 집 전세보증금", u.myJeonse || 0], ["기존 대출 상환", -(u.existingLoan || 0)]] };
    }
    var sellFee = brokerFee(u.sellPrice || 0);
    var net = (u.sellPrice || 0) - (u.existingLoan || 0) - sellFee - (u.capGainsTax || 0);
    return { total: cash + net, parts: [["보유 현금", cash], ["내 집 매도가", u.sellPrice || 0], ["기존 대출 상환", -(u.existingLoan || 0)],
      ["매도 중개보수", -sellFee], ["양도세(입력)", -(u.capGainsTax || 0)]] };
  }

  function wonText(v) {
    var a = Math.abs(Math.round(v)), eok = Math.floor(a / 10000), man = a % 10000;
    return (v < 0 ? "−" : "") + (eok ? eok + "억" + (man ? " " + man.toLocaleString("ko-KR") + "만" : "") : man.toLocaleString("ko-KR") + "만");
  }

  function addMonths(iso, k) {
    if (!iso) return null;
    var d = new Date(iso + "T00:00:00");
    if (isNaN(d)) return null;
    var day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + k);
    var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    var mm = String(d.getMonth() + 1).padStart(2, "0"), dd = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + mm + "-" + dd;
  }

  /* 2년 실거주 시나리오 한 개 */
  function scenario(policy, u, target, order) {
    var funds = myFunds(u, order);
    var rules = policy.rules;
    var toheo = !gapAllowed(policy, target.sgg);
    var loanAllowed = order !== "rent_out";
    var need = requiredCash(policy, target.sgg, target.price, target.area, {
      mode: "live", loanAllowed: loanAllowed, moving: u.moving, income: u.income, otherDebtPay: u.otherDebtPay, rate: u.rate });
    var gap = (!toheo && target.jeonse) ? requiredCash(policy, target.sgg, target.price, target.area, { mode: "gap", jeonse: target.jeonse }) : null;
    var risks = [], timeline = [];
    var buyClose = u.buyClose || null, sellClose = u.sellClose || null;

    if (order === "sell_first") {
      if (sellClose) timeline.push([sellClose, "지금 집 잔금(매도 완료)"]);
      if (buyClose) timeline.push([buyClose, "새 집 잔금·전입"]);
      if (sellClose && buyClose && buyClose > sellClose) risks.push("매도 잔금과 매수 잔금 사이에 머물 곳이 필요하다.");
      risks.push("팔고 나서 살 집을 구하는 동안 상급지 시세가 오를 수 있다.");
    } else if (order === "buy_first") {
      if (buyClose) {
        timeline.push([buyClose, "새 집 잔금·주담대 실행·전입"]);
        timeline.push([addMonths(buyClose, rules.dispose_months), "지금 집 처분(명의 이전) 기한"]);
      }
      risks.push("주담대 실행일부터 " + rules.dispose_months + "개월 안에 지금 집을 팔고 명의 이전까지 끝내야 한다. 못 하면 대출을 회수당하고 3년간 주택 관련 대출이 막힌다.");
      var bridge = Math.max(0, need.cash - (u.cash || 0));
      if (bridge > 0) risks.push("새 집 잔금 때 지금 집 매도대금이 아직 없으면 보유 현금 외에 " + wonText(bridge) + "원이 먼저 필요하다. 계약금·중도금·잔금 일정을 맞춰야 한다.");
      if (u.myHasTenant) risks.push("지금 집에 세입자가 있으면 실거주할 매수자를 찾기 어려워 처분 기한이 빠듯할 수 있다.");
    } else {
      if (buyClose) {
        timeline.push([buyClose, "새 집 잔금·전입"]);
        timeline.push([addMonths(buyClose, rules.temp_two_home_years * 12), "일시적 2주택 처분 기한(현행 " + rules.temp_two_home_years + "년)"]);
        timeline.push([addMonths(buyClose, rules.temp_two_home_years_proposed * 12), "개편안대로면 처분 기한(" + rules.temp_two_home_years_proposed + "년, 국회 통과 미확인)"]);
      }
      risks.push("수도권에서 1주택자가 지금 집을 처분하지 않고 집을 더 사면 주담대를 받을 수 없다고 보고 대출 없이 계산했다.");
      risks.push("일시적 2주택 기한 안에 지금 집을 팔아야 취득세·양도세가 1주택 기준으로 적용된다. 기한을 넘기면 조정지역 2주택 취득세 중과 대상이 될 수 있다.");
    }
    if (toheo && buyClose) timeline.push([addMonths(buyClose, rules.residence_years * 12), rules.residence_years + "년 실거주 의무 끝(이후 매도·임대 가능)"]);
    if (toheo) risks.push("토지거래허가구역이라 허가 뒤 " + rules.residence_years + "년 동안 직접 살아야 하고, 그동안 팔거나 세를 줄 수 없다.");
    timeline = timeline.filter(function (t) { return t[0]; }).sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    return { order: order, funds: funds, need: need, gap: gap, shortfall: need.cash - funds.total, toheo: toheo, risks: risks, timeline: timeline };
  }

  /* 급지: grades = [{sgg, umd, name, grade}] → 단지 → 동 → 구 순서 */
  function gradeOf(grades, c) {
    var byName = null, byUmd = null, bySgg = null, nm = (c.name || "").replace(/\s+/g, "");
    for (var i = 0; i < grades.length; i++) {
      var g = grades[i];
      if (g.sgg !== c.sgg) continue;
      if (g.name) { if (nm.indexOf(g.name.replace(/\s+/g, "")) >= 0 && (!g.umd || g.umd === c.umd)) byName = g.grade; }
      else if (g.umd) { if (g.umd === c.umd) byUmd = g.grade; }
      else bySgg = g.grade;
    }
    return byName !== null ? byName : byUmd !== null ? byUmd : bySgg;
  }

  /* 후보로 쓸 만한 단지·평형인가: 표본이 너무 적거나, 거래가 드문 작은 단지이거나, 그 지역 평당가에 비해
     턱없이 싼(지분·소형 건물 같은) 거래는 한계 시세를 왜곡하므로 뺀다.
     u.minN6: 평형의 6개월 거래 수 하한(기본 3). u.minTrades24: 단지 전체 24개월 거래 수 하한(기본 20, 세대수 대용).
     u.minPppRatio: 지역 6개월 중위 평당가 대비 하한(기본 0.6). u.regionPpp: {시군구코드: 평당가}. u.filter === false면 거르지 않는다. */
  function candidateOk(c, s, u) {
    u = u || {};
    if (u.filter === false) return true;
    var minN6 = u.minN6 === undefined ? 3 : u.minN6, minT = u.minTrades24 === undefined ? 20 : u.minTrades24;
    var ratio = u.minPppRatio === undefined ? 0.6 : u.minPppRatio;
    if ((s.n6 || 0) < minN6) return false;
    var t24 = c.sizes.reduce(function (a, z) { return a + (z.n24 || 0); }, 0);
    if (t24 < minT) return false;
    var rp = u.regionPpp && u.regionPpp[c.sgg];
    if (rp && s.med && s.area && s.med / s.area * 3.3058 < rp * ratio) return false;
    return true;
  }

  /* 급지표에 없는 동의 급지를 실거래가로 추정한다.
     동마다 6개월 실거래 중위가를 ㎡당 가격으로 바꿔 거래 건수로 가중한 중앙값(동 시세)을 구하고,
     급지표에 있는 동 가운데 동 시세가 가장 가까운 k곳(로그 가격 거리)의 급지를 거리 역수로 가중 평균해 0.1 단위로 반올림한다.
     표본: 평형 40~135㎡, 6개월 거래가 있는 평형만, 동 전체 6개월 거래 minN건(기본 5) 이상.
     candidateOk와 같은 기준으로 작은 단지·지분 거래는 뺀다.
     반환: { "시군구|법정동": { grade, ppp(만원/3.3㎡), n, near: [[동 이름, 급지, ppp], …] } } */
  function dongPrice(list, u) {
    var pts = [], n = 0;
    list.forEach(function (c) {
      c.sizes.forEach(function (s) {
        if (!s.med || !s.n6 || s.area < 40 || s.area > 135) return;
        if (!candidateOk(c, s, { minN6: 1, minTrades24: u.minTrades24, minPppRatio: u.minPppRatio, regionPpp: u.regionPpp })) return;
        pts.push([s.med / s.area * 3.3058, s.n6]); n += s.n6;
      });
    });
    if (!pts.length) return null;
    pts.sort(function (a, b) { return a[0] - b[0]; });
    var half = n / 2, acc = 0;
    for (var i = 0; i < pts.length; i++) { acc += pts[i][1]; if (acc >= half) return { ppp: pts[i][0], n: n }; }
    return { ppp: pts[pts.length - 1][0], n: n };
  }

  /* 급지표에 없는 동의 급지를 실거래가로 추정한다.
     같은 시도에서 급지가 정해진 동(앵커)의 평당 실거래가 중앙값과 급지로 급지 = a + b·ln(평당가)를
     거래 건수 가중 최소제곱으로 맞춘 뒤, 급지 없는 동의 평당가를 넣어 0.1 단위로 반올림한다.
     "4.0 아래" 자리표시(4.5)는 앵커에서 뺀다. 거래가 minN건 미만인 동은 추정하지 않는다. */
  function estimateDongGrades(grades, complexes, u) {
    u = u || {};
    var minN = u.minN === undefined ? 5 : u.minN, minAnchors = u.minAnchors || 5;
    var groups = {};
    complexes.forEach(function (c) {
      var key = c.sgg + "|" + c.umd;
      (groups[key] = groups[key] || { sgg: c.sgg, umd: c.umd, list: [] }).list.push(c);
    });
    var bySido = {};
    function sido(k) { var t = bySido[k]; if (!t) t = bySido[k] = { anchors: [], todo: [] }; return t; }
    Object.keys(groups).forEach(function (key) {
      var g = groups[key], gs = g.list.map(function (c) { return gradeOf(grades, c); });
      var known = gs.filter(function (x) { return x !== null && x !== undefined; });
      var p = dongPrice(g.list, u);
      if (!p || p.n < minN) return;
      var t = sido(String(g.sgg).slice(0, 2));
      if (!known.length) { t.todo.push({ key: key, umd: g.umd, p: p }); return; }
      if (known.length !== gs.length) return;
      known.sort(function (a, b) { return a - b; });
      var gr = known[Math.floor(known.length / 2)];
      if (gr >= 4.5) return;
      t.anchors.push({ umd: g.umd, grade: gr, ppp: p.ppp, w: Math.sqrt(p.n) });
    });
    var out = {};
    Object.keys(bySido).forEach(function (sk) {
      var t = bySido[sk], A = t.anchors;
      if (A.length < minAnchors || !t.todo.length) return;
      var sw = 0, sx = 0, sy = 0;
      A.forEach(function (a) { var x = Math.log(a.ppp); sw += a.w; sx += a.w * x; sy += a.w * a.grade; });
      var mx = sx / sw, my = sy / sw, sxx = 0, sxy = 0;
      A.forEach(function (a) { var dx = Math.log(a.ppp) - mx; sxx += a.w * dx * dx; sxy += a.w * dx * (a.grade - my); });
      if (!sxx) return;
      var b = sxy / sxx, a0 = my - b * mx;
      if (!(b < 0)) return; // 비쌀수록 급지가 좋아지는 관계가 아니면 추정하지 않는다
      var err = 0, lo = Infinity;
      A.forEach(function (a) { err += Math.abs(a0 + b * Math.log(a.ppp) - a.grade); if (a.grade < lo) lo = a.grade; });
      err = Math.round(err / A.length * 10) / 10;
      t.todo.forEach(function (d) {
        var lp = Math.log(d.p.ppp);
        var gr = Math.min(4, Math.max(lo, a0 + b * lp));
        var near = A.map(function (a) { return { a: a, d: Math.abs(Math.log(a.ppp) - lp) }; })
          .sort(function (x, y) { return x.d - y.d; }).slice(0, 3);
        out[d.key] = { grade: Math.round(gr * 10) / 10, ppp: Math.round(d.p.ppp), n: d.p.n, err: err,
          near: near.map(function (x) { return [x.a.umd, x.a.grade, Math.round(x.a.ppp)]; }) };
      });
    });
    return out;
  }

  /* 한계 시세: 비교할 집 target {sgg, umd, name, area, price, grade}보다 급지가 높은(숫자가 작은) 단지 중
     minArea 이상에서 가장 싼 총액(byTotal)과 가장 적은 필요 현금(byCash) */
  function limitPrice(policy, complexes, grades, target, u) {
    var cands = [];
    complexes.forEach(function (c) {
      var g = u.gradeFor ? u.gradeFor(c) : gradeOf(grades, c);
      if (g === null || g === undefined || g >= target.grade) return;
      c.sizes.forEach(function (s) {
        if (!s.med || s.area < (u.minArea || 0) || !candidateOk(c, s, u)) return;
        var live = requiredCash(policy, c.sgg, s.med, s.area, { mode: "live", moving: u.moving, income: u.income, otherDebtPay: u.otherDebtPay, rate: u.rate });
        var gap = gapAllowed(policy, c.sgg) && s.jeonse ? requiredCash(policy, c.sgg, s.med, s.area, { mode: "gap", jeonse: s.jeonse }) : null;
        cands.push({ c: c, s: s, grade: g, est: !!c.gradeEst, price: s.med, cash: live.cash, gapCash: gap ? gap.cash : null, low: s.n6 < 3 });
      });
    });
    var mine = requiredCash(policy, target.sgg, target.price, target.area, { mode: "live", moving: u.moving, income: u.income, otherDebtPay: u.otherDebtPay, rate: u.rate });
    var byTotal = null, byCash = null;
    cands.forEach(function (x) {
      if (!byTotal || x.price < byTotal.price) byTotal = x;
      if (!byCash || x.cash < byCash.cash) byCash = x;
    });
    cands.sort(function (a, b) { return a.cash - b.cash; });
    return { target: target, mine: mine, byTotal: byTotal, byCash: byCash, list: cands,
      totalSignal: byTotal ? target.price >= byTotal.price : null,
      cashSignal: byCash ? mine.cash >= byCash.cash : null };
  }

  var API = { loanLimit: loanLimit, acqTax: acqTax, brokerFee: brokerFee, requiredCash: requiredCash, effectivePolicy: effectivePolicy,
    gapAllowed: gapAllowed, myFunds: myFunds, scenario: scenario, gradeOf: gradeOf, candidateOk: candidateOk, estimateDongGrades: estimateDongGrades, limitPrice: limitPrice, addMonths: addMonths, wonText: wonText,
    annuityFactor: annuityFactor };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else root.AptCalc = API;
})(this);

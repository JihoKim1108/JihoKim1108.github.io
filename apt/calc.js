/* 급지 비교 계산. 금액 단위는 모두 만원. 화면(app.js)과 테스트(node)가 함께 쓴다.
   추정치다: 세금·수수료는 상한·일반 규칙만 반영하고, 개인 사정(감면, 다른 부채 구조)은 넣지 않는다. */
(function (root) {
  "use strict";

  /* 대출 규칙: policy.loan.regulated / capital_area */
  /* 정책 표에 없는 지역을 비규제로 계산하면 대출이 부풀려지므로 오류를 낸다(config.regions와 policy.regions는 같아야 한다). */
  function hasPolicy(policy, sgg) { return !!(policy.regions || {})[sgg]; }
  function regionPolicy(policy, sgg) {
    if (!hasPolicy(policy, sgg)) throw new Error("정책 정보가 없는 지역: " + sgg);
    return policy.regions[sgg];
  }
  function loanRule(policy, sgg) {
    var r = regionPolicy(policy, sgg);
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
    return !regionPolicy(policy, sgg).toheo;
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

  /* 일시적 2주택 처분 기한. 양도세(소득세법 시행령 제155조)와 취득세(지방세법 시행령 제28조의5)를 따로 낸다.
     q: {homeSgg, newSgg, contract, acquired, sold} — contract는 계약하고 계약금까지 낸 날. 모르면 비운다.
     두 집이 모두 조정대상지역이고 적용 시작일 뒤면 2년, 아니면 3년. 시작일·경과규정은 policy.rules.temp_two_home에 있다.
     지역을 모르거나 정책 표에 없으면 known=false로 두고 두 경우를 cases에 모두 담는다. */
  function adjustedOf(policy, sgg) {
    var r = sgg ? (policy.regions || {})[sgg] : null;
    return r ? !!r.adjusted : null;
  }
  function deadlineFor(policy, kind, bothAdjusted, q) {
    var R = policy.rules.temp_two_home, rule = R[kind], short = bothAdjusted;
    if (short && q.acquired && q.acquired < rule.acquired_from) short = false;
    if (short && q.contract && q.contract <= rule.contract_by) short = false;
    if (short && rule.sold_from && q.sold && q.sold < rule.sold_from) short = false;
    var years = short ? R.short_years : R.years;
    return { years: years, date: q.acquired ? addMonths(q.acquired, years * 12) : null, contractBy: rule.contract_by };
  }
  function disposalDeadline(policy, q) {
    q = q || {};
    var home = adjustedOf(policy, q.homeSgg), next = adjustedOf(policy, q.newSgg);
    var one = function (both, label) {
      return { label: label, both: both, gains: deadlineFor(policy, "gains_tax", both, q), acq: deadlineFor(policy, "acquisition_tax", both, q) };
    };
    if (home === false || next === false) return { known: true, cases: [one(false, "")] };
    if (home === true && next === true) return { known: true, cases: [one(true, "")] };
    var who = home === null && next === null ? "두 집이 모두" : home === null ? "지금 집이" : "새 집이";
    return { known: false, cases: [one(true, who + " 조정대상지역이면"), one(false, who + " 조정대상지역이 아니면")] };
  }
  /* 한 경우의 기한을 한 줄로: "양도세·취득세 2년" 또는 "양도세 2년, 취득세 3년" */
  function deadlineText(c) {
    return c.gains.years === c.acq.years ? "양도세·취득세 모두 " + c.gains.years + "년" : "양도세 " + c.gains.years + "년, 취득세 " + c.acq.years + "년";
  }
  function deadlineTimeline(d) {
    var out = [];
    d.cases.forEach(function (c) {
      var pre = c.label ? c.label + " " : "";
      if (!c.gains.date) return;
      if (c.gains.date === c.acq.date) out.push([c.gains.date, pre + "일시적 2주택 처분 기한(양도세·취득세 " + c.gains.years + "년)"]);
      else {
        out.push([c.gains.date, pre + "일시적 2주택 처분 기한(양도세 " + c.gains.years + "년)"]);
        out.push([c.acq.date, pre + "일시적 2주택 처분 기한(취득세 " + c.acq.years + "년)"]);
      }
    });
    return out;
  }
  function deadlineRisk(d, hasContract) {
    var s = "새 집을 산 날부터 지금 집을 팔아야 하는 기한: " + d.cases.map(function (c) { return (c.label ? c.label + " " : "") + deadlineText(c); }).join(" / ") + ".";
    var short = d.cases.some(function (c) { return c.both && (c.gains.years === 2 || c.acq.years === 2); });
    if (short && !hasContract) {
      var c0 = d.cases[0];
      s += " 계약금을 " + c0.gains.contractBy + "까지 냈으면 양도세, " + c0.acq.contractBy + "까지 냈으면 취득세 기한이 3년이다.";
    }
    return s + " 넘기면 양도세 비과세를 못 받고 취득세가 중과될 수 있다.";
  }

  /* 정책 만료 점검: 토허 만료일이 warn_days 안이면 "soon", 지났으면 "expired" */
  function policyStatus(policy, today) {
    var warn = (policy.rules && policy.rules.expiry_warn_days) || 30, until = null;
    Object.keys(policy.regions || {}).forEach(function (k) {
      var r = policy.regions[k];
      if (r.toheo && r.toheo_until && (!until || r.toheo_until < until)) until = r.toheo_until;
    });
    if (!until) return { state: "ok", until: null, days: null };
    var days = Math.round((Date.parse(until + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
    return { state: days < 0 ? "expired" : days <= warn ? "soon" : "ok", until: until, days: days };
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
    // 먼저 팔고 사면 두 집을 함께 갖는 기간이 없다. 매수 잔금이 매도 잔금보다 빠르면 그때는 일시적 2주택이 된다.
    var deadline = disposalDeadline(policy, { homeSgg: u.homeSgg, newSgg: target.sgg, contract: u.buyContract, acquired: buyClose, sold: sellClose });
    var overlap = order !== "sell_first" || !!(buyClose && sellClose && buyClose < sellClose);
    if (overlap) timeline = timeline.concat(deadlineTimeline(deadline));

    if (order === "sell_first") {
      if (sellClose) timeline.push([sellClose, "지금 집 잔금(매도 완료)"]);
      if (buyClose) timeline.push([buyClose, "새 집 잔금·전입"]);
      if (sellClose && buyClose && buyClose > sellClose) risks.push("매도 잔금과 매수 잔금 사이에 머물 곳이 필요하다.");
      risks.push("팔고 나서 살 집을 구하는 동안 상급지 시세가 오를 수 있다.");
      if (overlap) risks.push("매수 잔금이 매도 잔금보다 빨라 그 사이 2주택이 된다. " + deadlineRisk(deadline, u.buyContract));
      else risks.push("매도 잔금이 늦어져 새 집 잔금보다 뒤로 밀리면 일시적 2주택이 된다. " + deadlineRisk(deadline, u.buyContract));
    } else if (order === "buy_first") {
      if (buyClose) {
        timeline.push([buyClose, "새 집 잔금·주담대 실행·전입"]);
        timeline.push([addMonths(buyClose, rules.dispose_months), "지금 집 처분(명의 이전) 기한 · 주담대 조건"]);
      }
      risks.push("주담대 실행일부터 " + rules.dispose_months + "개월 안에 지금 집을 팔고 명의 이전까지 끝내야 한다. 못 하면 대출을 회수당하고 3년간 주택 관련 대출이 막힌다.");
      risks.push("세금 기한은 따로 있다. " + deadlineRisk(deadline, u.buyContract));
      var bridge = Math.max(0, need.cash - (u.cash || 0));
      if (bridge > 0) risks.push("새 집 잔금 때 지금 집 매도대금이 아직 없으면 보유 현금 외에 " + wonText(bridge) + "원이 먼저 필요하다. 계약금·중도금·잔금 일정을 맞춰야 한다.");
      if (u.myHasTenant) risks.push("지금 집에 세입자가 있으면 실거주할 매수자를 찾기 어려워 처분 기한이 빠듯할 수 있다.");
    } else {
      if (buyClose) {
        timeline.push([buyClose, "새 집 잔금·전입"]);
      }
      risks.push("수도권에서 1주택자가 지금 집을 처분하지 않고 집을 더 사면 주담대를 받을 수 없다고 보고 대출 없이 계산했다.");
      risks.push(deadlineRisk(deadline, u.buyContract));
    }
    if (toheo && buyClose) timeline.push([addMonths(buyClose, rules.residence_years * 12), rules.residence_years + "년 실거주 의무 끝(이후 매도·임대 가능)"]);
    if (toheo) risks.push("토지거래허가구역이라 허가 뒤 " + rules.residence_years + "년 동안 직접 살아야 하고, 그동안 팔거나 세를 줄 수 없다. " + (rules.toheo_move_in_note || ""));
    if (loanAllowed && need.loan > 0) risks.push("주담대를 받으면 실행일부터 " + rules.mortgage_move_in_months + "개월 안에 전입해야 한다. 토지거래허가의 취득·입주 기한과는 다른 의무다.");
    timeline = timeline.filter(function (t) { return t[0]; }).sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    return { order: order, funds: funds, need: need, gap: gap, shortfall: need.cash - funds.total, toheo: toheo, deadline: deadline, overlap: overlap, risks: risks, timeline: timeline };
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

  /* 급지 = 84㎡로 환산한 실거래 중위가(p84, 만원)로 정한다. 누구나 같은 데이터로 다시 계산할 수 있게 식을 고정한다.
     기준점: 60억 → 1.0, 30억 → 2.0, 20억 → 3.0, 10억 → 4.0, 5억 → 5.0. 사이는 가격의 로그로 선형 보간하고
     1.0~5.0 밖은 끝값으로 자른 뒤 0.1 단위로 반올림한다.
     30억·20억·10억 경계는 블라인드 급지표(지역 평균 실거래가 30억 이상 1급지, 20~30억 2급지, 10~20억 3급지)와 같고,
     10억은 한국부동산원 2026년 5월 서울 평균 주택 매매가격(10억101만원)과 거의 같다. */
  var GRADE_POINTS = [[600000, 1], [300000, 2], [200000, 3], [100000, 4], [50000, 5]];
  function priceGrade(p84) {
    if (!(p84 > 0)) return null;
    var P = GRADE_POINTS;
    if (p84 >= P[0][0]) return 1;
    if (p84 <= P[P.length - 1][0]) return 5;
    for (var i = 0; i < P.length - 1; i++) {
      var hi = P[i], lo = P[i + 1];
      if (p84 <= hi[0] && p84 >= lo[0]) {
        var g = hi[1] + (lo[1] - hi[1]) * Math.log(hi[0] / p84) / Math.log(hi[0] / lo[0]);
        return Math.round(g * 10) / 10;
      }
    }
    return null;
  }
  function wMedian(pts) {
    var n = 0;
    pts.forEach(function (x) { n += x[1]; });
    if (!n) return null;
    pts.sort(function (a, b) { return a[0] - b[0]; });
    var acc = 0;
    for (var i = 0; i < pts.length; i++) { acc += pts[i][1]; if (acc >= n / 2) return { p: pts[i][0], n: n }; }
    return { p: pts[pts.length - 1][0], n: n };
  }
  /* 동·구 급지를 실거래로 계산한다. 반환은 gradeOf가 읽는 [{sgg, umd, grade, p84, n, win, src}] 꼴.
     동: market.dongs(수집기가 거래 하나하나로 낸 84㎡ 환산 중위가)가 있으면 그것을 쓴다. 없으면 단지 평형별
       중위가를 84㎡로 환산해 거래 건수로 가중한 중앙값을 쓴다. 표본은 40~135㎡, 해제·직거래 제외,
       최근 6개월 거래가 minN건(기본 5) 이상이면 6개월, 모자라면 12개월, 그래도 모자라면 미정.
     구: 지역 6개월 중위 평당가 × 84/3.3058. */
  function computeGrades(market, opts) {
    opts = opts || {};
    var minN = opts.minN === undefined ? 5 : opts.minN, out = [];
    (market.regions || []).forEach(function (r) {
      if (!r.ppp6) return;
      var p = Math.round(r.ppp6 * 84 / 3.3058);
      out.push({ sgg: r.code, umd: "*", grade: priceGrade(p), p84: p, n: null, win: 6, src: "region" });
    });
    if (market.dongs && market.dongs.length) {
      market.dongs.forEach(function (d) {
        if (!d.p84 || d.n < minN) return;
        out.push({ sgg: d.sgg, umd: d.umd, grade: priceGrade(d.p84), p84: d.p84, n: d.n, win: d.win, src: "trades" });
      });
      return out;
    }
    var groups = {};
    (market.complexes || []).forEach(function (c) {
      var k = c.sgg + "|" + c.umd, g = groups[k] = groups[k] || { sgg: c.sgg, umd: c.umd, p6: [], p12: [] };
      c.sizes.forEach(function (s) {
        if (!s.area || s.area < 40 || s.area > 135) return;
        if (s.med && s.n6) g.p6.push([s.med / s.area * 84, s.n6]);
        var m = s.m || [], t = s.t || [];
        for (var i = Math.max(0, m.length - 12); i < m.length; i++) if (m[i] && t[i]) g.p12.push([m[i] / s.area * 84, t[i]]);
      });
    });
    Object.keys(groups).sort().forEach(function (k) {
      var g = groups[k], r = wMedian(g.p6), win = 6;
      if (!r || r.n < minN) { r = wMedian(g.p12); win = 12; }
      if (!r || r.n < minN) return;
      var p = Math.round(r.p);
      out.push({ sgg: g.sgg, umd: g.umd, grade: priceGrade(p), p84: p, n: r.n, win: win, src: "complexes" });
    });
    return out;
  }

  /* 한계 시세 규칙의 상수. 화면 설명(src/apt.template.html)과 README도 이 값을 따른다. */
  var LIMIT = {
    gradeGap: 0.2,     // 후보의 단지 급지가 이만큼 이상 높아야(숫자가 작아야) 상급지다
    nearGap: 0.5,      // 한계 시세는 급지 차이가 여기까지인 가까운 상급지 가격만으로 낸다. 먼 상급지를 섞으면 분석 지역을 넓힐 때마다 값이 오른다
    minCxTrades: 3,    // 단지 급지를 내는 데 필요한 6개월 거래 수. 모자라면 동 급지를 쓴다
    percentile: 0.25,  // 한계 시세 = 가까운 상급지 가격의 하위 25%
    minCandidates: 8,  // 가까운 상급지가 이보다 적으면 한계 시세를 내지 않고 목록만 보여준다
    areaFrom: 40, areaTo: 135
  };

  /* 단지 급지: 40~135㎡ 평형별 6개월 중위가를 84㎡로 환산하고 거래 수로 가중한 중앙값을 priceGrade에 넣는다.
     가격으로 정한 값이라 입지 점수가 아니다. 작은 평형은 ㎡당 가격이 높아 급지가 좋게 나올 수 있다. */
  function complexGrade(c) {
    var r = wMedian((c.sizes || []).filter(function (s) { return s.area >= LIMIT.areaFrom && s.area <= LIMIT.areaTo && s.med && s.n6; })
      .map(function (s) { return [s.med / s.area * 84, s.n6]; }));
    if (!r || r.n < LIMIT.minCxTrades) return { grade: null, p84: null, n: r ? r.n : 0 };
    return { grade: priceGrade(r.p), p84: Math.round(r.p), n: r.n };
  }
  /* 단지에 붙이는 급지 한 벌: grade(비교에 쓰는 값), dong(동 급지), own(단지 거래로 낸 값인가), n(단지 6개월 거래 수) */
  function gradesFor(grades, c) {
    var own = complexGrade(c), dong = gradeOf(grades, c);
    return { grade: own.grade !== null ? own.grade : dong, dong: dong, own: own.grade !== null, n: own.n };
  }

  /* 한계 시세: "평수를 줄여서라도 상급지로 갈 수 있는 금액".
     target {sgg, area, price, grade(단지 급지), dong(동 급지)}. 상급지 후보는 두 조건을 모두 만족해야 한다.
       1) 단지 급지가 LIMIT.gradeGap 이상 높다  2) 동 급지도 비교할 집의 동보다 높다
     그 위에 최소 평형(u.minArea)과 candidateOk(거래 수·평당가)를 적용한다.
     한계 시세(limit·lowest·few·signal)는 이 가운데 급지 차이가 LIMIT.nearGap 이하인 near만으로 낸다.
     갈 수 있는 곳(list·reach·best)은 더 먼 상급지도 그대로 담는다.
     반환: list(필요 현금 순), near(가격 순), reach(이 집 현금 안에서 살 수 있는 후보, 급지 높은 순), best, limit(하위 25%), lowest, few, signal.
     정책이 없는 지역은 계산하지 않고 noPolicy에 담는다. */
  function limitPrice(policy, complexes, grades, target, u) {
    var o = { mode: "live", moving: u.moving, income: u.income, otherDebtPay: u.otherDebtPay, rate: u.rate };
    var mine = requiredCash(policy, target.sgg, target.price, target.area, o), cands = [], missing = {};
    complexes.forEach(function (c) {
      var g = u.gradesFor ? u.gradesFor(c) : gradesFor(grades, c);
      if (g.grade === null || g.dong === null || g.grade === undefined || g.dong === undefined) return;
      if (Math.round((target.grade - g.grade) * 10) < Math.round(LIMIT.gradeGap * 10) || g.dong >= target.dong) return;
      if (!hasPolicy(policy, c.sgg)) { missing[c.sgg] = 1; return; }
      c.sizes.forEach(function (s) {
        if (!s.med || s.area < (u.minArea || 0) || !candidateOk(c, s, u)) return;
        var live = requiredCash(policy, c.sgg, s.med, s.area, o);
        var gap = gapAllowed(policy, c.sgg) && s.jeonse ? requiredCash(policy, c.sgg, s.med, s.area, { mode: "gap", jeonse: s.jeonse }) : null;
        cands.push({ c: c, s: s, grade: g.grade, dong: g.dong, own: g.own, price: s.med, cash: live.cash, loan: live.loan, gapCash: gap ? gap.cash : null });
      });
    });
    cands.sort(function (a, b) { return a.cash - b.cash || a.grade - b.grade; });
    var reach = cands.filter(function (x) { return x.cash <= mine.cash; }).sort(function (a, b) { return a.grade - b.grade || b.cash - a.cash; });
    var near = cands.filter(function (x) { return Math.round((target.grade - x.grade) * 10) <= Math.round(LIMIT.nearGap * 10); })
      .sort(function (a, b) { return a.price - b.price; });
    var few = near.length < LIMIT.minCandidates;
    var limit = few ? null : near[Math.floor(near.length * LIMIT.percentile)].price;
    return { target: target, mine: mine, list: cands, near: near, reach: reach, best: reach[0] || null, lowest: near[0] || null,
      few: few, limit: limit, signal: limit !== null && target.price >= limit, noPolicy: Object.keys(missing) };
  }

  /* 월 상환액(원리금 균등, 만원) */
  function monthlyPay(loan, pct, years) { return loan > 0 ? Math.round(loan / annuityFactor(pct, years) / 12) : 0; }

  /* 세 가지 순서를 같은 조건으로 나란히 계산한다. least는 부족액이 가장 작은 순서(같으면 여럿). */
  var ORDERS = [["sell_first", "먼저 팔고 사기"], ["buy_first", "먼저 사고 팔기"], ["rent_out", "지금 집은 세 주고 이사"]];
  function topRisk(policy, u, r) {
    var m = policy.rules.dispose_months;
    if (r.order === "sell_first") return r.overlap ? "매수 잔금이 매도 잔금보다 빨라 그 사이 2주택이 된다" : "판 뒤 살 집을 찾는 동안 상급지 시세가 오를 수 있다";
    if (r.order === "rent_out") return "주담대 없이 사야 하고, 처분 기한을 넘기면 양도세 비과세를 못 받는다";
    var bridge = Math.max(0, r.need.cash - (u.cash || 0));
    return m + "개월 안에 지금 집을 못 팔면 대출이 회수된다" + (bridge > 0 ? ". 팔기 전 잔금에 " + wonText(bridge) + "원이 먼저 필요하다" : "");
  }
  function compareOrders(policy, u, target) {
    var rows = ORDERS.map(function (o) {
      var r = scenario(policy, u, target, o[0]);
      return { order: o[0], label: o[1], need: r.need.cash, shortfall: r.shortfall, loan: r.need.loan,
        monthly: monthlyPay(r.need.loan, u.rate || 4, policy.loan.term_years),
        deadline: r.overlap ? r.deadline.cases.map(function (c) { return (c.label ? c.label + " " : "") + deadlineText(c); }).join(" / ") : "해당 없음(두 집을 함께 갖지 않음)",
        risk: topRisk(policy, u, r), result: r };
    });
    var min = Math.min.apply(null, rows.map(function (r) { return r.shortfall; }));
    rows.forEach(function (r) { r.least = r.shortfall === min; });
    return rows;
  }
  /* 금리 ±1%p, 매도가 ±10%일 때의 부족액과 월 상환액 */
  function sensitivity(policy, u, target, order) {
    var rate = u.rate || 4;
    return [["지금 조건", {}], ["금리 +1%p", { rate: rate + 1 }], ["금리 −1%p", { rate: Math.max(0, rate - 1) }],
      ["매도가 +10%", { sellPrice: Math.round((u.sellPrice || 0) * 1.1) }], ["매도가 −10%", { sellPrice: Math.round((u.sellPrice || 0) * 0.9) }]].map(function (x) {
      var v = Object.assign({}, u, { rate: rate }, x[1]), r = scenario(policy, v, target, order);
      return { label: x[0], shortfall: r.shortfall, loan: r.need.loan, monthly: monthlyPay(r.need.loan, v.rate, policy.loan.term_years) };
    });
  }

  var API = { loanLimit: loanLimit, acqTax: acqTax, brokerFee: brokerFee, requiredCash: requiredCash, effectivePolicy: effectivePolicy,
    gapAllowed: gapAllowed, myFunds: myFunds, scenario: scenario, gradeOf: gradeOf, candidateOk: candidateOk, priceGrade: priceGrade, computeGrades: computeGrades, limitPrice: limitPrice, LIMIT: LIMIT, complexGrade: complexGrade, gradesFor: gradesFor, hasPolicy: hasPolicy,
    monthlyPay: monthlyPay, compareOrders: compareOrders, sensitivity: sensitivity, addMonths: addMonths, wonText: wonText,
    annuityFactor: annuityFactor,
    disposalDeadline: disposalDeadline, deadlineText: deadlineText, policyStatus: policyStatus };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else root.AptCalc = API;
})(this);

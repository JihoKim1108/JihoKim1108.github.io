// node --test tests/apt_calc.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const C = require("../apt/calc.js");
const policy = JSON.parse(readFileSync(new URL("../apt/data/policy.json", import.meta.url)));

test("대출 한도: 규제지역 LTV 40%와 금액 상한 중 낮은 쪽", () => {
  assert.equal(C.loanLimit(policy, "11440", 100000).limit, 40000);       // 10억 → LTV 4억 < 상한 6억
  assert.equal(C.loanLimit(policy, "11440", 200000).limit, 40000);       // 20억 → LTV 8억, 상한 4억
  assert.equal(C.loanLimit(policy, "11440", 300000).limit, 20000);       // 30억 → 상한 2억
  assert.equal(C.loanLimit(policy, "11440", 150000).cap, 60000);         // 15억 이하 구간
  assert.equal(C.loanLimit(policy, "99999", 100000).limit, 60000);       // 비규제 수도권: LTV 7억, 상한 6억
});

test("DSR이 더 낮으면 DSR이 한도", () => {
  const r = C.loanLimit(policy, "11440", 100000, { income: 5000, rate: 4 });
  assert.equal(r.by, "dsr");
  assert.ok(r.dsr > 20000 && r.dsr < 30000, String(r.dsr));
});

test("취득세 구간", () => {
  assert.equal(C.acqTax(50000, 84), 550);      // 1.1%
  assert.equal(C.acqTax(75000, 84), 1650);     // 2% + 0.2%
  assert.equal(C.acqTax(200000, 84), 6600);    // 3.3%
  assert.equal(C.acqTax(200000, 114), 7000);   // 3.5%
});

test("중개보수 상한(부가세 포함)", () => {
  assert.equal(C.brokerFee(200000), Math.round(200000 * 0.007 * 1.1));
  assert.equal(C.brokerFee(10000), 55);     // 1억 × 0.5% = 50만원, 상한 80만원 안
});

test("갭 모드는 토허구역에서 막힌다", () => {
  assert.equal(C.gapAllowed(policy, "11440"), false);
  assert.equal(C.gapAllowed(C.effectivePolicy(policy, true), "11440"), true);
  assert.equal(policy.regions["11440"].toheo, true, "원본은 그대로");
});

test("필요 현금 = 매수가 + 세금·비용 - 대출", () => {
  const r = C.requiredCash(policy, "11440", 200000, 84, { moving: 300 });
  assert.equal(r.cash, 200000 + 6600 + C.brokerFee(200000) + 300 - 40000);
  const g = C.requiredCash(policy, "11440", 200000, 84, { mode: "gap", jeonse: 100000 });
  assert.equal(g.cash, 200000 + 6600 + C.brokerFee(200000) - 100000);
});

test("세 주고 이사는 대출 없이, 먼저 사기는 6개월 처분 기한", () => {
  const u = { cash: 30000, sellPrice: 100000, existingLoan: 20000, myJeonse: 50000, buyClose: "2027-03-31", moving: 300 };
  const t = { sgg: "11590", area: 84, price: 200000 };
  const r = C.scenario(policy, u, t, "rent_out");
  assert.equal(r.need.loan, 0);
  assert.equal(r.funds.total, 30000 + 50000 - 20000);
  const b = C.scenario(policy, u, t, "buy_first");
  assert.ok(b.timeline.some(([d, l]) => d === "2027-09-30" && l.includes("처분")));
  assert.ok(b.timeline.some(([d, l]) => d === "2029-03-31" && l.includes("실거주")));
});

test("급지 찾기: 단지 > 동 > 구", () => {
  const g = [{ sgg: "1", umd: "", name: "", grade: 4 }, { sgg: "1", umd: "a", name: "", grade: 2 }, { sgg: "1", umd: "a", name: "X아파트", grade: 1 }];
  assert.equal(C.gradeOf(g, { sgg: "1", umd: "b", name: "Y" }), 4);
  assert.equal(C.gradeOf(g, { sgg: "1", umd: "a", name: "Y" }), 2);
  assert.equal(C.gradeOf(g, { sgg: "1", umd: "a", name: "X 아파트" }), 1);
  // umd "*"(지도용 구 대표값)는 단지 급지로 쓰지 않는다.
  const g2 = [{ sgg: "2", umd: "*", name: "", grade: 1.5 }, { sgg: "2", umd: "반포동", name: "", grade: 1.1 }];
  assert.equal(C.gradeOf(g2, { sgg: "2", umd: "반포동", name: "A" }), 1.1);
  assert.equal(C.gradeOf(g2, { sgg: "2", umd: "효창동", name: "B" }), null);
});

test("한계 시세: 상급지 중 최소 평형 이상에서 가장 싼 곳", () => {
  const grades = [{ sgg: "11440", umd: "", name: "", grade: 3 }, { sgg: "11440", umd: "아현동", name: "", grade: 2 }];
  const cx = [
    { sgg: "11440", umd: "아현동", name: "A", sizes: [{ area: 59, med: 170000, n6: 5, n24: 15 }, { area: 84, med: 210000, n6: 5, n24: 15 }] },
    { sgg: "11440", umd: "성산동", name: "B", sizes: [{ area: 84, med: 120000, n6: 5, n24: 30 }] },
  ];
  const t = { sgg: "11440", umd: "성산동", name: "B", area: 84, price: 175000, grade: 3 };
  const r = C.limitPrice(policy, cx, grades, t, { minArea: 59 });
  assert.equal(r.byTotal.price, 170000);
  assert.equal(r.totalSignal, true);
  assert.equal(C.limitPrice(policy, cx, grades, t, { minArea: 84 }).byTotal.price, 210000);
});

test("한계 시세 후보 거르기: 표본·단지 규모·지역 시세", () => {
  const c = (n6, n24, med) => ({ sgg: "11590", sizes: [{ area: 84, med, n6, n24 }] });
  const u = { regionPpp: { "11590": 6000 } };
  assert.equal(C.candidateOk(c(5, 30, 170000), c(5, 30, 170000).sizes[0], u), true);
  assert.equal(C.candidateOk(c(1, 30, 170000), c(1, 30, 170000).sizes[0], u), false); // 6개월 1건
  assert.equal(C.candidateOk(c(5, 5, 170000), c(5, 5, 170000).sizes[0], u), false); // 작은 단지
  const cheap = c(5, 30, 60000); // 평당 약 2,360만 < 6,000만의 60%
  assert.equal(C.candidateOk(cheap, cheap.sizes[0], u), false);
  assert.equal(C.candidateOk(cheap, cheap.sizes[0], { filter: false }), true);
});

test("급지 식: 84㎡ 환산가 기준점과 보간", () => {
  assert.equal(C.priceGrade(600000), 1);
  assert.equal(C.priceGrade(900000), 1);      // 1.0 위는 자른다
  assert.equal(C.priceGrade(300000), 2);
  assert.equal(C.priceGrade(200000), 3);
  assert.equal(C.priceGrade(100000), 4);
  assert.equal(C.priceGrade(50000), 5);
  assert.equal(C.priceGrade(30000), 5);       // 5.0 아래는 자른다
  assert.equal(C.priceGrade(250000), 2.4);    // 25억
  assert.equal(C.priceGrade(150000), 3.4);    // 15억
  assert.equal(C.priceGrade(0), null);
});

test("동·구 급지 계산: 6개월 → 12개월 → 미정", () => {
  const z = (med, n6, m, t) => ({ area: 84, med, n6, n24: 30, m, t });
  const pad = (a) => Array(24 - a.length).fill(null).concat(a);
  const market = {
    regions: [{ code: "11111", ppp6: 10000 }],
    complexes: [
      { id: "a", sgg: "11111", umd: "가동", name: "A", sizes: [z(250000, 6, pad([250000]), pad([6])), { area: 30, med: 99999, n6: 9 }] },
      { id: "b", sgg: "11111", umd: "나동", name: "B", sizes: [z(null, 0, pad([150000, null, 150000]), pad([3, 0, 3]))] },
      { id: "c", sgg: "11111", umd: "다동", name: "C", sizes: [z(120000, 2, pad([120000]), pad([2]))] },
    ],
  };
  const g = C.computeGrades(market);
  const by = (u) => g.find((x) => x.umd === u);
  assert.equal(by("가동").grade, 2.4); assert.equal(by("가동").win, 6); assert.equal(by("가동").n, 6);
  assert.equal(by("나동").grade, 3.4); assert.equal(by("나동").win, 12);
  assert.equal(by("다동"), undefined);
  assert.equal(by("*").p84, Math.round(10000 * 84 / 3.3058));
  // 수집기가 낸 동 집계가 있으면 그것을 쓴다
  const g2 = C.computeGrades(Object.assign({}, market, { dongs: [{ sgg: "11111", umd: "라동", p84: 200000, n: 7, win: 6 }] }));
  assert.equal(g2.find((x) => x.umd === "라동").grade, 3);
  assert.equal(g2.find((x) => x.umd === "가동"), undefined);
  assert.equal(C.gradeOf(g, { sgg: "11111", umd: "가동", name: "A" }), 2.4);
  assert.equal(C.gradeOf(g, { sgg: "11111", umd: "다동", name: "C" }), null); // 거래 적은 동은 구 급지로 메우지 않는다
});

const NONREG = JSON.parse(JSON.stringify(policy));
NONREG.regions["90001"] = { name: "비규제", toheo: false, adjusted: false, speculative: false };
const years = (q, p = NONREG) => { const c = C.disposalDeadline(p, q).cases[0]; return [c.gains.years, c.acq.years]; };
const both = { homeSgg: "41465", newSgg: "11440" };

test("일시적 2주택: 두 집이 모두 조정대상지역일 때만 2년", () => {
  assert.deepEqual(years({ ...both, acquired: "2027-03-31" }), [2, 2]);
  assert.deepEqual(years({ homeSgg: "90001", newSgg: "11440", acquired: "2027-03-31" }), [3, 3]);
  assert.deepEqual(years({ homeSgg: "41465", newSgg: "90001", acquired: "2027-03-31" }), [3, 3]);
  assert.deepEqual(years({ homeSgg: "90001", newSgg: "90001", acquired: "2027-03-31" }), [3, 3]);
});

test("일시적 2주택: 양도세 경계일 (취득 8/3·8/4, 계약 8/3·8/4, 양도 9/30·10/1)", () => {
  assert.equal(years({ ...both, acquired: "2026-08-03" })[0], 3);
  assert.equal(years({ ...both, acquired: "2026-08-04" })[0], 2);
  assert.equal(years({ ...both, acquired: "2026-12-01", contract: "2026-08-03" })[0], 3);
  assert.equal(years({ ...both, acquired: "2026-12-01", contract: "2026-08-04" })[0], 2);
  assert.equal(years({ ...both, acquired: "2026-08-10", sold: "2026-09-30" })[0], 3);
  assert.equal(years({ ...both, acquired: "2026-08-10", sold: "2026-10-01" })[0], 2);
});

test("일시적 2주택: 취득세 경계일 (취득 9/30·10/1, 계약 8/26·8/27)", () => {
  assert.equal(years({ ...both, acquired: "2026-09-30" })[1], 3);
  assert.equal(years({ ...both, acquired: "2026-10-01" })[1], 2);
  assert.equal(years({ ...both, acquired: "2026-12-01", contract: "2026-08-26" })[1], 3);
  assert.equal(years({ ...both, acquired: "2026-12-01", contract: "2026-08-27" })[1], 2);
  const d = C.disposalDeadline(policy, { ...both, acquired: "2026-12-01", contract: "2026-08-20" }).cases[0];
  assert.deepEqual([d.gains.date, d.acq.date], ["2028-12-01", "2029-12-01"]);
  assert.equal(C.deadlineText(d), "양도세 2년, 취득세 3년");
});

test("지금 집 지역을 모르면 두 경우를 모두 보여준다", () => {
  const d = C.disposalDeadline(policy, { homeSgg: null, newSgg: "11440", acquired: "2027-03-31" });
  assert.equal(d.known, false);
  assert.deepEqual(d.cases.map((c) => c.gains.date), ["2029-03-31", "2030-03-31"]);
  assert.match(d.cases[0].label, /지금 집이 조정대상지역이면/);
  // 새 집이 조정대상지역이 아니면 지금 집 지역과 상관없이 3년이다
  assert.equal(C.disposalDeadline(NONREG, { homeSgg: null, newSgg: "90001" }).known, true);
});

test("세 가지 순서가 같은 기한 함수를 쓰고 개편안 문구가 없다", () => {
  const u = { cash: 30000, sellPrice: 100000, myJeonse: 50000, buyClose: "2027-03-31", sellClose: "2027-06-30", homeSgg: "41465" };
  const t = { sgg: "11590", area: 84, price: 200000 };
  for (const o of ["sell_first", "buy_first", "rent_out"]) {
    const r = C.scenario(policy, u, t, o);
    assert.ok(r.timeline.some(([d, l]) => d === "2029-03-31" && l.includes("일시적 2주택")), o);
    assert.ok(r.risks.some((x) => x.includes("양도세·취득세 모두 2년")), o);
    assert.doesNotMatch(JSON.stringify(r), /개편안|국회/);
  }
  const s = C.scenario(policy, { ...u, sellClose: "2027-02-28" }, t, "sell_first");
  assert.equal(s.overlap, false);
  assert.ok(!s.timeline.some(([, l]) => l.includes("일시적 2주택")));
});

test("정책 만료: 30일 전부터 곧 만료, 지나면 오래됨", () => {
  const st = (d) => C.policyStatus(policy, d).state;
  assert.equal(st("2027-05-30"), "ok");
  assert.equal(st("2027-05-31"), "soon");
  assert.equal(st("2027-06-30"), "soon");
  assert.equal(st("2027-07-01"), "expired");
});

test("정책 데이터: 출처와 확인일이 있고 옛 문구가 없다", () => {
  assert.ok(policy.sources.filter((s) => s.url && s.checked).length >= 4);
  assert.ok(policy.sources.every((s) => !s.url || (/^https:/.test(s.url) && s.checked)));
  assert.doesNotMatch(JSON.stringify(policy), /발표할 예정|미확인|12월 말/);
  assert.equal(policy.rules.toheo_acquire_months, 4);
  assert.equal(policy.rules.mortgage_move_in_months, 6);
});

test("홈 카드: 예정일보다 2일 넘게 늦으면 갱신 지연", () => {
  const H = require("../assets/hub.js");
  assert.equal(H.lastDue("weekly", "2026-12-24"), "2026-12-19");
  assert.equal(H.lastDue("weekly", "2026-12-26"), "2026-12-26");
  assert.equal(H.overdue("weekly", "2026-12-12", "2026-12-21"), false);  // 이틀까지는 기다린다
  assert.equal(H.overdue("weekly", "2026-12-12", "2026-12-22"), true);
  assert.equal(H.overdue("weekly", "2026-12-18", "2026-12-24"), false);  // 데이터 기준일(금)
  assert.equal(H.overdue("daily", "2026-12-22T10:30+09:00", "2026-12-24"), false);
  assert.equal(H.overdue("daily", "2026-12-21T10:30+09:00", "2026-12-24"), true);
});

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

test("실거래로 급지 추정: 급지 동의 평당가 관계에 맞춘다", () => {
  const mk = (umd, ppp, i) => ({ id: "11111|" + umd + "|" + i, sgg: "11111", umd, name: umd + i,
    sizes: [{ area: 84, med: Math.round(ppp * 84 / 3.3058), n6: 6, n24: 30, t: Array(24).fill(1) }] });
  const grades = [
    { sgg: "11111", umd: "가동", name: "", grade: 1.5 },
    { sgg: "11111", umd: "나동", name: "", grade: 2.0 },
    { sgg: "11111", umd: "다동", name: "", grade: 2.5 },
    { sgg: "11111", umd: "라동", name: "", grade: 3.0 },
    { sgg: "11111", umd: "마동", name: "", grade: 3.5 },
  ];
  const cx = [mk("가동", 12000, 1), mk("나동", 9000, 1), mk("다동", 7000, 1), mk("라동", 5500, 1), mk("마동", 4300, 1),
    mk("새동", 8000, 1), mk("적은동", 8000, 1)];
  cx[6].sizes[0].n6 = 2;
  const e = C.estimateDongGrades(grades, cx, { minTrades24: 20 });
  assert.ok(e["11111|새동"], "새동 추정");
  assert.ok(e["11111|새동"].grade > 2.0 && e["11111|새동"].grade < 2.5, String(e["11111|새동"].grade));
  assert.equal(e["11111|적은동"], undefined);      // 거래 5건 미만은 추정 안 함
  assert.equal(e["11111|가동"], undefined);        // 급지표에 있는 동은 그대로
  assert.equal(e["11111|새동"].near.length, 3);
});

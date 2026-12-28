import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const P = createRequire(import.meta.url)("../assets/portfolio.js");
const T = { kr: 12, us: 36, bond: 25, gold: 7.5, cash: 19.5 };
const row = (kind, amount, name = "") => ({ kind, amount, name });

test("코스피 ETF 안의 반도체와 달러 자산을 함께 센다", () => {
  const s = P.summarize([row("kr_etf", 1000), row("kr_chip", 500, "SK하이닉스"), row("us_etf", 1000), row("cash_usd", 500)], 47);
  assert.equal(s.total, 3000); assert.equal(s.chip, 970); assert.equal(s.usd, 1500);
  assert.deepEqual(s.top, { name: "SK하이닉스", amount: 500 });
});
test("차이의 합은 0이고 5%p 안쪽이면 옮기지 않는다", () => {
  const g = P.gaps(P.summarize([row("kr_etf", 1000)], 47), T);
  assert.ok(g.far); assert.ok(Math.abs(g.list.reduce((a, x) => a + x.diff, 0)) < 1e-9);
  const near = [row("kr_etf", 140), row("us_etf", 340), row("bond_kr", 250), row("gold", 75), row("cash", 195)];
  assert.equal(P.gaps(P.summarize(near, 47), T).far, false);
});
test("새로 넣을 돈은 모두 나누고, 넘친 자산에는 넣지 않는다", () => {
  const out = P.spread(P.summarize([row("kr_etf", 1000)], 47), T, 300);
  assert.ok(Math.abs(out.reduce((a, x) => a + x.amount, 0) - 300) < 1e-9);
  assert.ok(!out.some((x) => x.id === "kr"));
});
test("위기 계산: 원화 현금은 그대로, 달러 현금은 환율만큼 변한다", () => {
  const ep = { kr: -40, us: -15, bond: 10, gold: 90, usd: 50 };
  assert.equal(P.stress([row("cash", 100)], ep).pct, 0);
  assert.equal(P.stress([row("cash_usd", 100)], ep).pct, 50);
  assert.equal(P.stress([row("kr_chip", 100), row("bond_kr", 100)], ep).pct, -15);
});
test("빈 입력과 모르는 종류는 무시한다", () => {
  assert.equal(P.summarize([row("zzz", 100), row("cash", 0)], 47).total, 0);
  assert.equal(P.stress([], { usd: 1 }).pct, 0);
});

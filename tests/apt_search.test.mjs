// node --test tests/*.test.mjs — 단지 검색과 미입력·0원 구분
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const Q = require("../apt/search.js");
const cfg = JSON.parse(readFileSync(new URL("../apt/data/config.json", import.meta.url)));
const market = JSON.parse(readFileSync(new URL("./fixtures/market-2026-12-23.json", import.meta.url)));
const list = market.complexes.map((c) => ({ name: c[2], place: "구 " + c[1], n: 1 }));

test("단지명 일부와 띄어쓰기가 달라도 찾는다", () => {
  for (const q of ["성복역롯데캐슬골드타운", "골드타운", "성복역 롯데캐슬 골드타운", "롯데캐슬골드"]) {
    assert.ok(Q.search(list, q).some((c) => c.name.replace(/\s/g, "") === "성복역롯데캐슬골드타운"), q);
  }
});
test("한 곳만 맞으면 바로 고르고, 여러 곳이면 고르지 않는다", () => {
  assert.equal(Q.only(list, "골드타운").name.replace(/\s/g, ""), "성복역롯데캐슬골드타운");
  assert.ok(Q.search(list, "래미안").length > 1);
  assert.equal(Q.only(list, "래미안"), null);
  assert.equal(Q.only(list, "가"), null);
});
test("이름이 같은 단지가 여러 곳이면 동까지 넣어야 고른다", () => {
  const two = [{ name: "현대", place: "마포구 공덕동" }, { name: "현대", place: "성동구 금호동" }];
  assert.equal(Q.only(two, "현대"), null);
  assert.equal(Q.only(two, "현대 · 성동구 금호동").place, "성동구 금호동");
});
test("못 찾으면 분석 지역 밖인지 알려준다", () => {
  const names = cfg.regions.map((r) => r.name);
  assert.match(Q.why("동탄역시범", names, ["화성시", "동탄"]), /^동탄은 분석 지역 밖/);
  assert.match(Q.why("없는단지이름", names, ["화성시"]), /찾지 못했다.*마포구/);
});
test("금액을 읽기 쉽게", () => {
  assert.equal(Q.moneyText(184000), "18억 4,000만원");
  assert.equal(Q.moneyText(20000), "2억원");
  assert.equal(Q.moneyText(500), "500만원");
  assert.equal(Q.moneyText("0"), "0원");
  assert.equal(Q.moneyText(""), "");
});
test("자금 미입력과 0원은 다르다", () => {
  assert.equal(Q.fundsReady({ cash: null }, null).ok, false);
  assert.equal(Q.fundsReady({ cash: null }, null).why, "내 조건 입력 후 계산");
  assert.equal(Q.fundsReady({ cash: 0 }, null).ok, true);
});
test("지금 집에 최근 거래가 없으면 0원으로 보지 않고 매도 예상가를 묻는다", () => {
  const r = Q.fundsReady({ cash: 10000 }, { name: "예시 84㎡", price: null });
  assert.equal(r.ok, false);
  assert.equal(r.need, "sellPrice");
});

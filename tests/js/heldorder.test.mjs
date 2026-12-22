import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../src/momo_scan/web/static/js/heldorder.js", import.meta.url), "utf8");
const { HeldOrder } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

const setup = () => {
  const prices = { A: 1, B: 2, C: 3 };
  const held = new HeldOrder();
  const by = (key = "chg", dir = "desc") => ({ key: `${key}|${dir}`, dir, value: (symbol) => prices[symbol] });
  return { prices, held, by };
};

test("rows stay put while prices move, and a new sort uses the prices now", () => {
  const { prices, held, by } = setup();
  assert.deepEqual(held.arrange(["A", "B", "C"], by()), ["C", "B", "A"]);
  prices.A = 9;
  assert.deepEqual(held.arrange(["A", "B", "C"], by()), ["C", "B", "A"]);
  assert.deepEqual(held.arrange(["A", "C"], by()), ["C", "A"]); // one removed: the rest stay
  held.release();
  assert.deepEqual(held.arrange(["A", "B", "C"], by()), ["A", "C", "B"]);
  prices.B = 20;
  assert.deepEqual(held.arrange(["A", "B", "C"], by("chg", "asc")), ["C", "A", "B"]);
});

test("a new symbol, or a blank that got its value, is sorted in; blanks come last", () => {
  const { prices, held, by } = setup();
  assert.deepEqual(held.arrange(["D", "A", "B"], by()), ["B", "A", "D"]);
  assert.deepEqual(held.arrange(["D", "A", "B"], by()), ["B", "A", "D"]);
  prices.D = 5;
  assert.deepEqual(held.arrange(["D", "A", "B"], by()), ["D", "B", "A"]);
  assert.deepEqual(held.arrange(["D", "A", "B", "C"], by()), ["D", "C", "B", "A"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { fitGates, gateConfidence, shouldAbstain } from "./gate.mjs";

const row = (method, answerable, confidence, rest = {}) => ({
  method,
  answerable,
  confidence,
  budget: 512,
  split: "dev",
  ...rest,
});

test("gate uses single-item coverage of distinct content terms and handles empty results", () => {
  const packed = { items: [{ text: "The colour is blue" }, { text: "Release date is Tuesday" }] };
  assert.equal(gateConfidence("What is the colour and release date? Date?", packed), 2 / 3);
  assert.equal(gateConfidence("北京 gate", { items: [{ text: "北京" }] }), 0.5);
  assert.equal(gateConfidence("what is the", packed), 0);
  assert.equal(gateConfidence("what", { items: [] }), -1);
  assert.equal(shouldAbstain(-1, 0), true);
  assert.equal(shouldAbstain(0.5, 0.5), false);
});

test("fit uses only explicitly labeled development rows for the method and primary budget", () => {
  const rows = [
    row("x", true, 0.6),
    row("x", false, 0.4),
    row("x", true, 0.7),
    row("x", false, -1),
    row("y", true, 0.8),
    row("y", false, 0.1),
    row("x", false, 0.95, { split: "test" }),
    row("x", true, 0, { budget: 256 }),
    row("x", false, 0.99, { corpus: "handoffs" }),
    row("z", false, 1, { split: "test" }),
  ];
  assert.deepEqual(fitGates(rows), { x: 0.6, y: 0.8 });
  assert.deepEqual(fitGates(rows.reverse()), { y: 0.8, x: 0.6 });
  assert.throws(() => fitGates([row("z", null, 0.9)]), /explicit boolean/);
  assert.throws(() => fitGates([row("z", true, 0.9)]), /both development classes/);
});

test("balanced accuracy weights both classes equally and a tie picks the highest threshold", () => {
  const uninformative = [...Array(5)].map(() => row("x", true, 0.5)).concat(row("x", false, 0.5));
  assert.deepEqual(fitGates(uninformative), { x: 2 });
  assert.deepEqual(fitGates([row("x", true, 0), row("x", false, -1)]), { x: 0 });
  assert.equal(shouldAbstain(1, 2), true);
  assert.throws(() => shouldAbstain(NaN, 0), /Confidence/);
});

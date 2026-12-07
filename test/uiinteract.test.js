// The interaction checks without a browser: the check ids, the verdict, and the two ways a run
// stops before any browser starts. Recording a verdict in the project ledger (verdictOutcome,
// recordInteraction) is in test/ui_ledger.test.js.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERACTION_CHECK_IDS, runInteractions, summarizeVerdict } from "../src/uiinteract.js";

test("INTERACTION_CHECK_IDS names the four interaction checks", () => {
  assert.deepEqual(INTERACTION_CHECK_IDS, [
    "console-clean",
    "keyboard-reachable",
    "focus-visible",
    "reduced-motion",
  ]);
});

test("summarizeVerdict: all ok → pass; any fail → fail; empty → fail", () => {
  assert.equal(summarizeVerdict([{ ok: true }, { ok: true }]).pass, true);
  assert.equal(summarizeVerdict([{ ok: true }, { ok: false }]).pass, false);
  assert.equal(summarizeVerdict([]).pass, false);
  assert.equal(summarizeVerdict(undefined).pass, false);
});

test("runInteractions: no browser runtime → graceful skip (available:false)", async () => {
  const r = await runInteractions("http://localhost:3000/", { resolve: async () => null });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
  assert.equal(r.available, false);
  assert.match(r.reason, /no browser runtime/);
});

test("runInteractions: refused target (remote host, no --remote) → refusal before any browser", async () => {
  let resolverCalled = false;
  const r = await runInteractions("http://example.com/x", {
    resolve: async () => {
      resolverCalled = true;
      return null;
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, false);
  assert.equal(resolverCalled, false, "target guard must run before the browser resolver");
});

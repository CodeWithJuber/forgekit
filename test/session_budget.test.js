// Session budget warnings: FORGE_SESSION_MINUTES (wall clock from session start) and
// FORGE_SESSION_TURNS (tool calls), each nudged once at 50%, 75% and 90%.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { budgetCrossings, sessionBudget, startClock } from "../src/session_budget.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const feed = (mode, payload, env = {}) =>
  spawnSync("node", [ENTRY, mode], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, FORGE_EDIT_DIAGNOSTICS: "0", ...env },
  });
const context = (r) =>
  r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";

test("budgetCrossings: the highest threshold crossed per budget, with what is left", () => {
  assert.deepEqual(budgetCrossings({ calls: 10, turns: 40 }), []);
  assert.deepEqual(budgetCrossings({ calls: 20, turns: 40 }), [
    { kind: "turns", pct: 50, left: "20 tool calls" },
  ]);
  assert.deepEqual(budgetCrossings({ calls: 37, turns: 40 }), [
    { kind: "turns", pct: 90, left: "3 tool calls" },
  ]);
  assert.deepEqual(budgetCrossings({ elapsedMs: 46 * 60000, minutes: 60 }), [
    { kind: "minutes", pct: 75, left: "14 min" },
  ]);
  assert.deepEqual(budgetCrossings({ calls: 99, elapsedMs: 99 * 60000 }), [], "off when unset");
});

test("sessionBudget: each threshold once, in order, then silent", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-budget-"));
  const env = { FORGE_SESSION_TURNS: "10" };
  const said = [];
  for (let i = 1; i <= 12; i += 1) {
    const text = sessionBudget(root, "b1", { env });
    if (text) said.push([i, text]);
  }
  assert.deepEqual(
    said.map(([i]) => i),
    [5, 8, 9],
    "50% at call 5, 75% at call 8 (7.5 rounds up), 90% at call 9",
  );
  assert.match(
    said[0][1],
    /50% of this session's budget used \(5 tool calls left\): finish the required work and head for verification\./,
  );
  assert.match(said[2][1], /90% of this session's budget used \(1 tool calls? left\)/);
});

test("sessionBudget: a jump past two thresholds says only the higher one, and never the lower later", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-budget-"));
  const t0 = Date.parse("2026-11-29T10:00:00Z");
  startClock(root, "b2", t0);
  const env = { FORGE_SESSION_MINUTES: "20" };
  assert.equal(sessionBudget(root, "b2", { env, now: t0 + 60000 }), "");
  const jump = sessionBudget(root, "b2", { env, now: t0 + 16 * 60000 });
  assert.match(jump, /75% of this session's budget used \(4 min left\)/);
  assert.equal(sessionBudget(root, "b2", { env, now: t0 + 16.5 * 60000 }), "");
  assert.match(sessionBudget(root, "b2", { env, now: t0 + 18 * 60000 }), /90%/);
});

test("sessionBudget: off when unset or not a positive number; a held nudge waits for a host that can show it", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-budget-"));
  for (const v of [undefined, "", "0", "-5", "soon"])
    for (let i = 0; i < 6; i += 1)
      assert.equal(sessionBudget(root, `off-${v}`, { env: { FORGE_SESSION_TURNS: v } }), "");
  const env = { FORGE_SESSION_TURNS: "4" };
  sessionBudget(root, "hold", { env });
  assert.equal(sessionBudget(root, "hold", { env, deliver: false }), "", "counted, not said");
  assert.match(
    sessionBudget(root, "hold", { env }),
    /75% of this session's budget used/,
    "said at the next event that can show it (by then at 75%, the higher one)",
  );
});

test("capture: the turn budget reaches the model as PostToolUse context", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-budget-"));
  const env = { FORGE_SESSION_TURNS: "4" };
  const call = {
    session_id: "b3",
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "ls" },
  };
  assert.equal(context(feed("capture", call, env)), "");
  assert.match(context(feed("capture", call, env)), /% of this session's budget used/);
});

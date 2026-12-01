// FR-001: the driver table holds exactly its valid rows, and a row missing any required field
// fails validation. The workspace (FR-005) adds `claude-code-stream`, a row whose prompt goes on
// stdin.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DRIVERS, driver, REQUIRED_FIELDS, validateRow } from "../src/drivers/table.js";

test("the table holds exactly claude-code, codex, gemini, kimi and claude-code-stream", () => {
  assert.deepEqual(
    DRIVERS.map((r) => r.id),
    ["claude-code", "codex", "gemini", "kimi", "claude-code-stream"],
  );
});

test("every row validates", () => {
  for (const row of DRIVERS) assert.deepEqual(validateRow(row), [], row.id);
});

test("deleting any required field fails validation", () => {
  assert.equal(REQUIRED_FIELDS.length, 11);
  for (const row of DRIVERS)
    for (const field of REQUIRED_FIELDS) {
      const copy = { ...row };
      delete copy[field];
      const problems = validateRow(copy);
      assert.ok(
        problems.some((p) => p.includes(field)),
        `${row.id} without ${field}: ${problems.join("; ")}`,
      );
    }
});

test("wrong field types and an unknown auth mode fail validation", () => {
  const base = driver("claude-code");
  assert.notDeepEqual(validateRow({ ...base, bin: "/usr/bin/claude" }), []);
  assert.notDeepEqual(validateRow({ ...base, auth: ["oauth-proxy"] }), []);
  assert.notDeepEqual(validateRow({ ...base, scrub: [] }), [], "subscription row with no scrub");
  assert.notDeepEqual(validateRow({ ...base, parser: "nope" }), []);
  assert.notDeepEqual(validateRow({ ...base, argv: ["-p"] }), []);
  assert.notDeepEqual(validateRow({ ...base, docs: { url: "http://x", read: "today" } }), []);
  assert.notDeepEqual(validateRow({ ...base, extraFlags: { "--model": "yes" } }), []);
  assert.notDeepEqual(validateRow({ ...base, extraFlags: { "--sandbox": [] } }), []);
  assert.notDeepEqual(validateRow({ ...base, refuse: "" }), []);
  assert.notDeepEqual(validateRow({ ...base, promptVia: "pipe" }), []);
  assert.notDeepEqual(validateRow({ ...base, ciRefusesSubscription: "yes" }), []);
  assert.notDeepEqual(validateRow({ ...base, extraFlags: { "--settings": "file" } }), []);
  assert.deepEqual(validateRow({ ...base, extraFlags: { "--settings": "path" } }), []);
  assert.deepEqual(validateRow(null), ["row is not an object"]);
});

test("rows carry the agreed launch shapes and scrub lists", () => {
  assert.deepEqual(driver("claude-code").argv("hi"), [
    "-p",
    "hi",
    "--output-format",
    "stream-json",
    "--verbose",
  ]);
  assert.deepEqual(driver("codex").argv("hi"), ["exec", "--json", "hi"]);
  assert.deepEqual(driver("gemini").argv("hi"), ["-p", "hi", "--output-format", "stream-json"]);
  assert.deepEqual(driver("gemini").auth, ["api-key"]);
  assert.deepEqual(driver("gemini").scrub, []);
  const key = (...parts) => parts.join("_");
  assert.deepEqual(driver("claude-code").scrub, [
    key("ANTHROPIC", "API", "KEY"),
    key("ANTHROPIC", "AUTH", "TOKEN"),
  ]);
  assert.deepEqual(driver("codex").scrub, [
    key("CODEX", "API", "KEY"),
    key("OPENAI", "API", "KEY"),
  ]);
  for (const f of ["--bare", "--dangerously-skip-permissions"])
    assert.ok(driver("claude-code").forbiddenFlags.includes(f));
  assert.ok(driver("codex").forbiddenFlags.includes("danger-full-access"));
  for (const f of ["--yolo", "--approval-mode=yolo"])
    assert.ok(driver("gemini").forbiddenFlags.includes(f));
  assert.equal(driver("kimi").docs.unverified, true);
  assert.throws(() => driver("nope"), /Unknown driver/);
});

test("the stream row: prompt on stdin, claude-code's forbidden flags, mapped extras", () => {
  const stream = driver("claude-code-stream");
  const claude = driver("claude-code");
  assert.equal(stream.bin, "claude");
  assert.equal(stream.promptVia, "stdin");
  assert.equal(stream.ciRefusesSubscription, true);
  assert.equal(claude.promptVia, undefined, "the existing row still places its prompt in argv");
  assert.deepEqual(stream.argv("hi"), [
    "-p",
    "--output-format",
    "stream-json",
    "--input-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompts",
    "none",
  ]);
  assert.ok(!stream.argv("hi").includes("hi"), "a stdin row places no prompt");
  // The variables that route Claude Code to a custom endpoint or a cloud provider come first
  // (code.claude.com/docs/en/env-vars, read 2026-11-30), then claude-code's key variables: in
  // subscription mode none of them reaches the child.
  assert.deepEqual(stream.scrub, [
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_MANTLE",
    ...claude.scrub,
  ]);
  assert.deepEqual(stream.forbiddenFlags, claude.forbiddenFlags);
  assert.deepEqual(stream.auth, ["subscription-cli", "api-key"]);
  assert.deepEqual(stream.extraFlags, {
    "--model": true,
    "--resume": true,
    "--settings": "path",
    "--permission-mode": ["default", "acceptEdits", "plan"],
  });
});

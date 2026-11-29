// FR-002: every fixture line maps to the shared event shape; anything unknown becomes `raw`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EVENT_KINDS, PARSERS, SUMMARY_MAX } from "../src/drivers/parsers.js";

const KEYS = ["at", "driver", "kind", "phase", "run", "seq", "summary", "tool", "usage", "v"];
const FIXTURES = {
  "claude-code": "claude-code.jsonl",
  codex: "codex.jsonl",
  gemini: "gemini.jsonl",
  kimi: "kimi.txt",
};
const lines = (name) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/drivers/${name}`, import.meta.url)), "utf8")
    .replace(/\n$/, "")
    .split("\n");

function assertShape(e, driver, seq) {
  assert.deepEqual(Object.keys(e).sort(), KEYS);
  assert.equal(e.v, 1);
  assert.equal(e.run, "run-1");
  assert.equal(e.seq, seq);
  assert.equal(e.driver, driver);
  assert.ok(!Number.isNaN(Date.parse(e.at)));
  assert.ok(EVENT_KINDS.includes(e.kind), e.kind);
  assert.ok([null, "start", "end"].includes(e.phase));
  assert.ok(e.tool === null || typeof e.tool === "string");
  assert.equal(typeof e.summary, "string");
  assert.ok(e.summary.length <= SUMMARY_MAX);
  assert.ok(e.usage === null || typeof e.usage === "object");
}

for (const [driver, file] of Object.entries(FIXTURES))
  test(`${driver}: every fixture line parses to the shared shape`, () => {
    const parse = PARSERS[driver];
    const events = lines(file).map((line, seq) => parse(line, { run: "run-1", seq, driver }));
    events.forEach((e, seq) => {
      assertShape(e, driver, seq);
    });
    if (driver !== "kimi")
      assert.ok(
        events.some((e) => e.kind !== "raw"),
        "a documented line was recognised",
      );
  });

test("non-JSON lines, unknown objects and junk become raw and never throw", () => {
  const junk = [
    "not json {",
    '{"type":"something.new"}',
    "{}",
    "[]",
    "42",
    "null",
    "",
    null,
    undefined,
    7,
    {},
  ];
  for (const [driver, parse] of Object.entries(PARSERS))
    for (const input of junk) {
      const e = parse(/** @type {any} */ (input), /** @type {any} */ (null));
      assert.deepEqual(Object.keys(e).sort(), KEYS);
      // Kimi's text mode has no JSON, so only a non-string or blank line is raw there.
      const raw = driver !== "kimi" || typeof input !== "string" || !input.trim();
      if (raw) assert.equal(e.kind, "raw", `${driver} ${String(input)}`);
    }
  assert.equal(PARSERS.codex("not json {", { driver: "codex" }).kind, "raw");
  assert.equal(PARSERS["claude-code"]('{"type":"unknown_thing"}', {}).kind, "raw");
  assert.equal(PARSERS.kimi("", {}).kind, "raw");
  assert.equal(PARSERS.kimi(null, {}).kind, "raw");
});

test("documented lines map to the expected kinds and usage", () => {
  const codex = lines("codex.jsonl").map((l) => PARSERS.codex(l, {}));
  assert.deepEqual(
    codex.map((e) => e.kind),
    ["init", "raw", "tool", "text", "usage", "error", "error"],
  );
  assert.equal(codex[2].tool, "command_execution");
  assert.equal(codex[2].phase, "start");
  assert.equal(codex[4].usage.inputTokens, 24763);
  assert.equal(codex[4].usage.cachedTokens, 24448);

  const gemini = lines("gemini.jsonl").map((l) => PARSERS.gemini(l, {}));
  assert.deepEqual(
    gemini.map((e) => e.kind),
    ["init", "text", "tool", "tool", "text", "result", "error"],
  );
  assert.equal(gemini[2].tool, "Bash");
  assert.equal(gemini[5].usage.outputTokens, 200);

  const claude = lines("claude-code.jsonl").map((l) => PARSERS["claude-code"](l, {}));
  assert.deepEqual(
    claude.map((e) => e.kind),
    ["init", "error", "text", "tool", "tool", "text", "result", "error"],
  );
  assert.equal(claude[3].tool, "Bash");
  assert.equal(claude[6].usage.costUsd, 0.0123);
  assert.equal(claude[6].usage.turns, 2);
});

test("a long line is capped in the summary", () => {
  const e = PARSERS.kimi("x".repeat(5000), {});
  assert.equal(e.summary.length, SUMMARY_MAX);
});

test("a context whose fields throw still yields a raw event, never an exception", () => {
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error("boom");
      },
    },
  );
  for (const parse of Object.values(PARSERS)) {
    const e = parse('{"type":"result"}', /** @type {any} */ (hostile));
    assert.deepEqual(Object.keys(e).sort(), KEYS);
    assert.equal(e.kind, "raw");
  }
});

test("an assistant message with text and a tool call keeps both", () => {
  const line = JSON.stringify({
    type: "assistant",
    message: {
      content: [
        { type: "text", text: "Listing the files first." },
        { type: "tool_use", id: "toolu_09", name: "Bash", input: { command: "ls" } },
      ],
    },
  });
  const e = PARSERS["claude-code"](line, {});
  assert.equal(e.kind, "tool");
  assert.equal(e.tool, "Bash");
  assert.equal(e.summary, "Listing the files first.");
});

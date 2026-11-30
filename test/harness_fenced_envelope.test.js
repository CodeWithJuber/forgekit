import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHarnessModel } from "../src/harness_router.js";

const captured = readFileSync(
  new URL("./fixtures/harness/fenced-envelope-reply.txt", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

const call = {
  messages: [{ role: "user", content: "Find the line." }],
  tools: [],
  maxTokens: 5000,
  maxCostUsd: 0.02,
  step: "code",
};
const respond = (content) => async () =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 27, completion_tokens: 9 },
    }),
    { headers: { "content-type": "application/json" } },
  );
const run = (content, step = "code") =>
  createHarnessModel(undefined, { fetchImpl: respond(content) })({ ...call, step });

const envelope = {
  answer: "Done.",
  memoryProposals: [{ text: "A fact", level: "L2", layer: "semantic" }],
};
const body = JSON.stringify(envelope, null, 2);

test("FR-001 FR-006 the captured Claude reply (whole reply in a json fence) yields its proposal and its answer", async () => {
  const out = await run(captured);
  assert.equal(out.proposals.length, 1);
  assert.equal(out.proposals[0].level, "L2");
  assert.equal(out.proposals[0].layer, "semantic");
  const inner = JSON.parse(
    captured
      .trim()
      .replace(/^```json\n/, "")
      .replace(/\n```$/, ""),
  );
  assert.equal(out.finalText, inner.answer);
  assert.ok(!out.finalText.includes("memoryProposals"));
});

test("FR-001 fence variants: language tag in any case, no tag, CRLF, surrounding whitespace", async () => {
  for (const text of [
    `\`\`\`JSON\n${body}\n\`\`\``,
    `\`\`\`Json\n${body}\n\`\`\``,
    `\`\`\`\n${body}\n\`\`\``,
    `\`\`\`json\r\n${body.replace(/\n/g, "\r\n")}\r\n\`\`\``,
    `  \n\`\`\`json\n${body}\n\`\`\`\n\n`,
  ]) {
    const out = await run(text);
    assert.equal(out.finalText, "Done.");
    assert.equal(out.proposals.length, 1);
  }
});

test("FR-002 admission checks still apply to a fenced envelope", async () => {
  const bad = { answer: "ok", memoryProposals: Array(13).fill(envelope.memoryProposals[0]) };
  await assert.rejects(run(`\`\`\`json\n${JSON.stringify(bad)}\n\`\`\``), {
    code: "invalid_memory_proposals",
  });
});

test("FR-003 everything else stays raw text", async () => {
  const fence = (s) => `\`\`\`json\n${s}\n\`\`\``;
  const cases = {
    "text before the fence": `Here you go:\n${fence(body)}`,
    "text after the fence": `${fence(body)}\nHope that helps.`,
    "two fences": `${fence(body)}\n\n${fence(body)}`,
    "fence around an array": fence(JSON.stringify([envelope])),
    "fence around a string": fence('"hello"'),
    "unterminated fence": `\`\`\`json\n${body}`,
    "other language tag": `\`\`\`js\n${body}\n\`\`\``,
    "fence around invalid JSON": fence("{ not json"),
    "object without proposals": fence(JSON.stringify({ answer: "x" })),
  };
  for (const [name, text] of Object.entries(cases)) {
    const out = await run(text);
    assert.equal(out.finalText, text, name);
    assert.equal(out.proposals, undefined, name);
  }
});

test("FR-004 a fenced reply is only unwrapped at the code step", async () => {
  const out = await run(captured, "checkpoint");
  assert.equal(out.finalText, captured);
  assert.equal(out.proposals, undefined);
});

test("FR-005 hostile multi-megabyte replies stay linear", async () => {
  const size = 900 * 1024; // the router refuses replies over 2 MiB (MAX_REPLY_BYTES)
  for (const text of [
    `\`\`\`json\n${"{".repeat(size)}\n\`\`\``,
    `\`\`\`json\n${"`".repeat(size)}`,
    `\`\`\`${" ".repeat(size)}\n{}\n\`\`\``,
    `\`\`\`json\n{"answer":"${"a".repeat(size)}`,
  ]) {
    const start = performance.now();
    const out = await run(text);
    assert.equal(out.finalText, text);
    assert.ok(performance.now() - start < 3000, "under 3 s");
  }
});

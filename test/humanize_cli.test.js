// The humanize command's handler in-process, with the two dependencies the program running it
// supplies: an embedding backend and a loader of the model client. Without them every subcommand
// but rewrite and --llm still works. No network and no model: the runner is a stub.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { commandLine } from "../src/brand.js";
import { handleHumanize } from "../src/cli/humanize.js";

const dir = mkdtempSync(join(tmpdir(), "humanize-handler-"));
const home = process.cwd();
process.chdir(dir);
after(() => {
  process.chdir(home);
  rmSync(dir, { recursive: true, force: true });
});
writeFileSync(
  join(dir, "draft.md"),
  "The tool is fast. Booking a room takes two clicks. The team likes the tool.",
);
writeFileSync(join(dir, "facts.md"), "Booking a room takes two clicks.\n");

/** Run the handler; returns what it printed on each stream and the exit status. */
async function run(args, deps) {
  const out = [];
  const err = [];
  const { log, error } = console;
  const before = process.exitCode;
  process.exitCode = 0;
  console.log = (...a) => out.push(stripVTControlCharacters(a.join(" ")));
  console.error = (...a) => err.push(stripVTControlCharacters(a.join(" ")));
  try {
    await handleHumanize(["humanize", ...args], deps);
    return { out: out.join("\n"), err: err.join("\n"), status: process.exitCode };
  } finally {
    console.log = log;
    console.error = error;
    process.exitCode = before;
  }
}

test("without a model client, score works and rewrite and --llm say why they cannot", async () => {
  const s = await run(["score", "draft.md"]);
  assert.equal(s.status, 0, s.err);
  assert.match(s.out, new RegExp(`${commandLine("humanize")} score — draft\\.md`));
  assert.match(s.out, /load by term-frequency cosine/);
  for (const args of [
    ["rewrite", "draft.md", "--facts", "facts.md"],
    ["audit", "draft.md", "--facts", "facts.md", "--llm"],
  ]) {
    const r = await run(args);
    assert.equal(r.status, 1);
    assert.match(r.err, /needs a language model, and this command line has no model client/);
  }
});

test("a model client without a provider names the keys it looks for", async () => {
  const llm = async () => ({
    resolveHttpProvider: () => null,
    buildHttpRunner: () => assert.fail("no runner without a provider"),
  });
  const r = await run(["rewrite", "draft.md", "--facts", "facts.md"], { llm });
  assert.equal(r.status, 1);
  assert.match(r.err, /rewrite needs a language model: set ANTHROPIC_API_KEY/);
});

test("rewrite runs through the loaded client's runner", async () => {
  const made = [];
  const prompts = [];
  const llm = async () => ({
    resolveHttpProvider: () => ({ name: "stub" }),
    buildHttpRunner: (opts) => {
      made.push(opts);
      return (prompt) => {
        prompts.push(prompt);
        return "[]";
      };
    },
  });
  const r = await run(["rewrite", "draft.md", "--facts", "facts.md", "--json"], { llm });
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(made, [{ timeoutMs: 60000 }]);
  assert.ok(prompts.length >= 1);
  assert.equal(JSON.parse(r.out).accepted.length, 0);
});

test("an embedder from the caller measures load", async () => {
  const embedder = {
    name: "stub-vectors",
    ready: () => true,
    embed: (texts) => texts.map((t, i) => [t.length + 1, i + 1]),
    cosine: (a, b) =>
      (a[0] * b[0] + a[1] * b[1]) / Math.sqrt((a[0] ** 2 + a[1] ** 2) * (b[0] ** 2 + b[1] ** 2)),
  };
  const r = await run(["score", "draft.md"], { embedder });
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /load by embedding \(stub-vectors\)/);
});

// The `memory` command's handler (src/cli/jev_memory.js) and the dry-run entry point it reads
// (src/jev_memory_tools.js), as a standalone memory package runs them: no options from the full
// command line, so no working-layer assembler, no learned skills, and no command that saves the
// decisions preference. In-process and offline: Jev is off or answered by a fake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { commandLine } from "../src/brand.js";
import { handleMemory } from "../src/cli/jev_memory.js";
import { JEV_ENABLE_HINT } from "../src/jev_memory.js";
import { JEV_MEMORY_TOOLS, jevMemoryTool, memoryDryRun } from "../src/jev_memory_tools.js";
import { fixture } from "./_jev_fakes.js";

/** Run the handler in `root` with `options`; returns its printed lines and exit status. */
async function run(root, args, options) {
  const lines = [];
  const errors = [];
  const { log, error } = console;
  const cwd = process.cwd();
  const before = process.exitCode;
  process.exitCode = 0;
  console.log = (...a) => lines.push(stripVTControlCharacters(a.join(" ")));
  console.error = (...a) => errors.push(stripVTControlCharacters(a.join(" ")));
  process.chdir(root);
  try {
    await handleMemory(["memory", ...args], options);
    return { out: lines.join("\n"), err: errors.join("\n"), status: process.exitCode };
  } finally {
    process.chdir(cwd);
    console.log = log;
    console.error = error;
    process.exitCode = before;
  }
}

/** Run `fn` with the Jev key set (a placeholder: no request is made). */
async function withKey(fn) {
  const before = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = "placeholder-key-for-tests";
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = before;
  }
}

test("status without options: every layer's row, no learned-skills line, the library's opt-in hint", async () => {
  const root = fixture();
  const r = await run(root, ["status"]);
  assert.equal(r.status, 0);
  for (const layer of ["working", "episodic", "semantic", "procedural", "forgetting"])
    assert.match(r.out, new RegExp(`^ {2}${layer} +off`, "m"));
  assert.doesNotMatch(r.out, /learned skills/);
  const keyed = await withKey(() => run(root, ["status", "--json"]));
  const st = JSON.parse(keyed.out);
  assert.equal(st.reason, `decisions are off — turn them on with ${JEV_ENABLE_HINT}`);
  assert.equal("learned" in st, false);
});

test("the full command line's options add the learned-skills line and its own opt-in hint", async () => {
  const root = fixture();
  const opts = { skills: true, enableHint: "`tool prefs --on`" };
  const r = await withKey(() => run(root, ["status"], opts));
  assert.match(r.out, /learned skills: none/);
  assert.match(r.out, /turn them on with `tool prefs --on`/);
  const json = JSON.parse((await run(root, ["status", "--json"], opts)).out);
  assert.deepEqual(json.learned, []);
});

test("verify, replay and forget run as dry runs with Jev off; a missing text is a usage error", async () => {
  const root = fixture();
  const v = await run(root, ["verify", "we deploy on Tuesdays"]);
  assert.equal(v.status, 0);
  assert.match(v.out, /verdict: write \(rubric\)/);
  const rep = await run(root, ["replay", "fix the flaky login test"]);
  assert.match(rep.out, /no prior sessions, lessons or diagnoses to replay/);
  const f = await run(root, ["forget"]);
  assert.match(f.out, /nothing to archive/);
  assert.ok(f.out.includes(`dry run — \`${commandLine("memory")} forget --apply\` archives these`));
  const missing = await run(root, ["verify"]);
  assert.equal(missing.status, 1);
  assert.equal(missing.err, `usage: ${commandLine("memory")} verify "<fact>"`);
});

test("memoryDryRun: the working layer needs an assembler; given one, it gets the run's inputs", async () => {
  const root = fixture();
  const none = await memoryDryRun(root, "working", { task: "fix the login test" });
  assert.match(String(none.error), /context assembler/);
  /** @type {any[]} */
  const seen = [];
  const assembleWorking = async (r, task, opts) => {
    seen.push({ r, task, opts });
    return {
      memory: { fullTokens: 10, admittedTokens: 4 },
      tokens: 4,
      budget: opts.budget,
      tokenEstimate: "an estimate",
      selection: [{ id: "x" }],
      extra: "not reported",
    };
  };
  const r = await memoryDryRun(
    root,
    "working",
    { task: "fix the login test", llm: true, budget: 900 },
    { assembleWorking },
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].r, root);
  assert.equal(seen[0].task, "fix the login test");
  assert.equal(seen[0].opts.llm, true);
  assert.equal(seen[0].opts.budget, 900);
  assert.ok(Number.isInteger(seen[0].opts.nowDay));
  assert.deepEqual(r, {
    layer: "working",
    memory: { fullTokens: 10, admittedTokens: 4 },
    tokens: 4,
    budget: 900,
    tokenEstimate: "an estimate",
    selection: [{ id: "x" }],
  });
});

test("memoryDryRun: the other layers need nothing from the caller", async () => {
  const root = fixture();
  const sem = await memoryDryRun(root, "semantic", { fact: "tests run with node --test" });
  assert.equal(sem.verdict, "write");
  const epi = await memoryDryRun(root, "episodic", { task: "fix the login test" });
  assert.deepEqual([epi.hits, epi.rubric.index], [[], -1]);
  const forget = await memoryDryRun(root, "forgetting");
  assert.deepEqual(forget.archive, []);
  const unknown = await memoryDryRun(root, "bogus");
  assert.match(String(unknown.error), /unknown layer/);
});

test("the MCP tool passes the caller's assembler through to the working layer", async () => {
  const root = fixture();
  const [tool] = JEV_MEMORY_TOOLS;
  assert.equal(await jevMemoryTool(root, "another_tool", {}), null);
  const without = JSON.parse(
    String(await jevMemoryTool(root, tool.name, { layer: "working", task: "x" })),
  );
  assert.match(without.error, /context assembler/);
  const withIt = JSON.parse(
    String(
      await jevMemoryTool(
        root,
        tool.name,
        { layer: "working", task: "x" },
        { assembleWorking: () => ({ memory: { jev: null }, tokens: 0, selection: [] }) },
      ),
    ),
  );
  assert.deepEqual(withIt.memory, { jev: null });
});

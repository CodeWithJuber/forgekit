// The harness core command line (src/cli/harness_core.js) on its own: the subcommands it serves
// without forge's host wiring, jobs, council, extensions, skills or controls, and messages that
// name the command with commandLine(). What it may not load: test/harness_seams.test.js.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commandLine } from "../src/brand.js";
import { handleHarnessCore, harnessCoreCommand } from "../src/cli/harness_core.js";
import { HARNESS_CORE_COMMAND } from "../src/commands_harness.js";

const CMD = commandLine("harness");

test("the core entry lists only the subcommands the core serves", () => {
  const subs = HARNESS_CORE_COMMAND.usage.slice(`${CMD} `.length).split("|");
  assert.deepEqual(subs, [
    "init",
    "trust",
    "status",
    "routes",
    "verifier",
    "run",
    "resume",
    "show",
    "steps",
    "replay",
    "audit",
    "recover",
    "expect",
    "stats",
    "prune",
    "approvals",
  ]);
  for (const e of HARNESS_CORE_COMMAND.examples) {
    assert.ok(e.startsWith(`${CMD} `), e);
    assert.ok(subs.includes(e.slice(`${CMD} `.length).split(" ")[0]), e);
  }
});

test("core subcommands run on a fresh project without forge's extensions", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "forge-harness-core-cli-"));
  const root = join(folder, "project");
  mkdirSync(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  const prev = process.env.FORGE_HOME;
  process.env.FORGE_HOME = join(folder, "private");
  t.after(() => {
    if (prev === undefined) delete process.env.FORGE_HOME;
    else process.env.FORGE_HOME = prev;
    rmSync(folder, { recursive: true, force: true });
  });
  const run = (op, ...args) => harnessCoreCommand(root, op, args);

  await assert.rejects(run("init", "extra"), { message: `Use ${CMD} init` });
  const init = await run("init");
  assert.equal(init.created.length, 5);
  assert.equal(init.next, `${CMD} routes`);
  assert.equal(init.hooks, undefined, "the core wires no hosts");
  const again = await run("init");
  assert.equal(again.activated, null);
  assert.match(again.next, new RegExp(`run ${CMD} trust`));

  const status = await run("status");
  assert.equal(status.root, root);
  assert.deepEqual(status.hosts, []);
  assert.equal((await run("routes")).length, 1);
  assert.deepEqual(await run("verifier"), { mode: "receipt" });
  assert.deepEqual(await run("approvals"), []);
  const stats = await run("stats");
  assert.deepEqual(Object.keys(stats), ["runs", "spend"], "no trip wires without forge's");
  assert.deepEqual(
    Object.keys(await harnessCoreCommand(root, "stats", [], { tripwires: () => 1 })),
    ["runs", "spend", "tripwires"],
  );

  // `resume` is the run's resume here: forge's own handler gives the word to its controls.
  await assert.rejects(run("resume", "no-such-run"));
  await assert.rejects(run("resume"), /Supply a task or resume ID/);
  await assert.rejects(run("status", "--nope"), /Unknown option '--nope'/);
  for (const op of ["frobnicate", "connect", "supervise", "jobs", "skills", "map", "ux"])
    await assert.rejects(run(op), { message: `Run ${CMD} --help for supported commands` }, op);
});

test("the package handler: a refusal or a failure is one line that starts with the command", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "harness-core-handler-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /** Run the handler in `root`; returns what it printed and its exit status. */
  async function handle(...args) {
    const out = [];
    const err = [];
    const { log, error } = console;
    const before = process.exitCode;
    process.exitCode = 0;
    console.log = (...a) => out.push(a.join(" "));
    console.error = (...a) => err.push(a.join(" "));
    try {
      await handleHarnessCore(["harness", ...args], root);
      return { out: out.join("\n"), err: err.join("\n"), status: process.exitCode };
    } finally {
      console.log = log;
      console.error = error;
      process.exitCode = before;
    }
  }
  const flag = await handle("--no-such-flag");
  assert.equal(flag.status, 1);
  assert.equal(flag.out, "");
  assert.ok(flag.err.startsWith(`${CMD}: unknown flag --no-such-flag`), flag.err);
  // No harness/ folder: `status` (the default) fails, and says so on one prefixed line.
  const bare = await handle();
  assert.equal(bare.status, 1);
  assert.match(bare.err, new RegExp(`^${CMD}: Missing, unsafe or oversized harness config`));
  assert.equal(bare.err.split("\n").length, 1);
});

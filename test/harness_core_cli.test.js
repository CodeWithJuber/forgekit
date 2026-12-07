// The harness core command line (src/cli/harness_core.js) on its own: the subcommands it serves
// without forge's host wiring, jobs, council, extensions, skills or controls, the modules it may
// not load, and messages that name the command with commandLine().
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closure } from "../scripts/children.mjs";
import { commandLine } from "../src/brand.js";
import { harnessCoreCommand } from "../src/cli/harness_core.js";
import { COMMANDS } from "../src/commands.js";
import { HARNESS_COMMAND, HARNESS_CORE_COMMAND } from "../src/commands_harness.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CMD = commandLine("harness");

test("the core command line loads neither the full CLI nor forge's adapters", () => {
  const files = closure(ROOT, "src/cli/harness_core.js").files;
  for (const f of [
    "src/cli/shared.js",
    "src/commands.js",
    "src/cli/harness.js",
    "src/harness_runtime.js",
    "src/harness_memory.js",
    "src/harness_receipt.js",
    "src/harness_skills.js",
    "src/harness_extensions.js",
    "src/harness_jobs.js",
    "src/harness_council.js",
    "src/verify.js",
    "src/tripwires.js",
  ])
    assert.ok(!files.includes(f), `src/cli/harness_core.js reaches ${f}`);
  assert.ok(files.includes("src/harness_runtime_core.js"));
  assert.deepEqual(closure(ROOT, "src/commands_harness.js").files, [
    "src/brand.js",
    "src/commands_harness.js",
  ]);
});

test("forge's registry entry is the shared one; the core entry lists only core subcommands", () => {
  assert.equal(COMMANDS.harness, HARNESS_COMMAND);
  assert.ok(HARNESS_COMMAND.usage.startsWith(`${CMD} init|connect|trust|`));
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

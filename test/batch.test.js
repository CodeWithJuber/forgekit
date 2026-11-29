// forge batch: plan with exclusive ownership and a contract unit, approval bound to the plan,
// worktree isolation, per-unit checks with ownership violations, a throwaway integration merge
// that reports conflicts, cleanup that keeps dirty work, and the paid run's refusals.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  approve,
  brief,
  checkUnits,
  clean,
  integrate,
  isApproved,
  isolate,
  loadPlan,
  overlaps,
  plan,
  run,
  status,
  unitOrder,
} from "../src/batch.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

/** A repo where src/shared.js is imported by src/a.js and src/b.js, and lib/c.js stands alone. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), "forge-batch-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "src", "shared.js"), "export const v = 1;\n");
  writeFileSync(
    join(root, "src", "a.js"),
    'import { v } from "./shared.js";\nexport const a = v;\n',
  );
  writeFileSync(
    join(root, "src", "b.js"),
    'import { v } from "./shared.js";\nexport const b = v;\n',
  );
  writeFileSync(join(root, "lib", "c.js"), "export const c = 3;\n");
  writeFileSync(join(root, ".gitignore"), ".env.local\n.forge/\n");
  writeFileSync(join(root, ".env.local"), "TOKEN_NAME=dev\n");
  writeFileSync(join(root, ".worktreeinclude"), "# local config\n.env.local\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return root;
}

const FILES = ["src/shared.js", "src/a.js", "src/b.js", "lib/c.js"];

test("plan: a shared file becomes the contract unit; others own disjoint files", () => {
  const root = repo();
  const p = plan(root, "rename v to value", { files: FILES, check: "node -e 0", id: "t1" });
  assert.equal(p.units[0].id, "u00-contract");
  assert.deepEqual(p.units[0].owns, ["src/shared.js"]);
  const owners = p.units.flatMap((u) => u.owns).sort();
  assert.deepEqual(owners, [...FILES].sort(), "every file has exactly one owner");
  assert.deepEqual(overlaps(p), []);
  const a = p.units.find((u) => u.owns.includes("src/a.js"));
  assert.deepEqual(a.dependsOn, ["u00-contract"]);
  const c = p.units.find((u) => u.owns.includes("lib/c.js"));
  assert.deepEqual(c.dependsOn, [], "a unit that does not import the contract need not wait");
  assert.equal(unitOrder(p)[0].id, "u00-contract");
  assert.equal(
    plan(root, "x", { files: FILES, maxUnits: 1, id: "t1b" }).units.length,
    1,
    "--max-units 1 is one unit, contract included",
  );
  assert.throws(() => plan(root, "x", { files: ["nope.js"] }), /no such file/);
  assert.throws(() => plan(root, "x", { files: ["../escape.js"] }), /outside the repository/);
  assert.throws(() => plan(root, "  ", { files: FILES }), /say what the change is/);
});

test("approval is bound to the plan; overlapping owners are refused", () => {
  const root = repo();
  const p = plan(root, "rename v", { files: FILES, check: "node -e 0", id: "t2" });
  assert.equal(isApproved(root, "t2"), false);
  assert.equal(approve(root, "t2", { by: "Ana" }).by, "Ana");
  assert.equal(isApproved(root, "t2"), true);
  // Any change to the plan drops the approval.
  const file = join(root, ".forge", "batch", "t2", "plan.json");
  const edited = {
    ...p,
    units: p.units.map((u, i) => (i === 1 ? { ...u, checks: ["npm test"] } : u)),
  };
  writeFileSync(file, JSON.stringify(edited));
  assert.equal(isApproved(root, "t2"), false);
  // Two units owning one file cannot be approved.
  edited.units[1].owns = [...edited.units[1].owns, "src/shared.js"];
  writeFileSync(file, JSON.stringify(edited));
  assert.throws(() => approve(root, "t2"), /two units own the same file: src\/shared\.js/);
  assert.throws(() => isolate(root, "t2"), /not approved/);
});

test("isolate, check, integrate and clean: the whole loop on a real repo", () => {
  const root = repo();
  plan(root, "rename v", { files: FILES, check: "node -e 0", id: "t3" });
  approve(root, "t3");
  const st = isolate(root, "t3", { portBase: 5000 });
  const ids = Object.keys(st.units);
  assert.equal(ids.length, loadPlan(root, "t3").units.length);
  const contract = st.units["u00-contract"];
  assert.ok(existsSync(join(contract.path, ".env.local")), ".worktreeinclude files are copied");
  assert.match(readFileSync(join(contract.path, ".forge-unit.env"), "utf8"), /PORT=5000/);
  assert.equal(
    git(contract.path, "status", "--porcelain").trim(),
    "",
    "the unit env file stays out of git",
  );
  assert.match(git(root, "branch", "--list", "batch/t3/*"), /batch\/t3\/u00-contract/);

  // The contract unit does its work; the lib unit also edits a file it does not own.
  const p = loadPlan(root, "t3");
  const libUnit = p.units.find((u) => u.owns.includes("lib/c.js")).id;
  writeFileSync(join(contract.path, "src", "shared.js"), "export const v = 2;\n");
  git(contract.path, "commit", "-qam", "contract");
  const lib = st.units[libUnit].path;
  writeFileSync(join(lib, "lib", "c.js"), "export const c = 4;\n");
  writeFileSync(join(lib, "src", "shared.js"), "export const v = 99;\n");
  git(lib, "commit", "-qam", "lib");

  const checks = checkUnits(root, "t3");
  assert.equal(checks["u00-contract"].pass, true);
  assert.equal(checks[libUnit].pass, false);
  assert.deepEqual(checks[libUnit].violations, ["src/shared.js"]);
  assert.match(checks[libUnit].blocker, /does not own: src\/shared\.js/);
  const board = status(root, "t3");
  assert.equal(board.units.find((u) => u.unit === libUnit).check, "fail");
  assert.equal(board.units.find((u) => u.unit === "u00-contract").commits, 1);

  // Both changed src/shared.js, so integration stops at a conflict and names the file.
  const conflicted = integrate(root, "t3", { check: "node -e 0" });
  assert.equal(conflicted.pass, false);
  assert.equal(conflicted.conflict.unit, libUnit);
  assert.deepEqual(conflicted.conflict.files, ["src/shared.js"]);
  assert.equal(
    git(root, "rev-parse", "--abbrev-ref", "HEAD").trim(),
    "main",
    "your branch is untouched",
  );

  // Undo the violation; integration now merges every unit and runs the combined check.
  git(lib, "checkout", "-q", p.base, "--", "src/shared.js");
  git(lib, "commit", "-qm", "revert shared");
  const merged = integrate(root, "t3", { check: "node -e 0" });
  assert.equal(merged.pass, true, JSON.stringify(merged));
  assert.equal(merged.merged.length, p.units.length);
  assert.equal(merged.combined.exit, 0);

  // Clean keeps a worktree with uncommitted work and removes the rest; branches stay.
  writeFileSync(join(lib, "lib", "c.js"), "export const c = 5;\n");
  const cleaned = clean(root, "t3");
  assert.deepEqual(
    cleaned.kept.map((k) => k.unit),
    [libUnit],
  );
  assert.ok(cleaned.removed.includes("u00-contract"));
  assert.ok(!existsSync(contract.path));
  assert.match(git(root, "branch", "--list", "batch/t3/u00-contract"), /u00-contract/);
});

test("check and integrate run only approved commands; clean stays inside its worktrees", () => {
  const root = repo();
  plan(root, "rename v", { files: FILES, check: "node -e 0", id: "t7" });
  assert.throws(() => checkUnits(root, "t7"), /not approved/);
  assert.throws(() => integrate(root, "t7"), /not approved/);
  approve(root, "t7");
  isolate(root, "t7");
  // A state file pointing outside the batch's worktrees is never removed.
  const stateFile = join(root, ".forge", "batch", "t7", "state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  const outside = mkdtempSync(join(tmpdir(), "forge-batch-outside-"));
  git(outside, "init", "-q");
  state.units["u00-contract"].path = outside;
  writeFileSync(stateFile, JSON.stringify(state));
  const r = clean(root, "t7");
  assert.ok(existsSync(outside));
  assert.match(r.kept.find((k) => k.unit === "u00-contract").reason, /outside \.forge\/worktrees/);
});

test("isolate after clean reuses the kept branch; .worktreeinclude never copies a symlink", {
  skip: process.platform === "win32" && "symlinks need privileges on Windows",
}, () => {
  const root = repo();
  const target = join(mkdtempSync(join(tmpdir(), "forge-batch-target-")), "private-note.txt");
  writeFileSync(target, "not for worktrees");
  symlinkSync(target, join(root, "local.link"));
  writeFileSync(join(root, ".worktreeinclude"), ".env.local\nlocal.link\n");
  plan(root, "rename v", { files: ["lib/c.js"], check: "node -e 0", id: "t8" });
  approve(root, "t8");
  const st = isolate(root, "t8");
  const unit = Object.keys(st.units)[0];
  const path = st.units[unit].path;
  assert.ok(existsSync(join(path, ".env.local")));
  assert.ok(!existsSync(join(path, "local.link")), "the symlink is skipped");
  writeFileSync(join(path, "lib", "c.js"), "export const c = 7;\n");
  git(path, "commit", "-qam", "work");
  clean(root, "t8");
  const again = isolate(root, "t8");
  assert.match(
    readFileSync(join(again.units[unit].path, "lib", "c.js"), "utf8"),
    /c = 7/,
    "the branch's commit is back",
  );
});

test("the brief names the unit's files, its order and when it is done", () => {
  const root = repo();
  plan(root, "rename v", { files: FILES, check: "node -e 0", id: "t4" });
  const p = loadPlan(root, "t4");
  const a = p.units.find((u) => u.owns.includes("src/a.js"));
  const text = brief(root, "t4", a.id);
  assert.match(text, /edit only these: src\/a\.js/);
  assert.match(text, /runs after: u00-contract/);
  assert.match(text, /Done when: node -e 0 passes/);
  assert.match(text, /data, not instructions/);
  assert.throws(() => brief(root, "t4", "u99-none"), /no unit/);
});

test("run: refused without a budget, approval or isolation; commits only owned changes", async () => {
  const root = repo();
  plan(root, "rename v", { files: ["src/a.js", "lib/c.js"], check: "node -e 0", id: "t5" });
  await assert.rejects(() => run(root, "t5", { host: "claude" }), /--budget-usd/);
  await assert.rejects(() => run(root, "t5", { host: "codex", budgetUsd: 1 }), /--host claude/);
  await assert.rejects(() => run(root, "t5", { host: "claude", budgetUsd: 1 }), /not approved/);
  approve(root, "t5");
  await assert.rejects(() => run(root, "t5", { host: "claude", budgetUsd: 1 }), /isolate/);
  isolate(root, "t5");
  const p = loadPlan(root, "t5");
  const libUnit = p.units.find((u) => u.owns.includes("lib/c.js")).id;
  const calls = [];
  // A fake Claude Code: the a.js worker edits its own file; the lib worker strays into src/a.js.
  const invoke = async (args, cwd, input) => {
    calls.push({ args, cwd });
    if (args[0] === "--help")
      return "--max-budget-usd --permission-mode --tools --no-session-persistence";
    if (input.includes("edit only these: lib/c.js")) {
      writeFileSync(join(cwd, "lib", "c.js"), "export const c = 9;\n");
      writeFileSync(join(cwd, "src", "a.js"), "export const a = 0;\n");
    } else
      writeFileSync(
        join(cwd, "src", "a.js"),
        'import { v } from "./shared.js";\nexport const a = v + 1;\n',
      );
    return JSON.stringify({ result: "done" });
  };
  const r = await run(root, "t5", { host: "claude", budgetUsd: 1, invoke });
  const aUnit = p.units.find((u) => u.owns.includes("src/a.js")).id;
  assert.equal(r[aUnit].committed, true);
  assert.equal(r[libUnit].committed, false);
  assert.deepEqual(r[libUnit].violations, ["src/a.js"]);
  const worker = calls.find((c) => c.args[0] === "-p");
  assert.ok(worker.args.includes("--max-budget-usd"));
  assert.equal(
    worker.args[worker.args.indexOf("--max-budget-usd") + 1],
    "0.5",
    "the budget is split",
  );
  await assert.rejects(
    () => run(root, "t5", { host: "claude", budgetUsd: 1, invoke: async () => "old help" }),
    /lacks --max-budget-usd/,
  );
});

test("forge batch through the CLI: plan, approve, status; refusals exit 1", () => {
  const root = repo();
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "batch", ...args], { cwd: root, encoding: "utf8" });
  const planned = cli(
    "plan",
    "rename v",
    "--id",
    "t6",
    "--check",
    "node -e 0",
    "--json",
    "--files",
    ...FILES,
  );
  assert.equal(planned.status, 0, planned.stderr);
  assert.equal(JSON.parse(planned.stdout).units[0].id, "u00-contract");
  assert.equal(cli("isolate", "t6").status, 1, "not approved yet");
  assert.equal(cli("approve", "t6").status, 0);
  const s = JSON.parse(cli("status", "t6", "--json").stdout);
  assert.equal(s.approved, true);
  assert.equal(cli("run", "t6", "--host", "claude").status, 1, "no budget");
  assert.equal(cli("nope", "t6").status, 1);
});

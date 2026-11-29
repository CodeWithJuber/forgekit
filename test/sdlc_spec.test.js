// forge sdlc spec-driven steps: constitution, spec/plan scaffolds, clarify, tasks, analyze,
// converge, bug records and issues. Deterministic: files in, files and findings out.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  analyze,
  bugVerdict,
  changeDir,
  clarify,
  converge,
  issues,
  newBug,
  newConstitution,
  newPlan,
  newSpec,
  parseConstitution,
  readTasks,
  tasks,
} from "../src/sdlc_spec.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const CHANGE = "2026-11-29-claims-status";

const CONSTITUTION = `# Constitution

## Principles

<!-- - MUST be ignored because it is in a comment -->
- MUST ship a test that fails without the change.
- MUST NOT log personal data.
- SHOULD keep the change under 400 lines.
`;
const SPEC = `# Spec: Claims status

## Requirements

- **FR-001**: A customer sees the status of each claim within 2 seconds of opening the page.
- **FR-002**: A customer gets an email when a claim changes status.

## Design

A status endpoint and an email job; see \`src/claims.js\`.

## Areas of concern

Email volume: batched hourly.
`;
const PLAN = `# Plan: Claims status

## Files that change

- \`src/claims.js\`: the status endpoint
- \`src/mail.js\`: the email job

## Order of the work

1. Add the status endpoint (FR-001) — \`src/claims.js\`
2. Send the change email (FR-002) — \`src/mail.js\`

## Tests that prove it

- status endpoint returns each claim in under 2 s (FR-001)
- email sent on a status change (FR-002)

## Constitution check

- C1 (MUST ship a test): pass because both requirements have a test above.
- C2 (MUST NOT log personal data): pass because the endpoint logs claim ids only.
- C3 (SHOULD keep under 400 lines): pass, about 180 lines.
`;

/** A repo with a constitution and one filled-in change. */
function repo({ spec = SPEC, plan = PLAN, constitution = CONSTITUTION, intent = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "forge-sdlc-spec-"));
  const dir = join(root, "intent", CHANGE);
  mkdirSync(dir, { recursive: true });
  if (constitution) writeFileSync(join(root, "intent", "constitution.md"), constitution);
  if (intent)
    writeFileSync(
      join(dir, "intent.md"),
      "---\ntitle: Claims status\n---\n# Claims status\n\n## Open questions\n\n- none\n",
    );
  if (spec) writeFileSync(join(dir, "spec.md"), spec);
  if (plan) writeFileSync(join(dir, "plan.md"), plan);
  return { root, dir };
}
const kinds = (r) => r.findings.map((f) => `${f.severity}:${f.kind}`);

test("constitution: MUST and SHOULD rules, numbered; comments ignored; never overwritten", () => {
  assert.deepEqual(
    parseConstitution(CONSTITUTION).map((r) => [r.id, r.level]),
    [
      ["C1", "MUST"],
      ["C2", "MUST NOT"],
      ["C3", "SHOULD"],
    ],
  );
  const root = mkdtempSync(join(tmpdir(), "forge-sdlc-spec-"));
  const file = newConstitution(root);
  assert.equal(
    parseConstitution(readFileSync(file, "utf8")).length,
    0,
    "the examples are comments",
  );
  assert.throws(() => newConstitution(root), /never overwritten/);
});

test("spec and plan scaffolds: from the intent, plan lists every rule; never overwritten", () => {
  const { root, dir } = repo({ spec: "", plan: "" });
  const spec = readFileSync(newSpec(root, "claims"), "utf8");
  assert.match(spec, /^# Spec: Claims status$/m);
  assert.match(
    spec,
    /## Requirements[\s\S]*FR-001[\s\S]*## Design[\s\S]*## Areas of concern[\s\S]*## Clarifications/,
  );
  const plan = readFileSync(newPlan(root, "claims"), "utf8");
  assert.match(plan, /- C1 \(MUST ship a test/);
  assert.match(plan, /- C3 \(SHOULD keep the change/);
  assert.throws(() => newSpec(root, "claims"), /never overwritten/);
  assert.equal(changeDir(root, "claims"), dir);
});

test("changeDir: exact name, unique part, or a clear error", () => {
  const { root } = repo();
  mkdirSync(join(root, "intent", "2026-11-30-claims-export"));
  assert.throws(() => changeDir(root, "claims"), /matches 2 changes/);
  assert.match(changeDir(root, "export"), /claims-export$/);
  assert.throws(() => changeDir(root, "nothing"), /no change "nothing"/);
});

test("clarify lists marks, open questions and unmeasured vague requirements", () => {
  const { root, dir } = repo({
    spec: SPEC.replace(
      "- **FR-002**: A customer gets an email when a claim changes status.",
      "- **FR-002**: Emails go out fast. [NEEDS CLARIFICATION: which statuses?]\n- **FR-003**: The page is fast: under 2 s at the 95th percentile.",
    ),
  });
  writeFileSync(
    join(dir, "intent.md"),
    "# Claims\n\n## Open questions\n\n- Who sees closed claims?\n- none of the rest\n",
  );
  const r = clarify(root, "claims");
  assert.deepEqual(r.items.map((i) => i.kind).sort(), [
    "needs-clarification",
    "open-question",
    "vague",
  ]);
  assert.match(r.items.find((i) => i.kind === "vague").text, /"fast" with no measure: .*FR-002/);
});

test("tasks: one per step and test, [P] for tasks sharing no file, never overwritten", () => {
  const { root, dir } = repo();
  const r = tasks(root, "claims");
  assert.equal(r.tasks, 4);
  const list = readTasks(readFileSync(join(dir, "tasks.md"), "utf8"));
  assert.deepEqual(
    list.map((t) => [t.id, t.frs, t.files]),
    [
      ["T001", ["FR-001"], ["src/claims.js"]],
      ["T002", ["FR-002"], ["src/mail.js"]],
      ["T003", ["FR-001"], []],
      ["T004", ["FR-002"], []],
    ],
  );
  assert.match(readFileSync(join(dir, "tasks.md"), "utf8"), /T001 \[P\] Add the status endpoint/);
  assert.match(readFileSync(join(dir, "tasks.md"), "utf8"), /T003 Test: status endpoint/);
  assert.throws(() => tasks(root, "claims"), /never overwritten/);
});

test("analyze: a complete change passes", () => {
  const { root } = repo();
  tasks(root, "claims");
  const r = analyze(root, "claims");
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.equal(r.coverage, 100);
});

test("analyze: uncovered, untested, unanswered rules, vague, duplicate and unknown requirements", () => {
  const { root, dir } = repo({
    spec: SPEC.replace(
      "- **FR-002**: A customer gets an email when a claim changes status.",
      "- **FR-002**: A customer gets an email when a claim changes status.\n- **FR-003**: Exports are fast.\n- **FR-003**: Duplicate id.",
    ),
    plan: PLAN.replace(
      "- C2 (MUST NOT log personal data): pass because the endpoint logs claim ids only.\n",
      "",
    ).replace(
      "- C3 (SHOULD keep under 400 lines): pass, about 180 lines.",
      "- C3 (SHOULD keep under 400 lines): <pass because …, or waived: reason>",
    ),
  });
  writeFileSync(
    join(dir, "tasks.md"),
    "# Tasks\n\n- [ ] T001 Add the endpoint (FR-001)\n- [ ] T002 Test: endpoint (FR-001)\n- [ ] T003 Wire FR-009\n- [ ] T004 Tidy up\n",
  );
  const r = analyze(root, "claims");
  for (const k of [
    "CRITICAL:uncovered", // FR-002 and FR-003 have no task
    "CRITICAL:constitution", // C2 unanswered
    "HIGH:untested",
    "MEDIUM:vague",
    "MEDIUM:duplicate",
    "MEDIUM:unknown-requirement",
    "MEDIUM:constitution", // C3 left as the template
    "LOW:untied",
  ])
    assert.ok(kinds(r).includes(k), `${k}\n${kinds(r).join("\n")}`);
  assert.equal(r.ok, false);
  assert.equal(r.findings[0].severity, "CRITICAL", "sorted by severity");
});

test("analyze: an unfilled scaffold is CRITICAL, not a pass", () => {
  const { root } = repo({ spec: "", plan: "" });
  newSpec(root, "claims");
  newPlan(root, "claims");
  const r = analyze(root, "claims");
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.findings.filter((f) => f.kind === "unfilled").map((f) => f.where),
    ["spec.md", "plan.md"],
  );
});

const git = (root, ...a) =>
  spawnSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...a,
    ],
    {
      encoding: "utf8",
    },
  );

test("converge: open tasks with untouched files, and changed files no task names", () => {
  const { root, dir } = repo();
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "claims.js"), "v1\n");
  writeFileSync(join(root, "src", "mail.js"), "v1\n");
  git(root, "init", "-q");
  git(root, "add", ".");
  assert.equal(git(root, "commit", "-q", "-m", "base").status, 0);
  tasks(root, "claims");
  writeFileSync(join(root, "src", "claims.js"), "v2\n");
  writeFileSync(join(root, "src", "cache.js"), "new\n");
  const dry = converge(root, "claims", { write: false });
  assert.deepEqual(dry.notStarted, ["T002"]);
  assert.deepEqual(dry.untracked, ["src/cache.js"]);
  assert.equal(dry.added, 0);
  const r = converge(root, "claims");
  assert.equal(r.added, 1);
  const md = readFileSync(join(dir, "tasks.md"), "utf8");
  assert.match(
    md,
    /## Converge \d{4}-\d{2}-\d{2}\n\n- \[ \] T005 Account for the change to `src\/cache\.js`/,
  );
});

test("bug records: partial until written up; verified with a recorded red→green and a passing run; failed when the test fails now", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-sdlc-bug-"));
  const file = newBug(root, "Pager skips page 2", { date: "2026-11-29" });
  // An absolute path, in the OS's own separators.
  assert.match(file.split(sep).join("/"), /intent\/bugs\/2026-11-29-pager-skips-page-2\/bug\.md$/);
  assert.equal(bugVerdict(file).verdict, "partial");
  const done = readFileSync(file, "utf8")
    .replace("## Reproduction\n\n", "## Reproduction\n\nRequest page 2 with a cursor.\n")
    .replace("## Cause\n\n", "## Cause\n\nThe cursor was compared as a string (src/pager.js:41).\n")
    .replace("## Fix\n\n", "## Fix\n\nCompare cursors as numbers.\n")
    .replace(
      /## Verification\n\n[\s\S]*$/,
      '## Verification\n\ntest: test/pager.test.js "page 2"\nbefore: FAIL\nafter: PASS\n',
    );
  writeFileSync(file, done);
  const ok = bugVerdict(file, { run: `${process.execPath} -e process.exit(0)` });
  assert.deepEqual([ok.verdict, ok.missing, ok.now], ["verified", [], "pass"]);
  assert.equal(
    bugVerdict(file, { run: `${process.execPath} -e process.exit(1)` }).verdict,
    "failed",
  );
});

// The stand-in gh is a shell script, which Windows cannot run by name.
test("issues: lists without --create; with it files each open task once and records the number", {
  skip: process.platform === "win32" && "the fake gh is a shell script",
}, () => {
  const { root, dir } = repo();
  tasks(root, "claims");
  const bin = mkdtempSync(join(tmpdir(), "forge-fake-gh-"));
  const fake = join(bin, "gh");
  writeFileSync(
    fake,
    '#!/bin/sh\nn=$(cat "$0.count" 2>/dev/null || echo 10); n=$((n+1)); echo $n > "$0.count"; echo "https://github.com/o/r/issues/$n"\n',
  );
  chmodSync(fake, 0o755);
  const plan = issues(root, "claims");
  assert.equal(plan.planned.length, 4);
  assert.deepEqual(plan.created, []);
  const r = issues(root, "claims", { create: true, gh: fake });
  assert.deepEqual(
    r.created.map((c) => [c.id, c.issue]),
    [
      ["T001", 11],
      ["T002", 12],
      ["T003", 13],
      ["T004", 14],
    ],
  );
  assert.match(
    readFileSync(join(dir, "tasks.md"), "utf8"),
    /T001 \[P\] Add the status endpoint .* \(#11\)/,
  );
  assert.equal(
    issues(root, "claims", { create: true, gh: fake }).created.length,
    0,
    "nothing filed twice",
  );
});

test("cli: tasks then analyze passes; a requirement with no step fails; bad input is an error", () => {
  const { root } = repo();
  const run = (cwd, ...a) =>
    spawnSync(process.execPath, [CLI, "sdlc", ...a], { cwd, encoding: "utf8" });
  assert.equal(run(root, "tasks", "claims").status, 0);
  const ok = run(root, "analyze", "claims");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(
    ok.stdout,
    /2 requirement\(s\), 4 task\(s\), 100% of requirements have a task, 3 constitution rule\(s\)/,
  );
  const gap = repo({
    plan: PLAN.replace("2. Send the change email (FR-002) — `src/mail.js`\n", ""),
  });
  const bad = run(gap.root, "analyze", "claims", "--json");
  assert.equal(bad.status, 1);
  assert.ok(
    JSON.parse(bad.stdout).findings.some((f) => f.kind === "uncovered" && /FR-002/.test(f.message)),
  );
  assert.match(run(root, "clarify", "claims").stdout, /nothing left to clarify/);
  assert.equal(run(root, "analyze", "nope").status, 1);
  const bug = run(root, "bug", "Login loops");
  assert.equal(bug.status, 0);
  const file = bug.stdout.match(/wrote (\S+)/)[1];
  assert.equal(run(root, "bug", "check", file).status, 1, "a fresh record is partial");
  assert.equal(run(root, "converge", "claims", "--bogus").status, 1);
});

test("analyze: a rule worded with 'passes' does not answer itself", () => {
  const constitution =
    "# Constitution\n\n## Principles\n\n- MUST keep CI green: the full suite passes with it.\n";
  const plan = PLAN.replace(
    /## Constitution check[\s\S]*$/,
    "## Constitution check\n\n- C1 (MUST keep CI green: the full suite passes with it):\n",
  );
  const { root } = repo({ constitution, plan });
  assert.ok(kinds(analyze(root, "claims")).includes("CRITICAL:constitution"));
  const answered = PLAN.replace(
    /## Constitution check[\s\S]*$/,
    "## Constitution check\n\n- C1 (MUST keep CI green: the full suite passes with it): pass, CI run 412 is green.\n",
  );
  assert.ok(
    !kinds(analyze(repo({ constitution, plan: answered }).root, "claims")).includes(
      "CRITICAL:constitution",
    ),
  );
});

test("converge: a requirement no task serves, an unchecked spec item, a requirement naming a deleted file", () => {
  const spec = SPEC.replace(
    "## Design",
    "- **FR-003**: Old claims are archived by `src/archive.js` after a year.\n\n## Design",
  ).replace(
    "## Areas of concern",
    "## Acceptance\n\n- [ ] Support signs off on the email wording\n\n## Areas of concern",
  );
  const { root, dir } = repo({ spec });
  mkdirSync(join(root, "src"));
  for (const f of ["claims.js", "mail.js", "archive.js"])
    writeFileSync(join(root, "src", f), "v1\n");
  git(root, "init", "-q");
  git(root, "add", ".");
  assert.equal(git(root, "commit", "-q", "-m", "base").status, 0);
  tasks(root, "claims");
  rmSync(join(root, "src", "archive.js"));
  const r = converge(root, "claims");
  assert.deepEqual(r.uncovered, ["FR-003"]);
  assert.deepEqual(r.unchecked, ["Support signs off on the email wording"]);
  assert.deepEqual(r.contradicted, [{ id: "FR-003", file: "src/archive.js" }]);
  const md = readFileSync(join(dir, "tasks.md"), "utf8");
  assert.match(md, /T\d{3} Serve FR-003: Old claims are archived/);
  assert.match(md, /T\d{3} Do the unchecked spec item: Support signs off/);
  assert.match(
    md,
    /T\d{3} Reconcile FR-003 with the code: it names `src\/archive\.js`, which this change deletes/,
  );
  // Converging again adds nothing new for what the first pass already listed.
  const again = converge(root, "claims", { write: false });
  assert.deepEqual(again.unchecked, []);
  assert.deepEqual(again.uncovered, []);
  assert.deepEqual(again.contradicted, [], "the reconcile task is not added twice");
});

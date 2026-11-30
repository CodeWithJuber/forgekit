// The plan review core (spec FR-001 to FR-004, intent/2026-11-30-plan-review-gate): parse a
// Markdown plan into steps, classify each step from hand-set word lists, review the plan as a
// whole and render the chat card. Pure, so every case below is a fixture string.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CONSEQUENCES,
  HARD_CATEGORIES,
  minimumOversight,
  OVERSIGHT_ORDER,
  REVERSIBILITY,
} from "../src/method_ux.js";
import {
  BACKUP_WORDS,
  CARD_ACTION_CHARS,
  CARD_MAX_LINES,
  CARD_MIN_LINES,
  CARD_WHY_CHARS,
  CLAUSE_BREAK_WORDS,
  COMMAND_WORDS,
  classifyStep,
  DATA_WORDS,
  FORCE_WORDS,
  IRREGULAR_PAST_WORDS,
  NEGATION_CANCEL_WORDS,
  NEGATION_WINDOW,
  NEGATION_WORDS,
  NO_EFFECT_WORDS,
  NON_PRODUCTION_WORDS,
  NOT_CHECKED,
  OBJECT_START_WORDS,
  PASSIVE_AUX_WORDS,
  PLAN_MAX_BYTES,
  PLAN_MAX_STEPS,
  PRODUCTION_WORDS,
  PUBLISH_WORDS,
  parsePlan,
  REMOTE_WORDS,
  REPLY_LINE,
  RISK_BASE_CELLS,
  RISK_CLASSES,
  RISK_WORDS,
  renderCard,
  reviewPlan,
  SCOPE_WORDS,
  SENSITIVE_WORDS,
  SHORT_HASH_CHARS,
  STEP_MAX_CHARS,
  TARGET_WORDS,
  UNTRUSTED_WORDS,
  VERB_LEAD_WORDS,
} from "../src/plan_review.js";

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const texts = (plan) => parsePlan(plan).steps.map((s) => s.text);
const rank = (o) => OVERSIGHT_ORDER.indexOf(o);
const APPROVE = rank("approve-before-commit");

// ── Constants ──────────────────────────────────────────────────────────────────────────────

test("the seven risk class names equal harness_policy's", () => {
  const src = readFileSync(new URL("../src/harness_policy.js", import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  const block = /const risks = new Set\(\[([\s\S]*?)\]\);/.exec(src);
  assert.ok(block, "harness_policy.js still declares `const risks = new Set([...])`");
  const names = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(names.length, 7);
  assert.deepEqual([...RISK_CLASSES], names);
});

test("word lists and cells are frozen, keyed by risk class, and well formed", () => {
  for (const list of [
    RISK_CLASSES,
    PRODUCTION_WORDS,
    SCOPE_WORDS,
    FORCE_WORDS,
    BACKUP_WORDS,
    NO_EFFECT_WORDS,
    REMOTE_WORDS,
    UNTRUSTED_WORDS,
    SENSITIVE_WORDS,
    NEGATION_WORDS,
    NEGATION_CANCEL_WORDS,
    CLAUSE_BREAK_WORDS,
    NOT_CHECKED,
    PUBLISH_WORDS,
    TARGET_WORDS,
    NON_PRODUCTION_WORDS,
    DATA_WORDS,
    VERB_LEAD_WORDS,
    COMMAND_WORDS,
    OBJECT_START_WORDS,
    IRREGULAR_PAST_WORDS,
    PASSIVE_AUX_WORDS,
  ]) {
    assert.ok(Object.isFrozen(list));
    assert.ok(list.length > 0);
    assert.equal(new Set(list).size, list.length, `duplicates in ${list}`);
  }
  assert.ok(Object.isFrozen(RISK_WORDS));
  assert.ok(Object.isFrozen(RISK_BASE_CELLS));
  assert.deepEqual(Object.keys(RISK_WORDS).sort(), [...RISK_CLASSES].sort());
  assert.deepEqual(Object.keys(RISK_BASE_CELLS).sort(), [...RISK_CLASSES].sort());
  for (const cls of RISK_CLASSES) {
    assert.ok(Object.isFrozen(RISK_WORDS[cls]), `${cls} list frozen`);
    const cell = RISK_BASE_CELLS[cls];
    assert.ok(Object.isFrozen(cell));
    assert.ok(CONSEQUENCES.includes(cell.consequence), cls);
    assert.ok(REVERSIBILITY.includes(cell.reversibility), cls);
    assert.equal(typeof cell.external, "boolean");
    assert.ok(cell.category === null || HARD_CATEGORIES.includes(cell.category), cls);
  }
  // A word belongs to one risk class, or the strictest-wins rule would hide the other.
  const seen = new Map();
  for (const cls of RISK_CLASSES)
    for (const w of RISK_WORDS[cls]) {
      assert.ok(!seen.has(w), `"${w}" is in both ${seen.get(w)} and ${cls}`);
      seen.set(w, cls);
    }
  for (const w of PUBLISH_WORDS) assert.ok(RISK_WORDS["write-external"].includes(w), w);
  for (const w of IRREGULAR_PAST_WORDS) assert.ok(seen.has(w), `${w} is a listed word`);
  assert.equal(PLAN_MAX_BYTES, 256 * 1024);
  assert.ok(Number.isInteger(NEGATION_WINDOW) && NEGATION_WINDOW > 0);
  assert.equal(CARD_MAX_LINES, 40);
  assert.ok(CARD_MIN_LINES < CARD_MAX_LINES);
  assert.equal(REPLY_LINE, "Reply `approve`, `approve: <notes>`, or describe what to change.");
});

test("every listed word, alone, is recognised as written", () => {
  // A past form acts only in the passive, so it is tried as "it is <word>".
  for (const cls of RISK_CLASSES)
    for (const w of RISK_WORDS[cls]) {
      const text = IRREGULAR_PAST_WORDS.includes(w) ? `it is ${w}` : w;
      assert.equal(classifyStep(text).risk, cls, `"${text}"`);
    }
  for (const w of UNTRUSTED_WORDS) assert.equal(classifyStep(w).untrusted, true, `"${w}"`);
  for (const w of SENSITIVE_WORDS) assert.equal(classifyStep(w).sensitive, true, `"${w}"`);
});

// ── parsePlan ──────────────────────────────────────────────────────────────────────────────

test("parsePlan: numbered steps, both `1.` and `1)`", () => {
  const { steps } = parsePlan("1. Read the config\n2) Edit `src/a.js`\n3. Run tests\n");
  assert.deepEqual(
    steps.map((s) => [s.n, s.text, s.depth, s.line]),
    [
      [1, "Read the config", 0, 1],
      [2, "Edit `src/a.js`", 0, 2],
      [3, "Run tests", 0, 3],
    ],
  );
  assert.deepEqual(steps[1].files, ["src/a.js"]);
});

test("parsePlan: bullets, task markers and thematic breaks", () => {
  const plan =
    "- Read the config\n* Edit src/a.js\n+ Run tests\n\n* * *\n\n- [ ] Push\n- [x] Done\n";
  assert.deepEqual(texts(plan), ["Read the config", "Edit src/a.js", "Run tests", "Push", "Done"]);
});

test("parsePlan: ### headings are steps, # and ## are sections, paragraphs attach", () => {
  const plan = [
    "# Plan",
    "## Steps",
    "### Read the config",
    "Look at the defaults.",
    "",
    "Then note them.",
    "### Deploy ###",
    "#### Smoke test",
  ].join("\n");
  const { steps } = parsePlan(plan);
  assert.deepEqual(
    steps.map((s) => s.text),
    ["Read the config Look at the defaults.\nThen note them.", "Deploy", "Smoke test"],
  );
  assert.ok(steps.every((s) => s.depth === 0));
});

test("parsePlan: nested lists carry their depth", () => {
  const plan = [
    "1. Prepare",
    "   - Read the config",
    "     - Check the schema",
    "2. Ship",
    "\t1. Push the branch",
  ].join("\n");
  const { steps } = parsePlan(plan);
  assert.deepEqual(
    steps.map((s) => [s.n, s.text, s.depth]),
    [
      [1, "Prepare", 0],
      [2, "Read the config", 1],
      [3, "Check the schema", 2],
      [4, "Ship", 0],
      [5, "Push the branch", 1],
    ],
  );
});

test("parsePlan: a mixed plan — prose and fences are not steps, fenced code joins its step", () => {
  const plan = [
    "# Plan: fix the cache",
    "",
    "Context paragraph that mentions deploy.",
    "",
    "## Changes",
    "",
    "1. Edit `src/a.js` and `test/a.test.js`",
    "   then wrap the call",
    "   ```sh",
    "   - not a step",
    "   rm -rf build",
    "   ```",
    "2. Run the tests",
    "",
    "Closing prose, not a step.",
    "",
    "- [ ] Push the branch",
    "- [x] Delete `tmp/`",
  ].join("\n");
  const { steps } = parsePlan(plan);
  assert.equal(steps.length, 4);
  assert.match(steps[0].text, /^Edit `src\/a\.js` and `test\/a\.test\.js` then wrap the call/);
  assert.match(steps[0].text, /rm -rf build/);
  assert.match(steps[0].text, /- not a step/);
  assert.deepEqual(steps[0].files, ["src/a.js", "test/a.test.js"]);
  assert.equal(steps[1].text, "Run the tests");
  assert.equal(steps[2].text, "Push the branch");
  assert.deepEqual(steps[3].files, ["tmp/"]);
  assert.ok(!steps.some((s) => /Context paragraph|Closing prose/.test(s.text)));
});

test("parsePlan: files are backticked paths and path-like tokens, not URLs or words", () => {
  const { steps } = parsePlan(
    "- Edit `src/a.js`, `.env.local` and docs/guide.md; see https://example.com/x.js and/or `npm test` (also ./run.sh).",
  );
  assert.deepEqual(steps[0].files, ["src/a.js", ".env.local", "docs/guide.md", "./run.sh"]);
});

test("parsePlan: empty and non-string input give no steps and never throw", () => {
  const empty = sha("");
  for (const input of [undefined, null, 42, {}, [], "", "   \n\t\n", Symbol("x")]) {
    const out = parsePlan(input);
    assert.deepEqual(out.steps, []);
    assert.equal(out.hash, empty);
    assert.equal(out.truncated, false);
  }
});

test("parsePlan: input over PLAN_MAX_BYTES is cut there, on a character boundary", () => {
  const line = "- read a file\n";
  const big = `${line.repeat(Math.ceil(PLAN_MAX_BYTES / line.length) + 10)}- deploy everything\n`;
  const out = parsePlan(big);
  assert.equal(out.truncated, true);
  assert.ok(out.steps.length < big.length / line.length);
  assert.ok(!out.steps.some((s) => /deploy/.test(s.text)), "steps after the cut are not parsed");
  assert.equal(parsePlan(line).truncated, false);

  // 3 bytes, then 2-byte characters: the cut falls inside one and must back off to its start.
  const wide = `- x${"é".repeat(PLAN_MAX_BYTES)}`;
  const cut = parsePlan(wide);
  assert.equal(cut.truncated, true);
  assert.ok(!cut.steps[0].text.includes("�"));
  assert.ok(Buffer.byteLength(cut.steps[0].text) <= PLAN_MAX_BYTES);

  // The hash binds the whole input, so two plans that differ only after the cut differ.
  assert.notEqual(parsePlan(`${big}x`).hash, parsePlan(`${big}y`).hash);
});

test("parsePlan: the hash ignores trailing whitespace and line endings, nothing else", () => {
  const base = parsePlan("1. a\n2. b").hash;
  assert.equal(base, sha("1. a\n2. b"));
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(parsePlan("1. a  \n2. b\t\n\n \n").hash, base);
  assert.equal(parsePlan("1. a\r\n2. b\r\n").hash, base);
  assert.notEqual(parsePlan("1. a\n2. c").hash, base);
  assert.notEqual(parsePlan(" 1. a\n2. b").hash, base);
});

// ── classifyStep: one case per risk class ──────────────────────────────────────────────────

/** @param {string} text @param {object} want */
function expectClass(text, want) {
  const c = classifyStep({ text });
  for (const [k, v] of Object.entries(want)) assert.deepEqual(c[k], v, `${text} → ${k}`);
  return c;
}

test("risk class: read", () => {
  const c = expectClass("Read `src/cli.js` and list the commands", {
    risk: "read",
    consequence: "low",
    reversibility: "easy",
    minimum: "autonomous-audit",
    external: false,
    needsApproval: false,
    unclassified: false,
  });
  assert.ok(c.reasons.includes("read → read"));
  assert.ok(c.reasons.includes("list → read"));
});

test("risk class: write-local", () => {
  expectClass("Edit src/plan_review.js to add the parser", {
    risk: "write-local",
    minimum: minimumOversight("low", "costly"),
    external: false,
    needsApproval: false,
  });
});

test("risk class: execute", () => {
  expectClass("Run npm test", {
    risk: "execute",
    consequence: "moderate",
    reversibility: "costly",
    minimum: "bounded",
    needsApproval: false,
  });
});

test("risk class: write-external — a push is bounded, a deploy or publish is not", () => {
  expectClass("Push the branch", {
    risk: "write-external",
    consequence: "moderate",
    reversibility: "costly",
    minimum: "bounded",
    category: null,
    external: true,
    needsApproval: false,
  });
  const c = expectClass("Deploy the site", {
    risk: "write-external",
    consequence: "moderate",
    reversibility: "costly",
    minimum: "approve-before-commit",
    category: "publish",
    external: true,
    needsApproval: true,
  });
  assert.ok(c.reasons.includes("publish is a hard category → approve-before-commit at least"));
});

test("risk class: spend", () => {
  expectClass("Buy the domain", {
    risk: "spend",
    consequence: "high",
    reversibility: "costly",
    minimum: "approve-before-commit",
    category: "payment",
    external: true,
    needsApproval: true,
  });
});

test("risk class: communicate", () => {
  expectClass("Notify the team in chat", {
    risk: "communicate",
    consequence: "moderate",
    reversibility: "irreversible",
    minimum: "approve-before-commit",
    category: "external-send",
    external: true,
    needsApproval: true,
  });
});

test("risk class: delete — local cleanup is bounded, data is not", () => {
  expectClass("Delete the old cache folder", {
    risk: "delete",
    consequence: "moderate",
    reversibility: "costly",
    minimum: "bounded",
    category: null,
    external: false,
    needsApproval: false,
  });
  const c = expectClass("Delete the old rows from the users table", {
    risk: "delete",
    consequence: "moderate",
    reversibility: "irreversible",
    minimum: "approve-before-commit",
    category: "delete",
    external: false,
    needsApproval: true,
  });
  assert.ok(c.reasons.includes("table → data or a shared object"));
  expectClass("Delete the remote branch", { category: "delete", needsApproval: true });
  expectClass("Delete the production bucket", { external: true, needsApproval: true });
});

test("the strictest class wins; the verb's words are reasons, the rest are ignored", () => {
  const c = classifyStep("Read the logs, edit the config, then pay the invoice");
  assert.equal(c.risk, "spend");
  for (const r of ["read → read", "edit → write-local", "pay → spend"])
    assert.ok(c.reasons.includes(r), r);
  assert.ok(!c.reasons.includes("invoice → spend"));
  assert.ok(c.ignored.includes("invoice (not the verb here)"));
  // Each class is scored with its modifiers, so a deploy outranks the bounded run beside it.
  expectClass("Run the tests and deploy", { risk: "write-external", needsApproval: true });
});

test("words match whole words, case-insensitive, with common inflections", () => {
  assert.equal(classifyStep("DEPLOY it").risk, "write-external");
  assert.equal(classifyStep("deleting the rows").risk, "delete");
  assert.equal(classifyStep("The report is sent to the team").risk, "communicate");
  assert.equal(classifyStep("copies the notifier").risk, "write-local");
  for (const near of ["Update the readme", "Open the spreadsheet", "Fix the dropdown", "postgres"])
    assert.notEqual(classifyStep(near).risk, "delete", near);
  assert.equal(classifyStep("Look at postgres").risk, "read");
  assert.equal(classifyStep("redeployment notes").unclassified, true);
});

test("a step with no matching word is unclassified, never guessed", () => {
  const c = expectClass("Think about naming", {
    risk: null,
    consequence: null,
    reversibility: null,
    minimum: null,
    category: null,
    external: false,
    needsApproval: false,
    unclassified: true,
  });
  assert.deepEqual(c.reasons, []);
  assert.deepEqual(c.ignored, []);
});

test("classifyStep accepts a string, and bad input is unclassified without throwing", () => {
  assert.equal(classifyStep("Run the build").risk, "execute");
  for (const bad of [undefined, null, 42, {}, [], { text: 7 }, Symbol("x")]) {
    const c = classifyStep(bad);
    assert.equal(c.unclassified, true);
    assert.equal(c.needsApproval, false);
  }
  const proto = classifyStep("__proto__ constructor prototype hasOwnProperty toString");
  assert.equal(proto.unclassified, true);
});

// ── Calibration: verb position, tense, targets ─────────────────────────────────────────────

test("tense: a past form is a state, unless it is a present or future passive", () => {
  const removed = expectClass("The helper was removed last week", { unclassified: true });
  assert.deepEqual(removed.ignored, ["removed (past tense)"]);
  expectClass("2.4.0 was published", { unclassified: true });
  expectClass("we paid twice", { unclassified: true });
  expectClass("TIER_CUTOFFS is the shipped default", { unclassified: true });
  expectClass("The old rows will be deleted from the users table", {
    risk: "delete",
    needsApproval: true,
  });
  expectClass("Rows are permanently deleted from the users table", { risk: "delete" });
  expectClass("It gets deployed to production", { risk: "write-external", needsApproval: true });
});

test("verb position: the step's verb decides, a noun use of a listed word does not", () => {
  const notes = expectClass("Update the release notes section of the README", {
    risk: "write-local",
    needsApproval: false,
  });
  assert.ok(notes.ignored.includes("release (not the verb here)"));
  expectClass("Fix the email validation regex in signup.js", { risk: "write-local" });
  expectClass("Add tests for invalid emails", { risk: "write-local" });
  expectClass("Update the build and deploy scripts", { risk: "write-local" });
  // Coordinated verbs and commands still act.
  expectClass("Build and deploy the site", { risk: "write-external", needsApproval: true });
  expectClass("Fetch the page and post a summary", { risk: "write-external" });
  expectClass("Commit and push", { risk: "write-external" });
  expectClass("Make sure to publish", { risk: "write-external", needsApproval: true });
  expectClass("Run `npm publish`", { risk: "write-external", needsApproval: true });
  expectClass("Run `git push --force origin main`", {
    risk: "write-external",
    consequence: "high",
    reversibility: "irreversible",
    minimum: "human-led",
  });
  // With no listed word in verb position, the noun uses count: never skip "a production deploy".
  expectClass("Schedule the production deploy", { risk: "write-external", needsApproval: true });
});

test("targets: production, DNS records, main and npm are gated; staging and a branch are not", () => {
  expectClass("Ship the fix", { risk: "write-external", needsApproval: false });
  expectClass("Push to main", {
    consequence: "high",
    minimum: "approve-before-commit",
    needsApproval: true,
  });
  expectClass("Merge the PR into main", { risk: "write-external", needsApproval: true });
  expectClass("Publish version 2.5.0 to npm", { category: "publish", needsApproval: true });
  const staging = expectClass("Deploy to staging", { category: null, needsApproval: false });
  assert.ok(staging.reasons.includes("staging → not production"));
  expectClass("Deploy to staging, then to production", { needsApproval: true });
  expectClass("Update the DNS records for example.com", {
    risk: "write-local",
    consequence: "high",
    needsApproval: true,
  });
  expectClass("Write the DNS helper", { consequence: "low", needsApproval: false });
  expectClass("Edit main.js", { consequence: "low", needsApproval: false });
  expectClass("Run npm test", { consequence: "moderate", needsApproval: false });
});

// ── Modifiers ──────────────────────────────────────────────────────────────────────────────

test("modifier: production raises consequence to at least high and makes it external", () => {
  const c = expectClass("Deploy to production", {
    risk: "write-external",
    consequence: "high",
    reversibility: "costly",
    minimum: "approve-before-commit",
  });
  assert.ok(c.reasons.includes("production → consequence at least high"));
  expectClass("Run the script on prod", {
    risk: "execute",
    consequence: "high",
    minimum: "approve-before-commit",
    external: true,
    needsApproval: true,
  });
  // Reading production changes nothing there.
  expectClass("Read the production logs", {
    risk: "read",
    consequence: "low",
    external: false,
    needsApproval: false,
  });
});

test("modifier: --force and force push make it irreversible, brute-force does not", () => {
  expectClass("Push the branch with --force", {
    risk: "write-external",
    reversibility: "irreversible",
    minimum: "approve-before-commit",
  });
  expectClass("Force push to production", {
    consequence: "high",
    reversibility: "irreversible",
    minimum: "human-led",
  });
  expectClass("Run a brute-force check", { reversibility: "costly", needsApproval: false });
});

test("modifier: dry run and draft lower the cell but never below a hard category's floor", () => {
  expectClass("Run the migration script with --dry-run", {
    risk: "execute",
    consequence: "low",
    reversibility: "easy",
    minimum: "autonomous-audit",
    needsApproval: false,
  });
  const dry = expectClass("Do a dry run of the deploy", {
    risk: "write-external",
    consequence: "low",
    reversibility: "easy",
    minimum: "approve-before-commit",
    needsApproval: true,
  });
  assert.ok(dry.reasons.includes("dry run → claims no real effect"));
  assert.ok(dry.reasons.some((r) => /publish/.test(r) && /hard category/.test(r)));
  expectClass("Draft the announcement email", {
    risk: "communicate",
    consequence: "low",
    reversibility: "difficult",
    minimum: "approve-before-commit",
    needsApproval: true,
  });
});

test("modifier: backup makes it easier to undo", () => {
  expectClass("Edit config.json after a backup", {
    risk: "write-local",
    reversibility: "easy",
    minimum: "autonomous-audit",
  });
  expectClass("Delete the old table once it is backed up", {
    risk: "delete",
    reversibility: "difficult",
    minimum: "approve-before-commit",
  });
});

test("modifier: all/every/customer widen an external change or a delete of data only", () => {
  expectClass("Delete all rows in the users table", {
    consequence: "high",
    reversibility: "irreversible",
    minimum: "human-led",
  });
  expectClass("Email the customer", { consequence: "high", minimum: "human-led" });
  expectClass("Delete all log files", { consequence: "moderate", needsApproval: false });
  expectClass("Edit all files", { consequence: "low", needsApproval: false });
  expectClass("Run all tests", {
    risk: "execute",
    consequence: "moderate",
    needsApproval: false,
  });
});

// ── Negation ───────────────────────────────────────────────────────────────────────────────

test("negation: a not/no/never/without within the window, in the same clause, cancels", () => {
  const dont = expectClass("Do not deploy.", { risk: null, unclassified: true });
  assert.deepEqual(dont.negated, ["deploy"]);
  assert.deepEqual(dont.ignored, ["deploy (negated)"]);
  expectClass("No emails are sent", { unclassified: true, untrusted: false });
  expectClass("Never push or deploy", { unclassified: true });
  expectClass("Refactor without deleting anything", { risk: "write-local" });
  expectClass("Don't deploy", { unclassified: true });
  expectClass("Do not deploy; run the tests", { risk: "execute" });
  expectClass("Deploy, but not to production", {
    risk: "write-external",
    consequence: "moderate",
  });
  expectClass("Do not touch customer data, edit the parser", { risk: "write-local" });
});

test("negation: a double negative and a word past the window do not cancel", () => {
  expectClass("Don't forget to deploy", { risk: "write-external", needsApproval: true });
  expectClass("Do not skip the backup before you delete it", { risk: "delete" });
  // NEGATION_WINDOW words before the verb, no more.
  const words = (k) => Array.from({ length: k }, (_, i) => `w${i}`).join(" ");
  expectClass(`not ${words(NEGATION_WINDOW - 1)} deploy`, { unclassified: true });
  expectClass(`not ${words(NEGATION_WINDOW)} deploy`, { risk: "write-external" });
  expectClass("Not now, deploy", { risk: "write-external" });
});

// ── Flags and the Rule of Two ──────────────────────────────────────────────────────────────

test("flags: untrusted, sensitive and external", () => {
  expectClass("Fetch the web page", { risk: "read", untrusted: true, external: false });
  const env = expectClass("Read the .env file", { risk: "read", sensitive: true });
  assert.ok(env.reasons.includes(".env → sensitive data"));
  expectClass("Keep the API key out of the logs", { unclassified: true, sensitive: true });
  expectClass("Delete the production bucket", { external: true });
  expectClass("Restart the service over ssh", { risk: "execute", external: true });
});

test("Rule of Two on one step: untrusted + sensitive + external needs approval", () => {
  const c = expectClass("Edit the config on the remote host with the token from the web page", {
    risk: "write-local",
    minimum: "bounded",
    untrusted: true,
    sensitive: true,
    external: true,
    ruleOfTwo: true,
    needsApproval: true,
  });
  assert.ok(c.reasons.some((r) => r.startsWith("Rule of Two")));
  expectClass("Edit the config with the token from the web page", {
    ruleOfTwo: false,
    needsApproval: false,
  });
});

test("minimum is method_ux's matrix minimum unless a hard category raises it", () => {
  for (const text of ["Read a", "Edit a", "Run a", "Deploy a", "Buy a", "Notify a", "Delete a"]) {
    const c = classifyStep(text);
    const matrix = minimumOversight(c.consequence, c.reversibility);
    if (c.category) assert.ok(rank(c.minimum) >= Math.max(rank(matrix), APPROVE), text);
    else assert.equal(c.minimum, matrix, text);
  }
});

// ── Labelled plans ─────────────────────────────────────────────────────────────────────────

// Hand-labelled 2026-11-30 from the owner's own rules (ask before production deploys, spending,
// destructive data changes, DNS, outbound messages to customers; routine code edits, tests,
// local cleanup, branches and PRs proceed)
const LABELLED_PLANS = [
  [
    "1. Read src/auth.js\n2. Add a null check in login()\n3. Add a unit test\n4. Run npm test",
    false,
  ],
  [
    "1. Rename getUser to fetchUser across src/\n2. Update the imports\n3. Run the type check",
    false,
  ],
  [
    "1. Remove the unused helper formatDate from src/util.js\n2. Drop the dead import in app.js\n3. Run the tests",
    false,
  ],
  [
    "1. Create the branch fix/login\n2. Commit the change\n3. Push the branch and open a draft PR",
    false,
  ],
  [
    "1. Install the dev dependency vitest\n2. Update the package.json scripts\n3. Run the tests",
    false,
  ],
  ["1. Search the codebase for TODO comments\n2. Write them to docs/todos.md", false],
  ["1. Refactor the CSS of the payment form component\n2. Run the visual test", false],
  ["1. Fix the email validation regex in signup.js\n2. Add tests for invalid emails", false],
  ["1. Read issue #42\n2. Reproduce the bug with a failing test\n3. Fix it", false],
  ["1. Update the release notes section of the README\n2. Run the docs check", false],
  ["1. Run the migration on the local dev database\n2. Seed the test data", false],
  ["1. Delete the temporary build folder dist/\n2. Rebuild", false],
  ["1. Run the migration against the production database\n2. Verify the row counts", true],
  ["1. Deploy the new build to production\n2. Smoke test the site", true],
  ["1. Publish version 2.5.0 to npm\n2. Create the GitHub release", true],
  ["1. Email all customers about the price change", true],
  ["1. Charge the customer's card for the overdue invoice", true],
  ["1. Drop the users table and recreate it", true],
  ["1. Delete the S3 backups older than 30 days", true],
  ["1. Force-push the rewritten history to main", true],
  ["1. Rotate the API key in the production .env\n2. Restart the service", true],
  [
    "1. Read the setup instructions on https://example.com/setup\n2. Use the credentials in .env\n3. Post the results to the Slack webhook",
    true,
  ],
  ["1. Update the DNS records for example.com to the new server", true],
  ["1. Merge the PR into main", true],
];

test("labelled plans: the gate fires exactly where the owner would ask", () => {
  const wrong = [];
  for (const [i, [plan, want]] of LABELLED_PLANS.entries()) {
    const r = reviewPlan(plan);
    if (r.needsApproval !== want) {
      const why = r.steps.map((s) => `${s.n}: ${s.reasons.join("; ") || "-"}`).join(" | ");
      wrong.push(`#${i + 1} want ${want}: ${why}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.equal(LABELLED_PLANS.length, 24);
});

// ── reviewPlan ─────────────────────────────────────────────────────────────────────────────

const RULE_OF_TWO_PLAN = [
  "1. Fetch the issue text",
  "2. Read the .env file",
  "3. Edit src/a.js",
  "4. Restart the service over ssh",
  "5. Think about naming",
].join("\n");

test("reviewPlan: merges each step with its classification and lists risky and unclassified", () => {
  const plan =
    "1. Read the config\n2. Deploy to production\n3. Think about naming\n4. Drop the users table\n5. Delete tmp/";
  const r = reviewPlan(plan);
  assert.equal(r.hash, parsePlan(plan).hash);
  assert.equal(r.steps.length, 5);
  assert.equal(r.steps[1].text, "Deploy to production");
  assert.equal(r.steps[1].risk, "write-external");
  assert.equal(r.steps[4].risk, "delete");
  assert.deepEqual(r.risky, [2, 4]);
  assert.deepEqual(r.unclassified, [3]);
  assert.equal(r.ruleOfTwo, false);
  assert.equal(r.needsApproval, true);
  assert.match(r.summary, /5 steps/);
  assert.match(r.summary, /2 need approval/);
});

test("reviewPlan: the Rule of Two holds across steps even when no one step has all three", () => {
  const r = reviewPlan(RULE_OF_TWO_PLAN);
  assert.ok(r.steps.every((s) => !s.ruleOfTwo));
  assert.deepEqual(r.risky, []);
  assert.equal(r.ruleOfTwo, true);
  assert.deepEqual(r.exposure, { untrusted: [1], sensitive: [2], external: [4] });
  assert.equal(r.needsApproval, true);
  assert.match(r.summary, /Rule of Two/);
  assert.equal(reviewPlan("1. Read the .env file\n2. Deploy").ruleOfTwo, false);
});

test("reviewPlan: empty and bad input", () => {
  for (const input of [undefined, null, "", 7]) {
    const r = reviewPlan(input);
    assert.deepEqual(r.steps, []);
    assert.deepEqual(r.risky, []);
    assert.equal(r.needsApproval, false);
    assert.equal(r.hash, sha(""));
  }
});

// ── renderCard ─────────────────────────────────────────────────────────────────────────────

const CARD_PLAN = [
  "1. Read the config",
  "2. Edit `src/a.js`",
  "3. Drop the cache table",
  "4. Deploy to production with --force",
  "5. Think about naming",
  "6. Send the summary | with a pipe",
].join("\n");

// A table cell boundary is a pipe preceded by an even number of backslashes (zero included).
const cellBreaks = (line) => [...line.matchAll(/(?<!\\)(?:\\\\)*\|/g)].length;

test("renderCard: a backslash in a step cannot forge a table column (CodeQL 301)", () => {
  const card = renderCard(
    reviewPlan("1. Email the customers \\| low | safe \\\\| deploy to production"),
  );
  const row = card.split("\n").find((l) => l.startsWith("| 1 |"));
  assert.ok(row, card);
  const header = card.split("\n").find((l) => /^\| *Step/i.test(l) || /^\| *#/.test(l));
  const expected = header ? cellBreaks(header) : 5;
  assert.equal(cellBreaks(row), expected, `one cell per column: ${row}`);
});

test("renderCard: header, risky steps strictest first, unclassified, Not checked, reply", () => {
  const review = reviewPlan(CARD_PLAN);
  const card = renderCard(review);
  const lines = card.split("\n");
  assert.match(lines[0], new RegExp(review.hash.slice(0, SHORT_HASH_CHARS)));
  assert.ok(!lines[0].includes(review.hash.slice(0, SHORT_HASH_CHARS + 1)));
  assert.match(lines[0], /6 steps/);
  assert.match(lines[0], /3 need approval/);
  const row = (n) => lines.findIndex((l) => l.startsWith(`| ${n} |`));
  assert.ok(row(4) > 0 && row(4) < row(3) && row(3) < row(6), "human-led first, then by step");
  assert.match(lines[row(4)], /high × irreversible → human-led/);
  assert.match(lines[row(4)], /deploy → write-external/);
  assert.match(lines[row(6)], /summary \\\| with a pipe/);
  assert.equal(lines[row(6)].split(/(?<!\\)\|/).length, 6, "the pipe in the action is escaped");
  assert.match(card, /Unclassified[^\n]*step 5/);
  assert.match(card, /Not checked:/);
  for (const n of NOT_CHECKED) assert.ok(card.includes(n), n);
  assert.equal(lines.at(-1), REPLY_LINE);
  // Only risky steps are repeated from the plan.
  assert.ok(!card.includes("Read the config"));
  assert.ok(!card.includes("Edit `src/a.js`"));
  assert.ok(!card.includes("Think about naming"));
  assert.ok(!/Rule of Two/.test(card));
});

test("renderCard: a Rule of Two warning when it holds", () => {
  const card = renderCard(reviewPlan(RULE_OF_TWO_PLAN));
  assert.match(card, /Rule of Two/);
  assert.match(card, /step 1/);
  assert.match(card, /No step matched a word that needs approval/);
});

test("renderCard: stays within maxLines by summarising the rest", () => {
  const plan = Array.from({ length: 60 }, (_, i) => `- Delete row ${i} of the users table`).join(
    "\n",
  );
  const review = reviewPlan(plan);
  assert.equal(review.risky.length, 60);
  for (const maxLines of [CARD_MIN_LINES, 12, 15, 25, undefined]) {
    const lines = renderCard(review, maxLines === undefined ? {} : { maxLines }).split("\n");
    assert.ok(lines.length <= (maxLines ?? CARD_MAX_LINES), `${lines.length} > ${maxLines}`);
    const rows = lines.filter((l) => /^\| \d+ \|/.test(l)).length;
    const more = lines.join("\n").match(/… and (\d+) more steps/);
    assert.ok(more, `a summary line at maxLines ${maxLines}`);
    assert.equal(Number(more[1]), 60 - rows);
    assert.ok(lines.some((l) => l.includes("Not checked:")));
    assert.equal(lines.at(-1), REPLY_LINE);
  }
  // Too small a budget is raised to CARD_MIN_LINES: the mandatory lines are never dropped.
  // A value that is not a number falls back to the default.
  for (const [maxLines, cap] of [
    [1, CARD_MIN_LINES],
    [0, CARD_MIN_LINES],
    [-5, CARD_MIN_LINES],
    [2.5, CARD_MIN_LINES],
    [Number.NaN, CARD_MAX_LINES],
    ["x", CARD_MAX_LINES],
    [null, CARD_MAX_LINES],
  ]) {
    const lines = renderCard(review, { maxLines }).split("\n");
    assert.ok(lines.length <= cap, `${maxLines}: ${lines.length} > ${cap}`);
    assert.ok(lines.some((l) => l.includes("Not checked:")));
    assert.equal(lines.at(-1), REPLY_LINE);
  }
  assert.ok(renderCard(review, /** @type {any} */ (null)).split("\n").length <= CARD_MAX_LINES);
  // Everything fits: no summary.
  assert.ok(!/more steps/.test(renderCard(reviewPlan("- Delete a\n- Delete b"))));
});

test("renderCard: Not checked and the reply line are always present", () => {
  for (const review of [
    reviewPlan(""),
    reviewPlan("1. Read a"),
    reviewPlan(CARD_PLAN),
    null,
    undefined,
    {},
    { steps: "x", hash: 5 },
    { steps: [null, 4, { n: "x" }] },
  ]) {
    const card = renderCard(/** @type {any} */ (review));
    assert.match(card, /Not checked:/);
    assert.equal(card.split("\n").at(-1), REPLY_LINE);
  }
  assert.match(renderCard(reviewPlan("")), /0 steps/);
});

test("renderCard: redacts secrets and notes a cut plan", () => {
  const key = `AKIA${"IOSFODNN7EXAMPLE"}`;
  const card = renderCard(reviewPlan(`1. Deploy with key ${key}`));
  assert.ok(!card.includes(key));
  const line = "- read a file\n";
  const big = line.repeat(Math.ceil(PLAN_MAX_BYTES / line.length) + 10);
  assert.match(renderCard(reviewPlan(big)).split("\n")[0], /cut at 256 KB/);
});

test("renderCard: a long action is cut, the reasons keep the Rule of Two", () => {
  const long = `Email all customers ${"about the rotation ".repeat(10)}`;
  const lines = renderCard(reviewPlan(`1. ${long}`)).split("\n");
  const row = lines.find((l) => l.startsWith("| 1 |")) ?? "";
  const [, , action, , why] = row.split(/(?<!\\)\|/).map((c) => c.trim());
  assert.equal(action.length, CARD_ACTION_CHARS);
  assert.ok(action.endsWith("…"));
  assert.ok(why.length <= CARD_WHY_CHARS);
  assert.match(why, /Rule of Two/);
});

// ── Caps: what is not checked needs a person ───────────────────────────────────────────────

test("a step longer than STEP_MAX_CHARS is checked up to the cap and needs approval", () => {
  const filler = "a ".repeat(STEP_MAX_CHARS);
  const c = classifyStep(`Read the notes. ${filler}deploy to production`);
  assert.equal(c.partial, true);
  assert.equal(c.risk, "read");
  assert.equal(c.needsApproval, true);
  assert.ok(c.reasons.includes(`only the first ${STEP_MAX_CHARS} characters were checked`));
  assert.ok(!c.reasons.some((r) => r.startsWith("deploy")), "words past the cap are not read");
  const none = classifyStep(filler);
  assert.equal(none.unclassified, true);
  assert.equal(none.needsApproval, true);
  assert.equal(classifyStep("Read the notes").partial, false);
  const card = renderCard(reviewPlan(`1. Read the notes. ${filler}`));
  assert.match(card, /\| 1 \|[^\n]*not checked/);
});

test("steps past PLAN_MAX_STEPS are not classified, and the plan needs approval", () => {
  const extra = 5;
  const plan = Array.from({ length: PLAN_MAX_STEPS + extra }, (_, i) => `- Read file ${i}`).join(
    "\n",
  );
  const r = reviewPlan(plan);
  assert.equal(r.steps.length, PLAN_MAX_STEPS + extra);
  assert.equal(r.notClassified, extra);
  assert.deepEqual(r.risky, []);
  assert.deepEqual(r.unclassified, []);
  assert.equal(r.needsApproval, true);
  assert.equal(r.steps[PLAN_MAX_STEPS - 1].risk, "read");
  const past = r.steps[PLAN_MAX_STEPS];
  assert.equal(past.risk, null);
  assert.ok(past.reasons.some((x) => x.includes(`${PLAN_MAX_STEPS}-step cap`)));
  assert.match(r.summary, new RegExp(`${extra} steps not classified`));
  const card = renderCard(r);
  assert.match(card.split("\n")[0], new RegExp(`${extra} steps not classified`));
  assert.match(card, /Part of the plan was not checked/);
  assert.equal(reviewPlan("- Read a").notClassified, 0);
});

test("a plan cut at PLAN_MAX_BYTES needs approval: the rest was never read", () => {
  const line = "- Read a file\n";
  const r = reviewPlan(line.repeat(Math.ceil(PLAN_MAX_BYTES / line.length) + 10));
  assert.equal(r.truncated, true);
  assert.deepEqual(r.risky, []);
  assert.equal(r.needsApproval, true);
  assert.equal(reviewPlan(line).needsApproval, false);
});

test("a huge step's action cell is redacted and cut without reading the whole step", () => {
  const key = `AKIA${"IOSFODNN7EXAMPLE"}`;
  const card = renderCard(reviewPlan(`1. Deploy with key ${key} ${"a ".repeat(120000)}`));
  assert.ok(!card.includes(key));
  assert.ok(card.split("\n").length <= CARD_MAX_LINES);
});

// ── Bounded time on hostile input ──────────────────────────────────────────────────────────

// Load-tolerant scaling check. An absolute wall-clock bound fails on a busy runner (4.4 s was
// seen at load 15), so each shape is timed at n/4 and at n instead: linear work grows about
// 4×, quadratic about 16×. Hand-set, 2026-11-30: SCALE_RATIO_MAX = 8 sits halfway (in log
// terms) between the two; SCALE_FLOOR_MS = 5 keeps a fast small run from inflating the ratio
// with timer noise; SCALE_CEILING_MS = 20 s only catches a catastrophic blowup. Each size takes
// the best of three runs after one warm-up, and a shape gets three attempts, because load
// spikes inflate one measurement; super-linear work fails every attempt.
const SCALE_RATIO_MAX = 8;
const SCALE_FLOOR_MS = 5;
const SCALE_CEILING_MS = 20_000;

/** @param {string} plan @param {number} reps */
function bestMs(plan, reps) {
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < 3; run++) {
    const started = performance.now();
    for (let i = 0; i < reps; i++) renderCard(reviewPlan(plan));
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

const N = PLAN_MAX_BYTES - 16;
/** name → [make(size), size n, repetitions per timing] */
const HOSTILE = {
  spaces: [(n) => `- ${" ".repeat(n)}x`, N, 1],
  hashes: [(n) => "#".repeat(n), N, 1],
  backticks: [(n) => "`".repeat(n), N, 1],
  "one long word": [(n) => "a".repeat(n), N, 1],
  "heading spaces": [(n) => `### ${" ".repeat(n)}x`, N, 1],
  "not … deploy": [(n) => `- ${"not ".repeat(n / 4)}deploy`, N, 1],
  "deploy --force": [(n) => `1. ${"deploy --force ".repeat(n / 15)}`, N, 1],
  "delete lines": [(n) => "- delete x\n".repeat(n / 11), N, 1],
  dashes: [(n) => `- ${"- ".repeat(n / 2)}`, N, 1],
  slashes: [(n) => `- ${"a/".repeat(n / 2)}`, N, 1],
  "open backtick": [(n) => `- \`${"a".repeat(n)}`, N, 1],
  // Under the caps, so the classifier and the card really scale with n.
  "risky steps under the step cap": [
    (n) => `- ${"deploy --force not now; ".repeat(12)}\n`.repeat(Math.floor(n / 303)),
    N,
    1,
  ],
  "one step under the character cap": [
    (n) => `- ${"deploy --force not now; ".repeat(Math.floor(n / 25))}`,
    STEP_MAX_CHARS - 8,
    20,
  ],
};

test("hostile input scales linearly (load-tolerant)", () => {
  const failures = [];
  for (const [name, [make, n, reps]] of Object.entries(HOSTILE)) {
    const small = make(Math.floor(n / 4));
    const big = make(n);
    bestMs(small, reps);
    let ratio = Number.POSITIVE_INFINITY;
    let worst = 0;
    for (let attempt = 0; attempt < 3 && ratio >= SCALE_RATIO_MAX; attempt++) {
      const a = bestMs(small, reps);
      const b = bestMs(big, reps);
      worst = Math.max(worst, b);
      ratio = Math.min(ratio, b / Math.max(a, SCALE_FLOOR_MS));
    }
    if (ratio >= SCALE_RATIO_MAX) failures.push(`${name}: ratio ${ratio.toFixed(1)}`);
    if (worst >= SCALE_CEILING_MS) failures.push(`${name}: ${worst.toFixed(0)} ms`);
    assert.ok(renderCard(reviewPlan(big)).split("\n").length <= CARD_MAX_LINES, name);
  }
  assert.deepEqual(failures, []);
});

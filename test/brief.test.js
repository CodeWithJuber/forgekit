// forge brief: the eight-part prompt as a file to fill, and its check run by code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkBrief, MAX_STEPS, newBrief, PARTS } from "../src/brief.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");
const dir = () => mkdtempSync(join(tmpdir(), "forge-brief-"));

/** A fresh brief with every `<fill: …>` answered. */
function filled(d, name = "brief.md") {
  const out = join(d, name);
  newBrief("write the Q4 board memo", { files: ["context.md", "numbers.md"], out });
  const text = readFileSync(out, "utf8").replace(/<fill\b[^>]*>/g, "the board approves the budget");
  writeFileSync(out, text);
  return out;
}

test("new writes all eight parts, with the files and the task in place", () => {
  const out = join(dir(), "brief.md");
  newBrief("  write   the Q4 board memo ", { files: ["context.md", "numbers.md"], out });
  const text = readFileSync(out, "utf8");
  assert.match(text, /^# Brief: write the Q4 board memo$/m);
  assert.match(text, /I want to write the Q4 board memo so that/);
  assert.match(text, /- `context\.md`: /);
  assert.match(text, /- `numbers\.md`: /);
  for (const [name] of PARTS) assert.match(text, new RegExp(`^## \\d\\. ${name}`, "m"));
  assert.match(text, new RegExp(`${MAX_STEPS} steps at most`));
});

test("new refuses an empty task and never overwrites a file", () => {
  const d = dir();
  assert.throws(() => newBrief("   ", { out: join(d, "b.md") }), /needs a task/);
  const out = join(d, "b.md");
  writeFileSync(out, "mine");
  assert.throws(() => newBrief("x", { out }), /never overwritten/);
  assert.equal(readFileSync(out, "utf8"), "mine");
});

test("an unfilled brief fails on its placeholders, line by line", () => {
  const out = join(dir(), "brief.md");
  newBrief("ship the pricing page", { out });
  const r = checkBrief(out);
  assert.equal(r.ok, false);
  assert.ok(r.placeholders.length >= 8, `found ${r.placeholders.length}`);
  assert.ok(r.placeholders.every((p) => p.line > 0 && /<fill/.test(p.text)));
  assert.ok(r.problems.some((p) => /still to fill in/.test(p)));
});

test("a filled brief passes", () => {
  const r = checkBrief(filled(dir()));
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test("each missing or empty part is named", () => {
  const d = dir();
  const out = filled(d);
  const text = readFileSync(out, "utf8");
  writeFileSync(out, text.replace(/## 6\. Conversation[\s\S]*?(?=## 7)/, ""));
  assert.ok(checkBrief(out).problems.includes("missing part: Conversation"));
  writeFileSync(out, text.replace(/(## 8\. Alignment\n)[\s\S]*$/, "$1\n"));
  assert.ok(checkBrief(out).problems.includes("empty part: Alignment"));
});

test("the task must say what success means", () => {
  const out = filled(dir());
  const text = readFileSync(out, "utf8").replace(/ so that [^\n]*/, ".");
  writeFileSync(out, text);
  assert.ok(checkBrief(out).problems.some((p) => /success means/.test(p)));
});

test("the reference needs an Always or a Never rule", () => {
  const out = filled(dir());
  writeFileSync(out, readFileSync(out, "utf8").replace(/^- (Always|Never) /gm, "- "));
  assert.ok(checkBrief(out).problems.some((p) => /Always…" or "Never…/.test(p)));
});

test("the success brief must answer its four questions", () => {
  const out = filled(dir());
  writeFileSync(out, readFileSync(out, "utf8").replace(/- Does not sound like: [^\n]*\n/, ""));
  assert.ok(
    checkBrief(out).problems.includes(
      "the success brief does not answer what it must not sound like",
    ),
  );
});

test("a plan longer than five steps fails; five passes", () => {
  const out = filled(dir());
  const base = readFileSync(out, "utf8");
  const steps = (n) => Array.from({ length: n }, (_, i) => `${i + 1}. step ${i + 1}`).join("\n");
  writeFileSync(out, base.replace("## 8. Alignment", `${steps(MAX_STEPS)}\n\n## 8. Alignment`));
  assert.equal(checkBrief(out).ok, true);
  writeFileSync(out, base.replace("## 8. Alignment", `${steps(MAX_STEPS + 1)}\n\n## 8. Alignment`));
  assert.ok(
    checkBrief(out).problems.includes(
      `the plan has ${MAX_STEPS + 1} steps; keep it to ${MAX_STEPS}`,
    ),
  );
});

test("placeholders inside code blocks and comments are examples, not gaps", () => {
  const out = filled(dir());
  writeFileSync(
    out,
    `${readFileSync(out, "utf8")}\n<!-- <fill: an example> -->\n\n\`\`\`\nTODO: shown as an example\n\`\`\`\n`,
  );
  assert.equal(checkBrief(out).ok, true);
});

test("cli: new, then check exits 1 until filled and 0 after", () => {
  const d = dir();
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "brief", ...a], { cwd: d, encoding: "utf8" });
  const made = run("new", "write", "the", "memo", "--files=a.md,b.md");
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /wrote brief\.md/);
  assert.equal(run("new", "again").status, 1);
  const bad = run("check", "brief.md", "--json");
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).ok, false);
  const out = join(d, "brief.md");
  writeFileSync(out, readFileSync(out, "utf8").replace(/<fill\b[^>]*>/g, "the board approves"));
  const good = run("check", "brief.md");
  assert.equal(good.status, 0, good.stdout);
  assert.match(good.stdout, /✓/);
  assert.equal(run("check").status, 1);
  assert.equal(run("nope").status, 1);
  assert.equal(run("new", "x", "--out").status, 1);
});

test("a brief with every answer deleted fails: labels alone are not answers", () => {
  const out = join(dir(), "brief.md");
  newBrief("write the Q4 board memo", { files: ["context.md"], out });
  writeFileSync(out, readFileSync(out, "utf8").replace(/<fill\b[^>]*>/g, ""));
  const r = checkBrief(out);
  assert.equal(r.ok, false);
  assert.deepEqual(r.placeholders, []);
  for (const p of [
    "the task does not say what success means",
    "a context file is listed without what it contains",
    'the reference has no "Always…" or "Never…" rule',
    "the success brief does not answer type and length",
    "the success brief does not answer the reader's reaction",
    "the success brief does not answer what it must not sound like",
    "the success brief does not answer what success means",
  ])
    assert.ok(
      r.problems.some((x) => x.startsWith(p)),
      `${p}\n${r.problems.join("\n")}`,
    );
});

test("a success brief written as sentences passes", () => {
  const out = filled(dir());
  const text = readFileSync(out, "utf8").replace(
    /## 4\. Success brief[\s\S]*?(?=## 5)/,
    "## 4. Success brief\nA two-page memo in plain format. The board should feel confident about the plan. Avoid jargon and anything that reads like a sales pitch. Success means they approve the budget on Monday.\n\n",
  );
  writeFileSync(out, text);
  assert.deepEqual(checkBrief(out).problems, []);
});

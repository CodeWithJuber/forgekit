// forge sdlc, the spec-driven steps: a constitution of MUST/SHOULD rules, spec.md and plan.md
// scaffolded from the intent, a clarify pass that lists what is still vague, tasks.md derived
// from the plan, a cross-artifact analysis (every requirement has a task and a test, every
// constitution rule is answered), converge (what the diff and the task list disagree on), a bug
// record whose verdict needs a test that failed before and passes now, and GitHub issues from the
// tasks. Every step reads and writes files and runs no model; the people and the agent do the
// thinking, the code checks that nothing was skipped. The idea of the flow comes from GitHub's
// Spec Kit (MIT); the code and templates are forgekit's own.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { changedSince, checkArtifact, INTENT_DIR, slug } from "./sdlc.js";
import { git } from "./util.js";

export const CONSTITUTION = "constitution.md";
export const VAGUE = [
  "fast",
  "quick",
  "quickly",
  "robust",
  "scalable",
  "intuitive",
  "user-friendly",
  "easy",
  "simple",
  "seamless",
  "efficient",
  "flexible",
  "secure",
  "reliable",
  "performant",
  "modern",
  "appropriate",
  "reasonable",
  "as needed",
  "etc",
];
export const VAGUE_RE = new RegExp(
  `\\b(?:${VAGUE.map((w) => w.replace(/[-\s]/g, "[-\\s]")).join("|")})\\b`,
  "i",
);
// A number with a unit or a comparison makes a vague word measurable ("fast: under 200 ms").
export const MEASURED =
  /\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds?|minutes?|min|h|hours?|%|kb|mb|gb|requests?|users?|rps|qps|x)\b|[<>≤≥]=?\s*\d/i;
const FR = /\bFR-(\d{3,})\b/g;
export const NEEDS = /\[NEEDS CLARIFICATION(?::[^\]]*)?\]/gi;
const today = () => new Date().toISOString().slice(0, 10);

function writeNew(file, text) {
  if (existsSync(file)) throw new Error(`${file} exists; it is never overwritten`);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text, { flag: "wx" });
  return file;
}
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const stripComments = (md) => md.replace(/<!--[\s\S]*?-->/g, (x) => x.replace(/[^\n]/g, " "));

/** The text under one `## heading` (matched by `re`), up to the next `##`. */
function section(md, re) {
  const lines = stripComments(md).split("\n");
  const at = lines.findIndex(
    (l) => /^##\s/.test(l) && re.test(l.replace(/^##\s+(?:\d+\.\s*)?/, "")),
  );
  if (at < 0) return { text: "", start: -1 };
  let end = lines.findIndex((l, i) => i > at && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  return { text: lines.slice(at + 1, end).join("\n"), start: at + 1 };
}

/**
 * The change folder under intent/: its exact name, or the one name that contains `change`.
 * @param {string} root
 * @param {string} change
 */
export function changeDir(root, change) {
  const base = join(root, INTENT_DIR);
  if (!change) throw new Error("name the change (its folder under intent/)");
  const dirs = existsSync(base)
    ? readdirSync(base, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== "bugs")
        .map((e) => e.name)
    : [];
  if (dirs.includes(change)) return join(base, change);
  const hits = dirs.filter((d) => d.includes(change));
  if (hits.length === 1) return join(base, hits[0]);
  throw new Error(
    hits.length
      ? `"${change}" matches ${hits.length} changes: ${hits.join(", ")}`
      : `no change "${change}" under ${INTENT_DIR}/ (forge sdlc status lists them)`,
  );
}

const titleOf = (md) =>
  md.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? md.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "";

// ── Constitution ────────────────────────────────────────────────────────────

/** Write intent/constitution.md: the rules every change is held to. Never overwrites. */
export function newConstitution(root) {
  return writeNew(
    join(root, INTENT_DIR, CONSTITUTION),
    [
      "# Constitution",
      "",
      "The rules every change is held to. Each rule is one line that starts with MUST, MUST NOT,",
      "SHOULD or SHOULD NOT. `forge sdlc analyze` checks that each plan answers every rule in its",
      '"Constitution check" section. Change a rule by editing this file in a reviewed commit.',
      "",
      "## Principles",
      "",
      "<!-- Examples; replace them with your own:",
      "- MUST ship a test that fails without the change and passes with it.",
      "- MUST NOT add a runtime dependency without a written reason.",
      "- MUST keep personal data out of logs.",
      "- SHOULD keep each change under 400 changed lines.",
      "-->",
      "",
      "## Governance",
      "",
      "<!-- Who may change these rules, and how a rule may be waived for one change (with the reason in its plan). -->",
      "",
    ].join("\n"),
  );
}

/** The MUST and SHOULD rules of a constitution, numbered C1, C2… in order. */
export function parseConstitution(md) {
  const rules = [];
  for (const line of stripComments(md).split("\n")) {
    const m = line.match(/^\s*[-*]\s*(MUST NOT|MUST|SHOULD NOT|SHOULD)\b[\s:]*(.+)$/);
    if (m) rules.push({ id: `C${rules.length + 1}`, level: m[1], text: m[2].trim() });
  }
  return rules;
}

// ── spec.md and plan.md ─────────────────────────────────────────────────────

/** Scaffold spec.md for a change, from its intent. Never overwrites. */
export function newSpec(root, change) {
  const dir = changeDir(root, change);
  const title = titleOf(read(join(dir, "intent.md"))) || basename(dir);
  return writeNew(
    join(dir, "spec.md"),
    [
      `# Spec: ${title}`,
      "",
      "## Requirements",
      "",
      "<!-- One numbered requirement per line, each testable: what is true, for whom, measured how.",
      "Mark anything undecided with [NEEDS CLARIFICATION: the question]. -->",
      "",
      "- **FR-001**: <describe the first requirement>",
      "",
      "## Design",
      "",
      "<!-- How it works: the parts, the data, the interfaces. Link the files it touches. -->",
      "",
      "## Areas of concern",
      "",
      "<!-- Risks, edge cases, security, performance, migration. Each with what you will do about it. -->",
      "",
      "## Clarifications",
      "",
      "<!-- Questions asked and their answers, dated: - 2026-11-29: Q … → A … -->",
      "",
    ].join("\n"),
  );
}

/** Scaffold plan.md for a change, with a constitution check for every rule. Never overwrites. */
export function newPlan(root, change) {
  const dir = changeDir(root, change);
  const title = titleOf(read(join(dir, "spec.md"))).replace(/^Spec:\s*/, "") || basename(dir);
  const rules = parseConstitution(read(join(root, INTENT_DIR, CONSTITUTION)));
  return writeNew(
    join(dir, "plan.md"),
    [
      `# Plan: ${title}`,
      "",
      "## Files that change",
      "",
      "<!-- Each file in backticks, with what changes in it. -->",
      "",
      "## Order of the work",
      "",
      "<!-- Numbered steps. Name the requirement each serves (FR-001) and the files it touches. -->",
      "1. <describe the first step> (FR-001) — `path/to/file`",
      "",
      "## Tests that prove it",
      "",
      "<!-- One test per requirement at least: name it and the FR it proves. -->",
      "- <describe the test> (FR-001)",
      "",
      "## Constitution check",
      "",
      ...(rules.length
        ? rules.map((r) => `- ${r.id} (${r.level} ${r.text}): <pass because …, or waived: reason>`)
        : ["<!-- No constitution yet (forge sdlc constitution). -->"]),
      "",
    ].join("\n"),
  );
}

// ── clarify ─────────────────────────────────────────────────────────────────

/**
 * What is still vague in a change: [NEEDS CLARIFICATION] marks, open questions not answered,
 * and requirement lines that use a vague word with no number to measure it.
 * @param {string} root
 * @param {string} change
 */
export function clarify(root, change) {
  const dir = changeDir(root, change);
  const items = [];
  for (const name of ["intent.md", "spec.md"]) {
    const md = read(join(dir, name));
    stripComments(md)
      .split("\n")
      .forEach((line, i) => {
        for (const m of line.matchAll(NEEDS))
          items.push({ file: name, line: i + 1, kind: "needs-clarification", text: m[0] });
      });
  }
  const open = section(read(join(dir, "intent.md")), /^open questions?\b/i);
  for (const [n, line] of open.text.split("\n").entries())
    if (/^\s*[-*]\s+\S/.test(line) && !/\bnone\b/i.test(line) && !/→|answer(?:ed)?:/i.test(line))
      items.push({
        file: "intent.md",
        line: open.start + n + 1,
        kind: "open-question",
        text: line.trim(),
      });
  const req = section(read(join(dir, "spec.md")), /^requirements?\b/i);
  for (const [n, line] of req.text.split("\n").entries()) {
    const v = line.match(VAGUE_RE);
    if (v && /FR-\d/.test(line) && !MEASURED.test(line))
      items.push({
        file: "spec.md",
        line: req.start + n + 1,
        kind: "vague",
        text: `"${v[0]}" with no measure: ${line.trim()}`,
      });
  }
  return { change: basename(dir), items };
}

// ── tasks.md ────────────────────────────────────────────────────────────────

const filesIn = (s) => [...s.matchAll(/`([^`\s]+\.[A-Za-z0-9]{1,8})`/g)].map((m) => m[1]);
const frsIn = (s) => [...new Set([...s.matchAll(FR)].map((m) => `FR-${m[1]}`))];

/**
 * Derive tasks.md from plan.md: a task per step in "Order of the work" and per test in "Tests that
 * prove it", numbered T001…, each with the requirements and files it names. [P] marks a task that
 * names files and shares none with another task, so it can run in parallel. Never overwrites.
 * @param {string} root
 * @param {string} change
 */
export function tasks(root, change) {
  const dir = changeDir(root, change);
  const plan = read(join(dir, "plan.md"));
  if (!plan) throw new Error(`no plan.md in ${basename(dir)} (forge sdlc plan ${basename(dir)})`);
  const step = (l) => l.match(/^\s*(?:\d+[.)]|[-*])\s+(.+)$/)?.[1]?.trim();
  const list = [];
  for (const [re, kind] of [
    [/^(?:order|steps|sequence)\b/i, "step"],
    [/^(?:tests?|verification)\b/i, "test"],
  ])
    for (const line of section(plan, re).text.split("\n")) {
      const t = step(line);
      if (t) list.push({ kind, text: t, files: filesIn(t), frs: frsIn(t) });
    }
  if (!list.length) throw new Error("plan.md has no steps or tests to turn into tasks");
  const count = new Map();
  for (const t of list) for (const f of new Set(t.files)) count.set(f, (count.get(f) ?? 0) + 1);
  const lines = list.map((t, i) => {
    const id = `T${String(i + 1).padStart(3, "0")}`;
    const parallel = t.files.length && t.files.every((f) => count.get(f) === 1) ? " [P]" : "";
    return `- [ ] ${id}${parallel} ${t.kind === "test" ? "Test: " : ""}${t.text}`;
  });
  const title = titleOf(plan).replace(/^Plan:\s*/, "") || basename(dir);
  const file = writeNew(
    join(dir, "tasks.md"),
    [
      `# Tasks: ${title}`,
      "",
      "<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->",
      "",
      ...lines,
      "",
    ].join("\n"),
  );
  return { file, tasks: lines.length };
}

/** The tasks of a tasks.md: id, done, text, requirements and files. */
export function readTasks(md) {
  return md
    .split("\n")
    .map((l) => l.match(/^\s*[-*]\s+\[( |x|X)\]\s+(T\d{3,})\b(?:\s+\[P\])?\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({
      id: m[2],
      done: m[1] !== " ",
      text: m[3],
      frs: frsIn(m[3]),
      files: filesIn(m[3]),
    }));
}

// ── analyze ─────────────────────────────────────────────────────────────────

/**
 * Hold a change's artifacts against each other and the constitution. CRITICAL: a requirement no
 * task serves, a MUST rule the plan does not answer. HIGH: a requirement no test proves, an
 * unresolved [NEEDS CLARIFICATION]. MEDIUM: a vague requirement, a duplicate requirement id, a
 * SHOULD rule not answered, a task naming an unknown requirement. LOW: a task tied to no requirement.
 * @param {string} root
 * @param {string} change
 */
export function analyze(root, change) {
  const dir = changeDir(root, change);
  const spec = read(join(dir, "spec.md"));
  const plan = read(join(dir, "plan.md"));
  const taskMd = read(join(dir, "tasks.md"));
  /** @type {{severity: "CRITICAL"|"HIGH"|"MEDIUM"|"LOW", kind: string, where: string, message: string}[]} */
  const findings = [];
  const add = (severity, kind, where, message) => findings.push({ severity, kind, where, message });
  if (!spec) add("CRITICAL", "missing", "spec.md", "there is no spec.md");
  if (!plan) add("CRITICAL", "missing", "plan.md", "there is no plan.md");
  // An artifact still holding its template's gaps cannot be analysed for real.
  for (const name of ["spec.md", "plan.md"]) {
    if (!existsSync(join(dir, name))) continue;
    const c = checkArtifact(join(dir, name));
    if (!c.ok)
      add(
        "CRITICAL",
        "unfilled",
        name,
        [
          c.missing.length ? `missing ${c.missing.join(", ")}` : "",
          c.empty.length ? `empty ${c.empty.join(", ")}` : "",
          c.placeholders.length
            ? `${c.placeholders.length} placeholder(s), first at line ${c.placeholders[0].line}`
            : "",
        ]
          .filter(Boolean)
          .join("; "),
      );
  }
  const reqText = section(spec, /^requirements?\b/i).text;
  const defined = [];
  for (const line of reqText.split("\n")) {
    const id = line.match(/^\s*[-*]?\s*\**\s*(FR-\d{3,})\b/)?.[1];
    if (!id) continue;
    if (defined.some((d) => d.id === id))
      add("MEDIUM", "duplicate", "spec.md", `${id} is defined twice`);
    defined.push({ id, line });
    const v = line.match(VAGUE_RE);
    if (v && !MEASURED.test(line))
      add("MEDIUM", "vague", "spec.md", `${id} says "${v[0]}" with no measure`);
  }
  if (spec && !defined.length)
    add("CRITICAL", "no-requirements", "spec.md", "no FR-### requirements are defined");
  for (const m of stripComments(spec).matchAll(NEEDS))
    add("HIGH", "needs-clarification", "spec.md", `unresolved: ${m[0]}`);
  const list = taskMd ? readTasks(taskMd) : [];
  const served = new Set(list.flatMap((t) => t.frs));
  // Without tasks.md, the plan's steps stand in for tasks.
  if (!taskMd)
    for (const id of frsIn(section(plan, /^(?:order|steps|sequence)\b/i).text)) served.add(id);
  const tested = new Set([
    ...frsIn(section(plan, /^(?:tests?|verification)\b/i).text),
    ...list.filter((t) => /^test\b/i.test(t.text)).flatMap((t) => t.frs),
  ]);
  for (const d of defined) {
    if (!served.has(d.id)) add("CRITICAL", "uncovered", "spec.md", `${d.id} has no task`);
    if (!tested.has(d.id)) add("HIGH", "untested", "spec.md", `${d.id} has no test`);
  }
  const known = new Set(defined.map((d) => d.id));
  for (const t of list) {
    for (const id of t.frs)
      if (!known.has(id))
        add(
          "MEDIUM",
          "unknown-requirement",
          "tasks.md",
          `${t.id} names ${id}, which the spec does not define`,
        );
    if (!t.frs.length) add("LOW", "untied", "tasks.md", `${t.id} serves no requirement`);
  }
  const rules = parseConstitution(read(join(root, INTENT_DIR, CONSTITUTION)));
  const check = section(plan, /^constitution\b/i).text;
  for (const r of rules) {
    const line = check.split("\n").find((l) => new RegExp(`\\b${r.id}\\b`).test(l));
    // newPlan copies the rule into the line ("C1 (MUST …):"), so a rule worded "… passes …"
    // would answer itself: only the text after the rule counts as the answer.
    const answer = line
      ?.replace(`(${r.level} ${r.text})`, "")
      .replace(new RegExp(`^.*?\\b${r.id}\\b\\s*(?:\\([^)]*\\))?\\s*:?`), "");
    const answered =
      answer &&
      !/<pass because|<[^>]*>|\bTODO\b/i.test(answer) &&
      /\b(?:pass|passes|waived|n\/a|not applicable)\b/i.test(answer);
    if (!answered)
      add(
        r.level.startsWith("MUST") ? "CRITICAL" : "MEDIUM",
        "constitution",
        "plan.md",
        `${r.id} (${r.level} ${r.text}) is not answered in the constitution check`,
      );
  }
  const order = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  const counts = Object.fromEntries(
    Object.keys(order).map((s) => [s, findings.filter((f) => f.severity === s).length]),
  );
  return {
    change: basename(dir),
    requirements: defined.length,
    tasks: list.length,
    rules: rules.length,
    coverage: defined.length
      ? Math.round((defined.filter((d) => served.has(d.id)).length / defined.length) * 100)
      : 0,
    findings,
    counts,
    ok: counts.CRITICAL === 0,
  };
}

// ── converge ────────────────────────────────────────────────────────────────

/**
 * Bring the task list back in line with the spec and the code. Reports open tasks whose files the
 * diff has not touched yet, and appends a task, under a dated "Converge" heading, for each of:
 * - a file the diff changed that no task names;
 * - a requirement in spec.md that no task serves yet, and an unchecked item in spec.md that no
 *   task mentions;
 * - a requirement that names a file the diff deletes (the spec says one thing, the code another).
 * Deterministic: it reads the files and the diff, and calls no model.
 * @param {string} root
 * @param {string} change
 * @param {{base?: string, write?: boolean}} [o]
 */
export function converge(root, change, { base = "HEAD", write = true } = {}) {
  const dir = changeDir(root, change);
  const file = join(dir, "tasks.md");
  const md = read(file);
  if (!md) throw new Error(`no tasks.md in ${basename(dir)} (forge sdlc tasks ${basename(dir)})`);
  const list = readTasks(md);
  const changed = changedSince(root, base).filter((f) => !f.startsWith(`${INTENT_DIR}/`));
  const named = new Set(list.flatMap((t) => t.files));
  const served = new Set(list.flatMap((t) => t.frs));
  const notStarted = list
    .filter((t) => !t.done && t.files.length && !t.files.some((f) => changed.includes(f)))
    .map((t) => t.id);
  const untracked = changed.filter((f) => !named.has(f));
  const top = git(root, ["rev-parse", "--show-toplevel"]) || root;
  const deleted = new Set(changed.filter((f) => !existsSync(join(top, f))));
  const spec = stripComments(read(join(dir, "spec.md")));
  const uncovered = [];
  const contradicted = [];
  for (const line of section(spec, /^requirements?\b/i).text.split("\n")) {
    const id = line.match(/^\s*[-*]?\s*\**\s*(FR-\d{3,})\b/)?.[1];
    if (!id) continue;
    const text = line.replace(/^\s*[-*]?\s*\**\s*FR-\d{3,}\**\s*:?\s*/, "").trim();
    if (!served.has(id)) uncovered.push({ id, text });
    for (const f of filesIn(line))
      if (
        deleted.has(f) &&
        !list.some((t) => t.text.includes(`Reconcile ${id} `) && t.text.includes(f))
      )
        contradicted.push({ id, file: f });
  }
  const mentioned = (item) => {
    const key = item.toLowerCase().replace(/\s+/g, " ").slice(0, 60);
    return list.some((t) => t.text.toLowerCase().replace(/\s+/g, " ").includes(key));
  };
  const unchecked = [...spec.matchAll(/^\s*[-*]\s+\[ \]\s+(.+)$/gm)]
    .map((m) => m[1].trim())
    .filter((item) => !mentioned(item));
  const lines = [
    ...untracked.map((f) => `Account for the change to \`${f}\` (not in the plan)`),
    ...uncovered.map((r) => `Serve ${r.id}: ${r.text.slice(0, 160)}`),
    ...unchecked.map((item) => `Do the unchecked spec item: ${item.slice(0, 160)}`),
    ...contradicted.map(
      (c) => `Reconcile ${c.id} with the code: it names \`${c.file}\`, which this change deletes`,
    ),
  ];
  let added = 0;
  if (write && lines.length) {
    const last = list.reduce((m, t) => Math.max(m, Number(t.id.slice(1))), 0);
    const tasks = lines.map((l, i) => `- [ ] T${String(last + i + 1).padStart(3, "0")} ${l}`);
    appendFileSync(file, `\n## Converge ${today()}\n\n${tasks.join("\n")}\n`);
    added = tasks.length;
  }
  return {
    change: basename(dir),
    base,
    changed: changed.length,
    notStarted,
    untracked,
    uncovered: uncovered.map((r) => r.id),
    unchecked,
    contradicted,
    added,
  };
}

// ── bug records ─────────────────────────────────────────────────────────────

/** Start a bug record: intent/bugs/<date>-<slug>/bug.md. Never overwrites. */
export function newBug(root, symptom, { date = today() } = {}) {
  const s = String(symptom ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  if (!s) throw new Error("describe the symptom");
  return writeNew(
    join(root, INTENT_DIR, "bugs", `${date}-${slug(s)}`, "bug.md"),
    [
      `# Bug: ${s}`,
      "",
      "## Symptom",
      "",
      `${s}`,
      "",
      "## Reproduction",
      "",
      "<!-- The smallest steps or input that show it, and what happens versus what should. -->",
      "",
      "## Cause",
      "",
      "<!-- The root cause, with the file and line. Not the symptom again. -->",
      "",
      "## Fix",
      "",
      "<!-- What changed and why it removes the cause. -->",
      "",
      "## Verification",
      "",
      "<!-- The test that proves it, run before and after the fix:",
      'test: test/orders.test.js "pages by cursor"',
      "before: FAIL",
      "after: PASS -->",
      "",
    ].join("\n"),
  );
}

/**
 * A bug record's verdict. verified: the cause and fix are written, a test failed before the fix
 * and passes after, and (with `run`) it passes now. partial: something is missing. failed: the
 * test fails now.
 * @param {string} file
 * @param {{run?: string, cwd?: string}} [o]
 */
export function bugVerdict(file, { run, cwd } = {}) {
  const md = read(file);
  if (!md) throw new Error(`no bug record at ${file}`);
  const v = section(md, /^verification\b/i).text;
  const filled = (re) => section(md, re).text.trim().length > 0;
  const missing = [];
  if (!filled(/^reproduction\b/i)) missing.push("reproduction");
  if (!filled(/^cause\b/i)) missing.push("cause");
  if (!filled(/^fix\b/i)) missing.push("fix");
  if (!/^\s*test:\s*\S/im.test(v)) missing.push("the test");
  if (!/^\s*before:\s*FAIL\b/im.test(v)) missing.push("a failing run before the fix");
  if (!/^\s*after:\s*PASS\b/im.test(v)) missing.push("a passing run after the fix");
  let now = null;
  if (run) {
    const [cmd, ...args] = run.trim().split(/\s+/);
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 600_000 });
    now = r.status === 0 ? "pass" : "fail";
  }
  const verdict = now === "fail" ? "failed" : missing.length ? "partial" : "verified";
  return { file, verdict, missing, now };
}

// ── GitHub issues ───────────────────────────────────────────────────────────

/**
 * The open tasks of a change as GitHub issues. Without `create` it only lists what it would file.
 * With it, it runs `gh issue create` for each open task not yet linked and writes the issue
 * number back onto the task line, so a second run files nothing twice.
 * @param {string} root
 * @param {string} change
 * @param {{create?: boolean, gh?: string}} [o]
 */
export function issues(root, change, { create = false, gh = "gh" } = {}) {
  const dir = changeDir(root, change);
  const file = join(dir, "tasks.md");
  let md = read(file);
  if (!md) throw new Error(`no tasks.md in ${basename(dir)}`);
  const open = readTasks(md).filter((t) => !t.done && !/\(#\d+\)\s*$/.test(t.text));
  const planned = open.map((t) => ({
    id: t.id,
    title: `${t.id} ${t.text}`.slice(0, 200),
    body: `Task ${t.id} of \`${INTENT_DIR}/${basename(dir)}\`.\n\n${t.text}\n\nRequirements: ${t.frs.join(", ") || "none"}`,
  }));
  if (!create) return { change: basename(dir), planned, created: [] };
  const created = [];
  for (const p of planned) {
    const url = execFileSync(gh, ["issue", "create", "--title", p.title, "--body", p.body], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    const n = url.match(/\/issues\/(\d+)/)?.[1];
    if (!n) throw new Error(`gh did not return an issue URL for ${p.id}`);
    md = md.replace(new RegExp(`^(\\s*[-*]\\s+\\[ \\]\\s+${p.id}\\b.*?)\\s*$`, "m"), `$1 (#${n})`);
    writeFileSync(file, md);
    created.push({ id: p.id, issue: Number(n), url });
  }
  return { change: basename(dir), planned, created };
}

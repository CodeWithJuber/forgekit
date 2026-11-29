// The skill auditor (src/skill_audit.js, src/cli/skill_audit.js). Fixture skill folders are
// built in a temp dir with sections of known size; every expected number is computed here from
// the fixture text, not read back from the auditor. No network.
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { BRAND } from "../src/brand.js";
import { handleSkillAudit } from "../src/cli/skill_audit.js";
import {
  auditSkills,
  discoverSkills,
  estimateTokens,
  measureSkill,
  parseSkillFile,
  pointerLine,
  standingContext,
} from "../src/skill_audit.js";

// ── fixtures ─────────────────────────────────────────────────────────────────────────

/** Distinct words, so no two filler paragraphs share a shingle. */
const filler = (tag, n) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

const SHARED =
  "Before you change any public function, search the repository for every caller and list them in the plan. Read each call site, note the arguments it passes, and decide whether the new signature keeps working for it. When a caller would break, either keep a compatible wrapper or update the caller in the same change, and add a test that pins the old behaviour so nobody removes the wrapper by accident later.";
// One word changed: still the same paragraph to the auditor (Jaccard well above 0.8).
const SHARED_B = SHARED.replace("list them in the plan", "list them in the notes");
const REPEAT =
  "Ask one clarifying question when the request names no file, no function and no expected result, then wait for the answer before you open anything. A guess at the target costs more than the question does, and the answer usually rules out half of the places you would otherwise have searched by hand.";
const BOILER = "Always run the full test suite before you report the task as done.";

const LONG_DESC = `Handle oversized jobs end to end. Use when the job is large. ${filler("d", 250)}`;
const WF = filler("wf", 1000);
const EX = filler("ex", 700);
const API = filler("api", 500);
const NT = filler("nt", 60);
const OVERSIZED_BODY = `# Oversized

Follow the workflow below; load the rest only when a step needs it.

## Workflow

${WF}

## Examples

${EX}

## API reference

${API}

## Notes

${NT}
`;

const SKILLS = {
  oversized: { description: LONG_DESC, body: OVERSIZED_BODY },
  "dup-a": {
    description:
      "Review a pull request for correctness bugs. Use when the user asks for a code review.",
    body: `# Dup A\n\nReview the diff one file at a time and write down each risk you see.\n\n${SHARED}\n\n${BOILER}\n`,
  },
  "dup-b": {
    description: "Plan a refactor that changes function signatures safely. Use for API changes.",
    body: `# Dup B\n\nSketch the new signature first and agree on it before touching callers.\n\n${SHARED_B}\n\n${BOILER}\n`,
  },
  vague: {
    description: "Helps with stuff.",
    body: `# Vague\n\n${REPEAT}\n\nSome unrelated middle text here.\n\n${REPEAT}\n`,
  },
  "fmt-one": {
    description:
      "Format and lint JavaScript files with Biome. Use when the user asks to format or lint code.",
    body: `# Format one\n\nRun the formatter on the changed files only.\n\n${BOILER}\n`,
  },
  "fmt-two": {
    description:
      "Format and lint JavaScript files with Biome. Use when the user asks to format or lint source.",
    body: "# Format two\n\nRun the linter and fix what it reports.\n",
  },
  lean: {
    description:
      "Write a changelog entry for a merged change. Use when a pull request is ready to merge.",
    body: "# Lean\n\nWrite one entry per change under the right heading. Keep it to what a user notices.\n",
  },
};

const root = mkdtempSync(join(tmpdir(), "forge-skill-audit-"));
const toolsDir = join(root, "global", "tools");
const write = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
for (const [name, s] of Object.entries(SKILLS))
  write(
    join(toolsDir, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${s.description}\n---\n${s.body}`,
  );
const EXISTING_REF = "x".repeat(400); // 100 tokens, and it takes the name a move would want
write(join(toolsDir, "oversized", "references", "examples.md"), EXISTING_REF);
write(join(toolsDir, "lean", "scripts", "run.sh"), "#!/bin/sh\necho run the changelog checks\n");
write(join(toolsDir, "lean", "assets", "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1]));

after(() => rmSync(root, { recursive: true, force: true }));

const discovered = () => discoverSkills([toolsDir]);
const byName = (report) => Object.fromEntries(report.skills.map((s) => [s.name, s]));
const kinds = (s) => s.flags.map((f) => f.kind);
const flagOf = (s, kind) => s.flags.find((f) => f.kind === kind);
const section = (heading, text) => estimateTokens(`## ${heading}\n\n${text}\n`);

/** Every path, size, mtime and byte under a directory: equal before and after = nothing written. */
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isDirectory()) {
        out.push(`${relative(dir, p)}/`);
        walk(p);
      } else
        out.push(
          `${relative(dir, p)} ${st.size} ${st.mtimeMs} ${readFileSync(p).toString("base64")}`,
        );
    }
  };
  walk(dir);
  return out;
}

async function capture(fn) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return lines.join("\n");
}

// ── measuring ────────────────────────────────────────────────────────────────────────

test("tokens are ceil(UTF-8 bytes / 4)", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
  assert.equal(estimateTokens("é"), 1); // 2 bytes
  assert.equal(estimateTokens("日本"), 2); // 6 bytes
});

test("frontmatter: inline, quoted, folded and literal values; CRLF and a BOM; no header at all", () => {
  const folded = parseSkillFile(
    "﻿---\r\nname: fold\r\ndescription: >-\r\n  Use when a value\r\n  spans lines.\r\nmetadata:\r\n  owner: me\r\nlicense: MIT\r\n---\r\n# Body\r\n",
  );
  assert.equal(folded.meta.name, "fold");
  assert.equal(folded.meta.description, "Use when a value spans lines.");
  assert.equal(folded.meta.license, "MIT");
  assert.equal(folded.body, "# Body\n");
  const literal = parseSkillFile("---\ndescription: |\n  line one\n  line two\n---\nbody");
  assert.equal(literal.meta.description, "line one\nline two");
  const quoted = parseSkillFile(
    "---\nname: \"q: colon\"\ndescription: 'it''s quoted'\nother: plain\n  continued\n---\n",
  );
  assert.deepEqual(
    [quoted.meta.name, quoted.meta.description, quoted.meta.other],
    ["q: colon", "it's quoted", "plain continued"],
  );
  assert.deepEqual(parseSkillFile("# Just a body\n"), { meta: {}, body: "# Just a body\n" });
});

test("discovery: every <dir>/<name>/SKILL.md, its frontmatter, body and other files", () => {
  const skills = discovered();
  assert.deepEqual(
    skills.map((s) => s.name),
    Object.keys(SKILLS).sort(),
  );
  const lean = skills.find((s) => s.name === "lean");
  assert.equal(lean.description, SKILLS.lean.description);
  assert.equal(lean.body, SKILLS.lean.body);
  // A text file costs its tokens on demand; a binary one is never read as text.
  assert.deepEqual(
    lean.files.map((f) => [f.path, f.tokens]),
    [
      ["assets/logo.png", 0],
      ["scripts/run.sh", estimateTokens("#!/bin/sh\necho run the changelog checks\n")],
    ],
  );
  // A folder that holds a SKILL.md is itself one skill; a missing dir is no skill.
  assert.deepEqual(
    discoverSkills([join(toolsDir, "lean"), join(root, "missing")]).map((s) => s.name),
    ["lean"],
  );
});

test("discovery counts an installed copy once: a symlinked folder, an identical SKILL.md", (t) => {
  const copies = join(root, "copies");
  cpSync(join(toolsDir, "lean"), join(copies, "lean"), { recursive: true });
  const linked = join(root, "linked");
  mkdirSync(linked, { recursive: true });
  let canLink = true;
  try {
    symlinkSync(join(toolsDir, "vague"), join(linked, "vague"), "junction");
  } catch {
    canLink = false;
  }
  t.after(() => {
    rmSync(copies, { recursive: true, force: true });
    rmSync(linked, { recursive: true, force: true });
  });
  const skills = discoverSkills([toolsDir, copies, linked]);
  assert.equal(skills.length, Object.keys(SKILLS).length);
  assert.deepEqual(skills.find((s) => s.name === "lean").copies, [join(copies, "lean")]);
  if (canLink)
    assert.deepEqual(skills.find((s) => s.name === "vague").copies, [join(linked, "vague")]);
});

test("sections split under a lone title; headings inside code fences are not sections", () => {
  const s = measureSkill(discovered().find((x) => x.name === "oversized"));
  assert.deepEqual(
    s.sections.map((x) => [x.heading, x.level]),
    [
      ["Oversized", 0],
      ["Workflow", 2],
      ["Examples", 2],
      ["API reference", 2],
      ["Notes", 2],
    ],
  );
  assert.deepEqual(
    s.sections.slice(1).map((x) => x.tokens),
    [
      section("Workflow", WF),
      section("Examples", EX),
      section("API reference", API),
      section("Notes", NT),
    ],
  );
  const fenced = measureSkill({
    name: "fenced",
    description: "Run shell steps. Use when a task needs a shell.",
    body: "# T\n\n## A\n\n```sh\n# a comment\n## not a heading\n```\n\n## B\n\ntext\n",
  });
  assert.deepEqual(
    fenced.sections.map((x) => x.heading),
    ["T", "A", "B"],
  );
});

// ── flags and savings ────────────────────────────────────────────────────────────────

test("an oversized body: reference sections move first, core steps last, tiny ones never", () => {
  const skill = discovered().find((x) => x.name === "oversized");
  const r = measureSkill(skill);
  assert.equal(r.bodyTokens, estimateTokens(OVERSIZED_BODY));
  assert.ok(r.bodyTokens > 2500);
  // Default budget: "Examples" alone brings the body under 2,500, though "Workflow" is larger.
  // references/examples.md already exists, so the move takes the next free name.
  const split = flagOf(r, "body-over-budget");
  const exTokens = section("Examples", EX);
  const exPointer = estimateTokens(pointerLine("Examples", "references/examples-2.md"));
  assert.deepEqual(split.moves, [
    {
      heading: "Examples",
      file: "references/examples-2.md",
      tokens: exTokens,
      pointerTokens: exPointer,
    },
  ]);
  assert.equal(split.savingTokens, exTokens - exPointer);
  assert.equal(r.projectedBodyTokens, r.bodyTokens - split.savingTokens);
  assert.ok(r.projectedBodyTokens <= 2500);
  assert.equal(r.referenceTokens, estimateTokens(EXISTING_REF));

  // A tighter budget: both reference sections, then the core workflow; "Notes" (< 100 tokens)
  // is never worth a file of its own.
  const tight = flagOf(measureSkill(skill, { bodyBudget: 1000 }), "body-over-budget");
  assert.deepEqual(
    tight.moves.map((m) => [m.heading, m.file]),
    [
      ["Examples", "references/examples-2.md"],
      ["API reference", "references/api-reference.md"],
      ["Workflow", "references/workflow.md"],
    ],
  );
  assert.equal(
    tight.savingTokens,
    tight.moves.reduce((a, m) => a + m.tokens - m.pointerTokens, 0),
  );
});

test("a description over 1,024 characters: the always-on saving of cutting it to the limit", () => {
  const r = byName(auditSkills(discovered())).oversized;
  const f = flagOf(r, "description-too-long");
  assert.ok(LONG_DESC.length > 1024);
  assert.equal(f.saves, "always-on");
  assert.equal(
    f.savingTokens,
    estimateTokens(`oversized: ${LONG_DESC}`) -
      estimateTokens(`oversized: ${LONG_DESC.slice(0, 1024)}`),
  );
  assert.ok(!kinds(r).includes("description-no-cue"));
});

test("a vague description is flagged for routing; a paragraph repeated inside it keeps one copy", () => {
  const r = byName(auditSkills(discovered())).vague;
  assert.deepEqual(kinds(r), ["description-too-short", "description-no-cue", "repeated-paragraph"]);
  assert.equal(flagOf(r, "description-too-short").savingTokens, 0);
  const repeat = flagOf(r, "repeated-paragraph");
  assert.equal(repeat.savingTokens, estimateTokens(REPEAT));
  assert.equal(r.projectedBodyTokens, r.bodyTokens - estimateTokens(REPEAT));
});

test("a paragraph two skills share: one duplicate pair, one shared reference, a saving in each", () => {
  const report = auditSkills(discovered());
  assert.equal(report.duplicates.length, 1);
  const [d] = report.duplicates;
  assert.deepEqual([d.a, d.b], ["dup-a", "dup-b"]);
  assert.equal(d.tokens, Math.min(estimateTokens(SHARED), estimateTokens(SHARED_B)));
  assert.ok(d.similarity >= 0.8 && d.similarity < 1, `near, not identical: ${d.similarity}`);
  assert.match(d.excerpt, /^Before you change any public function/);
  const s = byName(report);
  for (const [name, text, other] of [
    ["dup-a", SHARED, "dup-b"],
    ["dup-b", SHARED_B, "dup-a"],
  ]) {
    const f = flagOf(s[name], "duplicate-across-skills");
    assert.deepEqual(f.with, [other]);
    assert.equal(f.file, d.file);
    assert.ok(f.pointerTokens > 0 && f.pointerTokens < 30);
    assert.equal(f.savingTokens, estimateTokens(text) - f.pointerTokens);
  }
});

test("a sentence word for word in three skills is boilerplate; in two it is not", () => {
  const report = auditSkills(discovered());
  assert.deepEqual(report.boilerplate, [
    { sentence: BOILER, tokens: estimateTokens(BOILER), skills: ["dup-a", "dup-b", "fmt-one"] },
  ]);
  const s = byName(report);
  for (const name of ["dup-a", "dup-b", "fmt-one"])
    assert.equal(flagOf(s[name], "boilerplate").savingTokens, estimateTokens(BOILER));
  const two = auditSkills(discovered().filter((x) => x.name !== "fmt-one"));
  assert.deepEqual(two.boilerplate, []);
});

test("two near-identical descriptions are a routing ambiguity, flagged on both", () => {
  const report = auditSkills(discovered());
  assert.equal(report.ambiguous.length, 1);
  const [a] = report.ambiguous;
  assert.deepEqual([a.a, a.b], ["fmt-one", "fmt-two"]);
  assert.ok(a.similarity >= 0.6 && a.similarity < 1);
  const s = byName(report);
  assert.equal(flagOf(s["fmt-one"], "ambiguous-description").with, "fmt-two");
  assert.equal(flagOf(s["fmt-two"], "ambiguous-description").with, "fmt-one");
  assert.deepEqual(kinds(s["fmt-two"]), ["ambiguous-description"]);
});

test("a lean skill earns no flags, alone or among the others", () => {
  const skill = discovered().find((x) => x.name === "lean");
  assert.deepEqual(measureSkill(skill).flags, []);
  const r = byName(auditSkills(discovered())).lean;
  assert.deepEqual(r.flags, []);
  assert.equal(r.bodyTokens, r.projectedBodyTokens);
  assert.equal(r.alwaysOnTokens, estimateTokens(`lean: ${SKILLS.lean.description}`));
});

test("totals: always-on across all skills, and the projection if every proposal applied", () => {
  const report = auditSkills(discovered());
  const s = byName(report);
  const alwaysOn = Object.entries(SKILLS).reduce(
    (a, [name, x]) => a + estimateTokens(`${name}: ${x.description}`),
    0,
  );
  const longSaving = flagOf(s.oversized, "description-too-long").savingTokens;
  const dup = (name) => flagOf(s[name], "duplicate-across-skills").savingTokens;
  const perTrigger =
    flagOf(s.oversized, "body-over-budget").savingTokens +
    dup("dup-a") +
    dup("dup-b") +
    3 * estimateTokens(BOILER) +
    estimateTokens(REPEAT);
  const bodies = Object.values(SKILLS).reduce((a, x) => a + estimateTokens(x.body), 0);
  const n = Object.keys(SKILLS).length;
  assert.deepEqual(report.totals, {
    skills: n,
    alwaysOn,
    projectedAlwaysOn: alwaysOn - longSaving,
    alwaysOnSaving: longSaving,
    bodyTokens: bodies,
    avgBodyTokens: Math.round(bodies / n),
    projectedAvgBodyTokens: Math.round((bodies - perTrigger) / n),
    perTriggerSaving: perTrigger,
    referenceTokens:
      estimateTokens(EXISTING_REF) + estimateTokens("#!/bin/sh\necho run the changelog checks\n"),
    overBudget: 1,
  });
  // Proposals are every flag with a saving, largest first.
  const savings = report.proposals.map((p) => p.savingTokens);
  assert.deepEqual(
    savings,
    [...savings].sort((a, b) => b - a),
  );
  assert.equal(report.proposals[0].kind, "body-over-budget");
  assert.ok(report.proposals.every((p) => p.savingTokens > 0));
});

// ── the command ──────────────────────────────────────────────────────────────────────

test("forge skill-audit: --json is the full report, the table names every skill, nothing is written", async (t) => {
  const before = snapshot(root);
  const cwd = process.cwd();
  // ~/.claude/skills is a default folder too; a symlinked install there is the same skill.
  const userSkills = join(homedir(), ".claude", "skills");
  mkdirSync(userSkills, { recursive: true });
  let linked = true;
  try {
    symlinkSync(join(toolsDir, "lean"), join(userSkills, "lean"), "junction");
  } catch {
    linked = false;
  }
  t.after(() => {
    process.chdir(cwd);
    rmSync(join(homedir(), ".claude"), { recursive: true, force: true });
  });
  process.chdir(root);

  const json = JSON.parse(await capture(() => handleSkillAudit(["skill-audit", "--json"])));
  // The default folder is read from the working directory, which the OS reports by its real
  // path (macOS: /var → /private/var), so compare against cwd, not the tmpdir spelling.
  assert.deepEqual(json.dirs.sort(), [join(process.cwd(), "global", "tools"), userSkills].sort());
  const expected = auditSkills(discovered());
  assert.deepEqual(json.totals, expected.totals);
  assert.deepEqual(json.duplicates, expected.duplicates);
  assert.equal(json.skills.length, Object.keys(SKILLS).length);
  if (linked) assert.deepEqual(byName(json).lean.copies, [join(userSkills, "lean")]);

  const text = await capture(() => handleSkillAudit(["skill-audit", toolsDir]));
  for (const name of Object.keys(SKILLS)) assert.match(text, new RegExp(`^  ${name} `, "m"));
  assert.match(text, /top proposals \(advisory: nothing was changed\)/);
  assert.match(text, /routing/);
  assert.match(text, /7 skills · always-on ~/);

  const tight = JSON.parse(
    await capture(() =>
      handleSkillAudit(["skill-audit", toolsDir, "--body-budget", "1000", "--json"]),
    ),
  );
  assert.equal(tight.options.bodyBudget, 1000);
  assert.equal(flagOf(byName(tight).oversized, "body-over-budget").moves.length, 3);

  await assert.rejects(
    () => handleSkillAudit(["skill-audit", "--body-budget", "lots"]),
    /--body-budget must be a whole number from 1/,
  );
  await assert.rejects(
    () => handleSkillAudit(["skill-audit", join(root, "nope")]),
    /no such directory/,
  );
  assert.deepEqual(snapshot(root), before, "the audit wrote nothing");
  assert.ok(!existsSync(join(root, `.${BRAND.cli}`)));
});

test("the real global/tools: a report for every SKILL.md, without throwing", () => {
  const dir = join(BRAND.root, "global", "tools");
  const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, "SKILL.md")));
  const report = auditSkills(discoverSkills([dir]));
  assert.equal(report.skills.length, names.length);
  for (const s of report.skills) {
    assert.ok(s.name, "every skill has a name");
    assert.ok(Number.isInteger(s.bodyTokens) && s.bodyTokens > 0, s.name);
    assert.ok(s.descriptionTokens > 0, s.name);
    assert.ok(Array.isArray(s.flags), s.name);
  }
  assert.ok(report.totals.alwaysOn > 0);
  assert.ok(report.totals.projectedAlwaysOn <= report.totals.alwaysOn);
});

test("standingContext: the instruction files each host loads every session, imports followed once", () => {
  const repo = mkdtempSync(join(tmpdir(), "forge-standing-"));
  const home = mkdtempSync(join(tmpdir(), "forge-standing-home-"));
  const put = (base, rel, text) => {
    mkdirSync(dirname(join(base, rel)), { recursive: true });
    writeFileSync(join(base, rel), text);
  };
  put(repo, "CLAUDE.md", "Rules.\nSee @docs/extra.md and `@not/imported.md`.\n");
  put(repo, "docs/extra.md", "Extra, which loops back to @../CLAUDE.md.\n");
  put(repo, "not/imported.md", "x".repeat(400));
  put(repo, ".claude/rules/always.md", "Always loaded.\n");
  put(repo, ".claude/rules/scoped.md", "---\npaths: src/**\n---\nOnly near src.\n");
  put(repo, "AGENTS.md", "y".repeat(40));
  put(repo, ".cursor/rules/on.mdc", "---\nalwaysApply: true\n---\nOn.\n");
  put(repo, ".cursor/rules/off.mdc", "---\nalwaysApply: false\n---\nOff.\n");
  put(home, ".claude/CLAUDE.md", "Mine.\n");

  const hosts = Object.fromEntries(standingContext({ root: repo, home }).map((h) => [h.host, h]));
  assert.deepEqual(Object.keys(hosts).sort(), ["Claude Code", "Codex", "Cursor"]);
  const claude = hosts["Claude Code"].files.map((f) => relative(repo, f.path));
  assert.deepEqual(claude, [
    "CLAUDE.md",
    join("docs", "extra.md"),
    relative(repo, join(home, ".claude", "CLAUDE.md")),
    join(".claude", "rules", "always.md"),
  ]);
  assert.equal(hosts["Claude Code"].files[1].via, join(repo, "CLAUDE.md"), "the importer is named");
  assert.equal(
    hosts["Claude Code"].tokens,
    hosts["Claude Code"].files.reduce((a, f) => a + f.tokens, 0),
  );
  assert.equal(hosts.Codex.tokens, 10);
  assert.deepEqual(
    hosts.Cursor.files.map((f) => relative(repo, f.path)),
    [join(".cursor", "rules", "on.mdc")],
  );
  rmSync(repo, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

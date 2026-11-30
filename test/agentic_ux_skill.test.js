// The agentic-ux skill (global/tools/agentic-ux): FR-001 to FR-003, FR-018 and FR-019 of
// intent/2026-11-30-agentic-ux-practices/spec.md. Links both ways, the size limits, a source on
// every paragraph that states a percentage, the matrix against src/method_ux.js, every CLI
// command it names, and one anchor phrase per principle of the fifth report ([DOCX]) in the
// reference file the spec names for it. Reads the skill folder and the registry only; no network.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";
import { BRAND } from "../src/brand.js";
import { COMMANDS } from "../src/commands.js";
import { AUTONOMY_MATRIX, CONSEQUENCES, REVERSIBILITY } from "../src/method_ux.js";
import { parseSkillFile } from "../src/skill_audit.js";

const NAME = "agentic-ux";
const DIR = join(BRAND.root, "global", "tools", NAME);
// FR-002: the ten reference files, each named in SKILL.md.
const REFS = [
  "control-loop.md",
  "authority.md",
  "oversight.md",
  "stop-recovery.md",
  "handoff.md",
  "memory.md",
  "measurement.md",
  "ax-mcp.md",
  "anti-patterns.md",
  "sources.md",
].map((f) => `references/${f}`);
// FR-001 and FR-019: the spec's limits.
const BODY_MAX_LINES = 120;
const DESCRIPTION_MAX_CHARS = 599;

// A Windows checkout can turn LF into CRLF; every pattern below expects LF.
const read = (rel) => readFileSync(join(DIR, rel), "utf8").replace(/\r\n/g, "\n");
const skillFiles = () => ["SKILL.md", ...REFS];

/** Markdown without fenced code blocks. */
const unfenced = (md) => md.replace(/```[\s\S]*?```/g, "");

/** Relative link targets (external URLs and same-file anchors left out); code is skipped. */
function relativeLinks(md) {
  const out = [];
  for (const m of unfenced(md)
    .replace(/`[^`\n]*`/g, "")
    .matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const href = m[1].split("#")[0];
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    out.push(href);
  }
  return out;
}

/** Links in `files` (paths relative to `base`) whose target does not exist. */
function danglingLinks(base, files, readFile) {
  const missing = [];
  for (const rel of files)
    for (const href of relativeLinks(readFile(rel))) {
      const target = normalize(join(dirname(rel), href));
      if (!existsSync(join(base, target))) missing.push(`${rel} -> ${href}`);
    }
  return missing;
}

/** The units FR-019 judges: each blank-line separated paragraph (wrapped lines joined) and,
 *  inside a table, each row on its own, so a source in one row never covers another. */
function units(md) {
  const out = [];
  for (const block of unfenced(md).split(/\n[ \t]*\n/)) {
    const prose = [];
    for (const line of block.split("\n")) {
      if (/^\s*\|/.test(line)) {
        if (!/^\s*\|[\s:|-]*$/.test(line)) out.push(line.trim());
      } else prose.push(line);
    }
    const text = prose.join(" ").replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  return out;
}

// A number followed by "%" or "per cent"; "percentile", "percentage" and "a percent bar" state
// no percentage.
const PERCENT = /\d\s?(?:%|per ?cent\b)/i;
// A source: a report tag, a URL, or an arXiv id.
const SOURCED = /\[(?:DEC|SAFE|HTML|DEEP|DOCX)\]|\bhttps?:\/\/\S+|\barXiv[\s:]*\d{4}\.\d{4,5}/i;

/** Units of `md` that state a percentage and carry no source. */
const unsourcedPercentages = (md) => units(md).filter((u) => PERCENT.test(u) && !SOURCED.test(u));

/** Text a reader would type: inline code spans and fenced blocks. */
function codeText(md) {
  const fenced = [...md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  const inline = [...unfenced(md).matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  return [...fenced, ...inline];
}

/** Every `<cli> <command> [<subcommand>]` written as code: [{command, sub}]. */
function namedCommands(md) {
  const re = new RegExp(
    `(?:^|[\\s(|;&])${BRAND.cli}[ \\t]+([a-z][a-z0-9-]*)(?:[ \\t]+([a-z][a-z0-9-]*))?`,
    "g",
  );
  const out = [];
  for (const code of codeText(md))
    for (const m of code.matchAll(re)) out.push({ command: m[1], sub: m[2] ?? null });
  return out;
}

/** Commands not in COMMANDS, and subcommands absent from that command's own help entry. */
function unknownCommands(named) {
  const problems = [];
  for (const { command, sub } of named) {
    if (!Object.hasOwn(COMMANDS, command)) {
      problems.push(`${BRAND.cli} ${command}: no such command`);
      continue;
    }
    if (sub && !JSON.stringify(COMMANDS[command]).includes(sub))
      problems.push(`${BRAND.cli} ${command} ${sub}: "${sub}" is not in its help`);
  }
  return problems;
}

/** The autonomy matrix as a Markdown table: { consequence: [four cells] }. */
function matrixOf(md) {
  const rows = {};
  for (const line of md.split("\n")) {
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length === 5 && CONSEQUENCES.includes(cells[0])) rows[cells[0]] = cells.slice(1);
  }
  return rows;
}

/** The anchors a file lacks: each a [label, pattern] pair, matched on whitespace-joined text. */
function missingAnchors(rel, anchors) {
  const text = read(rel).replace(/\s+/g, " ");
  return anchors.filter(([, re]) => !re.test(text)).map(([label]) => `${rel}: ${label}`);
}

test("frontmatter and size: name, a routable description under 600 characters, body at most 120 lines", () => {
  const { meta, body } = parseSkillFile(read("SKILL.md"));
  assert.equal(meta.name, NAME);
  assert.equal(typeof meta.description, "string");
  assert.ok(
    meta.description.length <= DESCRIPTION_MAX_CHARS,
    `description is ${meta.description.length} characters`,
  );
  assert.match(meta.description, /\bUse when\b/);
  for (const cue of [/approval/i, /stop/i, /undo/i, /handoff/i, /memory/i, /metrics/i])
    assert.match(meta.description, cue);
  const lines = body.replace(/\n+$/, "").split("\n").length;
  assert.ok(lines <= BODY_MAX_LINES, `body is ${lines} lines`);
});

test("references: all ten present and not empty, each linked from SKILL.md, none dangling", () => {
  const links = relativeLinks(read("SKILL.md")).map((h) => normalize(h));
  for (const ref of REFS) {
    assert.ok(existsSync(join(DIR, ref)), `${ref} exists`);
    assert.ok(read(ref).trim().length > 0, `${ref} is not empty`);
  }
  // Every file in references/ is named in SKILL.md, and SKILL.md names no file that is absent.
  for (const f of readdirSync(join(DIR, "references")))
    assert.ok(links.includes(normalize(`references/${f}`)), `references/${f} is linked`);
  assert.deepEqual(
    readdirSync(join(DIR, "references"))
      .map((f) => `references/${f}`)
      .sort(),
    [...REFS].sort(),
  );
  assert.deepEqual(danglingLinks(DIR, skillFiles(), read), []);
});

test("SKILL.md body: the control loop in order, the matrix as in src/method_ux.js, the P0 list, the check table", () => {
  const md = read("SKILL.md");
  const stages = [/1 Align/, /2 Authorize/, /3 Preview/, /4 Act/, /5 Verify/, /6 Close/];
  const at = stages.map((re) => md.search(re));
  assert.ok(
    at.every((i) => i >= 0),
    `every stage is present: ${at}`,
  );
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
    "the stages are in order",
  );
  assert.match(md, /Human authority/);
  assert.match(md, /Recover/);

  // One matrix, three surfaces: the skill, its authority reference and the gate agree.
  const gate = Object.fromEntries(
    CONSEQUENCES.map((c) => [c, REVERSIBILITY.map((r) => AUTONOMY_MATRIX[c][r])]),
  );
  assert.deepEqual(matrixOf(md), gate, "SKILL.md matrix");
  assert.deepEqual(matrixOf(read("references/authority.md")), gate, "authority.md matrix");

  const p0 = /^## P0[^\n]*\n([\s\S]*?)(?=^## )/m.exec(md)?.[1] ?? "";
  assert.equal((p0.match(/^\d+\. /gm) ?? []).length, 10, "ten P0 items");
  for (const cmd of [
    `${BRAND.cli} method check ux`,
    `${BRAND.cli} harness ux`,
    `${BRAND.cli} harness revert`,
    `${BRAND.cli} harness controls`,
    "FORGE_RECALL=0",
  ])
    assert.ok(md.includes(cmd), `names ${cmd}`);
});

test("FR-003: every paragraph or table row in references/ that states a percentage names its source", () => {
  const problems = REFS.flatMap((rel) =>
    unsourcedPercentages(read(rel)).map((u) => `${rel}: ${u.slice(0, 120)}`),
  );
  assert.deepEqual(problems, []);
  // The CMU taxonomy is cited by its arXiv id and its modes are not invented.
  const stop = read("references/stop-recovery.md").replace(/\s+/g, " ");
  assert.match(stop, /arXiv 2611\.00291/);
  assert.match(stop, /does not reproduce it/);
});

test("the percentage rule is not vacuous: unsourced paragraphs and rows are caught, sourced ones pass", () => {
  const md = [
    "A rate of 5% is bad.",
    "",
    "Wrapped over",
    "two lines, 12 per cent, [DOCX].",
    "",
    "| metric | value |",
    "| --- | --- |",
    "| reversion | above 5% |",
    "| acceptance | 85% ([SAFE] §8) |",
    "",
    "Read at https://example.com/x: 40%.",
    "",
    "Delegation study (arXiv:2607.18257): 3.2%.",
    "",
    "The 99.9th percentile, no universal percentage, a fake percent bar.",
    "",
    "```",
    "50% inside a fence is code",
    "```",
  ].join("\n");
  assert.deepEqual(unsourcedPercentages(md), ["A rate of 5% is bad.", "| reversion | above 5% |"]);
  assert.deepEqual(unsourcedPercentages(""), []);
  assert.deepEqual(units("| a |\n| --- |\n| b |"), ["| a |", "| b |"]);
});

test("every CLI command the skill names exists, with its subcommand in that command's help", () => {
  const named = skillFiles().flatMap((rel) => namedCommands(read(rel)));
  assert.deepEqual(unknownCommands(named), []);
  // Prototype keys and invented commands are caught, so the check is not vacuous.
  assert.deepEqual(
    unknownCommands([
      { command: "__proto__", sub: null },
      { command: "harness", sub: "frobnicate" },
    ]),
    [
      `${BRAND.cli} __proto__: no such command`,
      `${BRAND.cli} harness frobnicate: "frobnicate" is not in its help`,
    ],
  );
});

// FR-018: one anchor phrase per principle of the fifth report, in the file the spec names.
const DOCX_ANCHORS = {
  "references/authority.md": [
    ["progressive authorization", /progressive authori[sz]ation/i],
    ["read / draft / execute", /\bread\b[^.]{0,20}\bdraft\b[^.]{0,20}\bexecute\b/i],
    ["tier: manual / advisory", /Manual \/ advisory/i],
    ["tier: supervised co-planning", /Supervised co-planning/i],
    ["tier: bounded autonomy", /Bounded autonomy/i],
    ["tier: full / ambient", /Full \/ ambient/i],
    ["Nielsen's three styles", /Turn-taking[\s\S]{0,40}Task agents[\s\S]{0,40}Always-on/i],
    ["web.dev's three exposures", /background[\s\S]{0,20}constrained[\s\S]{0,20}open-ended/i],
    ["social prominence", /social prominence/i],
    [
      "roundtable / peripheral / breakout",
      /Roundtable[\s\S]{0,200}Peripheral[\s\S]{0,200}Breakout/,
    ],
    ["delegation regret", /delegation regret/i],
    ["the delegation-regret study", /arXiv 2607\.18257/],
    ["the social-prominence study", /arXiv 2602\.14407/],
  ],
  "references/control-loop.md": [
    ["co-planning", /co-planning/i],
    ["3–7 outcome steps", /3[–-]7 (?:outcome )?steps/],
    ["domain terms", /domain (?:terms|outcomes)/i],
    ["intention queue", /intention queue/i],
  ],
  "references/oversight.md": [
    ["automation bias", /automation bias/i],
    ["alert fatigue", /alert fatigue/i],
    ["selective uncertainty", /selective uncertainty/i],
    ["targeted transparency", /targeted transparency/i],
    ["policy plane", /policy plane/i],
    ["who changed which rule, when, why", /who changed[^.]{0,40}when[^.]{0,20}why/i],
    ["sycophancy", /sycophancy/i],
    ["endless helpful loops", /endless "helpful" loops/i],
    ["sneaking", /\bsneaking\b/i],
    ["exact executable parameters", /exact executable parameters/i],
  ],
  "references/stop-recovery.md": [
    ["human-on-the-loop", /human-on-the-loop/i],
    ["interrupt ends queued server-side actions", /queued server-side actions/i],
    ["conflict detection", /conflict detection/i],
    ["notify only on exceptions", /only on (?:meaningful )?exceptions/i],
    ["completion receipt", /completion receipt/i],
    ["cost before an expensive run", /cost[^.]{0,60}before/i],
    ["dead-end limit block", /dead-end limit/i],
    ["degraded fallback mode", /degraded[^.]{0,30}(?:fallback|mode)/i],
    ["three-tier reversibility", /three-tier reversibility/i],
    ["precision rollback", /precision rollback/i],
    ["delayed undo window", /delayed undo window/i],
    ["compensating workflow", /compensating workflow/i],
    ["state drift", /state drift/i],
    ["AgentRewind", /AgentRewind[\s\S]{0,80}arXiv 2608\.14380/],
    ["aligned checkpoints", /aligned checkpoints?/i],
    ["rollback drills", /rollback drills?/i],
    ["chaos tests", /chaos test/i],
    ["names the failed step", /failed step/i],
    ["non-events vs executed errors", /non-events?/i],
    ["cognitive debt", /cognitive debt/i],
    ["provenance attribution", /provenance attribution/i],
    ["risk-ranked review", /risk-ranked review/i],
    ["learning prompts", /learning prompts/i],
    ["the cognitive-debt study", /arXiv 2611\.34377/],
  ],
  "references/handoff.md": [
    ["escalate early", /escalate early/i],
    ["capability or ambiguity limits", /capability (?:or|and) ambiguity/i],
    ["before emotional friction", /emotional/i],
    ["the Alibaba field experiment", /Alibaba[\s\S]{0,200}arXiv 2605\.14830/],
  ],
  "references/ax-mcp.md": [
    ["Rule of Two", /Rule of Two/],
    [
      "untrusted input, sensitive data, external state change",
      /untrusted input[^.]{0,40}sensitive data[^.]{0,40}external state change/i,
    ],
    ["a prompt can be argued with", /a prompt can be argued with, a permission cannot/i],
    ["assistive-technology independence", /assistive-technology independence/i],
    ["the accessibility study", /arXiv 2609\.17959/],
  ],
  "references/memory.md": [
    ["four scopes", /four scopes/i],
    [
      "session / project / personal / shared",
      /session[\s\S]{0,200}project[\s\S]{0,200}personal[\s\S]{0,200}shared organi[sz]ational/i,
    ],
    ["never promoted silently", /never (?:silently )?promote|never promoted silently/i],
    ["six-question memory contract", /six[- ]question/i],
    ["declared vs inferred", /declared[^.]{0,60}inferred/i],
    ["gated writes from untrusted sources", /gate[ds]?[^.]{0,40}writes?[^.]{0,40}untrusted/i],
    ["turn-level off-the-record", /turn-level off-the-record/i],
    ["pause vs wipe", /\bwipe\b/i],
  ],
  "references/measurement.md": [
    ["approval-to-execution ratio", /approval-to-execution ratio/i],
    ["human correction rate", /human correction rate/i],
    ["rollback frequency", /rollback (?:\/ undo )?frequency/i],
    ["blocked-task rate", /blocked-task rate/i],
    ["delegation regret", /delegation regret/i],
    ["post-completion confidence", /post-completion (?:user )?confidence/i],
    [
      "early-technical to late-emotional escalation ratio",
      /early[- ]technical[\s\S]{0,40}late[- ]emotional/i,
    ],
    ["injected failures", /injected failures/i],
    ["engagement metrics mislead", /engagement metrics/i],
    ["encoding loop", /encoding loop/i],
    ["UX distress signals", /distress signals/i],
    ["NN/g intent-first workflow", /intent-first/i],
  ],
  "references/sources.md": [
    ["the [DOCX] tag", /\[DOCX\]/],
    ["the fifth report's title", /Best Practices for Agentic UX as of December 2026/],
  ],
};

for (const [rel, anchors] of Object.entries(DOCX_ANCHORS))
  test(`FR-018: ${rel} carries the fifth report's principles`, () => {
    assert.deepEqual(missingAnchors(rel, anchors), []);
  });

test("FR-018: the fifth report is cited as [DOCX] wherever its principles land", () => {
  const without = Object.keys(DOCX_ANCHORS).filter((rel) => !read(rel).includes("[DOCX]"));
  assert.deepEqual(without, []);
});

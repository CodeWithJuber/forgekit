// forge aios: the final checks of an AI operating-system guide, run by code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkGuide } from "../src/aios.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");
const TEMPLATE = join(
  here,
  "..",
  "global",
  "tools",
  "ai-os-designer",
  "references",
  "blueprint-template.md",
);
const NAMES = [
  "Research Scout",
  "Draft Writer",
  "Quality Checker",
  "Publisher",
  "Analyst",
  "Archivist",
];

/** A guide with `agents` blueprints; options remove one thing at a time. */
function guide({
  agents = 3,
  drop = "",
  approval = true,
  days = 7,
  notInFlow = "",
  extra = "",
} = {}) {
  const names = NAMES.slice(0, agents);
  const blueprint = (n, i) =>
    [
      `### Agent ${i + 1}: ${n}`,
      `- **Purpose:** ${n} owns one step of the content pipeline.`,
      "- **System prompt:** You are a careful specialist. Follow the brief exactly.",
      "- **Responsibilities:** Do the step, record what was done.",
      "- **Inputs:** The brief and the previous step's file.",
      "- **Outputs:** One markdown file in the shared folder.",
      "- **Tools:** Web search, the shared folder.",
      "- **Success criteria:** Nine in ten outputs need no rework.",
      "- **Guardrails:** Stops and asks when a source is missing.",
    ]
      .filter((l) => !(drop && i === 0 && l.startsWith(`- **${drop}`)))
      .join("\n");
  const plan = Array.from(
    { length: days },
    (_, d) => `- **Day ${d + 1}:** one step of the rollout.`,
  );
  return `# AI operating system: weekly newsletter

## 1. Executive summary
Three agents produce the weekly newsletter; the founder keeps the final say.

## 2. Recommended AI operating system
The smallest team that covers research, drafting and checking.

## 3. Agent-by-agent blueprints
${names.map(blueprint).join("\n\n")}

## 4. Workflow diagram
${names.filter((n) => n !== notInFlow).join(" → ")}${approval ? "\nThe founder approves every issue before it is sent." : ""}

## 5. Prompt templates
One prompt per agent, kept in prompts/.

## 6. Tools & stack
A shared folder, a search tool, the email service.

## 7. 7-day implementation plan
${plan.join("\n")}

## 8. Common mistakes to avoid
Too many agents; vague handoffs.

## 9. Final recommendations
Log every run and keep an evaluation set of ten past issues.
${extra}`;
}

function check(text) {
  const f = join(mkdtempSync(join(tmpdir(), "forge-aios-")), "guide.md");
  writeFileSync(f, text);
  return checkGuide(f);
}

test("a complete guide passes every check", () => {
  const r = check(guide());
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.sections.length, 9);
  assert.deepEqual(
    r.agents.map((a) => a.name),
    ["Research Scout", "Draft Writer", "Quality Checker"],
  );
});

test("each gap fails with its reason", () => {
  const cases = [
    [{ agents: 2 }, /2 agent blueprint\(s\): keep the team to 3–5 agents/],
    [{ agents: 6 }, /6 agent blueprint\(s\)/],
    [{ drop: "Success criteria" }, /agent "Research Scout" lacks: success criteria/],
    [{ drop: "System prompt" }, /lacks: system prompt/],
    [{ approval: false }, /no human approval point is named/],
    [{ days: 5 }, /the 7-day plan does not cover day 6, 7/],
    [{ notInFlow: "Draft Writer" }, /agent "Draft Writer" does not appear in the workflow/],
    [{ extra: "Use [insert tool name] for email." }, /1 line\(s\) with placeholder text/],
  ];
  for (const [opts, want] of cases) {
    const r = check(guide(opts));
    assert.equal(r.ok, false, JSON.stringify(opts));
    assert.ok(
      r.problems.some((p) => want.test(p)),
      `${JSON.stringify(opts)}: ${r.problems.join("; ")}`,
    );
  }
  const noPlan = check(guide().replace(/## 7\. 7-day implementation plan[\s\S]*?(?=## 8)/, ""));
  assert.ok(noPlan.problems.includes("missing section: 7-day implementation plan"));
});

test("the shipped template fails until it is filled in", () => {
  const r = checkGuide(TEMPLATE);
  assert.equal(r.ok, false);
  assert.equal(r.sections.length, 9, "the template has all nine sections");
  assert.ok(r.placeholders.length > 10);
});

test("forge aios check through the CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-aios-"));
  writeFileSync(join(dir, "ok.md"), guide());
  writeFileSync(join(dir, "bad.md"), guide({ agents: 2 }));
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "aios", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(cli("check", "ok.md").status, 0);
  const bad = cli("check", "bad.md", "--json");
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).ok, false);
  assert.match(cli("check").stderr, /takes one guide file/);
  assert.match(cli("lint", "ok.md").stderr, /unknown subcommand lint/);
  assert.match(cli("check", "missing.md").stderr, /ENOENT|no such file/);
});

test("review fixes: day ranges, generic agent names, headings in code, line numbers after comments", () => {
  const ranges = guide().replace(
    /## 7\. 7-day implementation plan[\s\S]*?(?=## 8)/,
    "## 7. 7-day implementation plan\n- **Days 1–2:** set up.\n- **Day 3 to 5:** pilot.\n- **Days 6-7:** review.\n\n",
  );
  assert.deepEqual(check(ranges).problems, []);

  const generic = guide()
    .replace(/Quality Checker/g, "Support Agent")
    .replace(
      "Research Scout → Draft Writer → Support Agent",
      "Research Scout → Draft Writer, then the agent sends it",
    );
  assert.ok(
    check(generic).problems.some((p) => /"Support Agent" does not appear in the workflow/.test(p)),
  );

  const fenced = guide().replace(
    "- **System prompt:** You are a careful specialist. Follow the brief exactly.",
    "- **System prompt:**\n```\n## Role\nYou are careful.\n### Task\nFollow the brief.\n```",
  );
  const f = check(fenced);
  assert.deepEqual([f.problems, f.agents.length], [[], 3]);

  const commented = guide({ extra: "<!--\na note\nover lines\n-->\nUse [insert tool name] here." });
  const line = commented.split("\n").findIndex((l) => l.includes("[insert tool name]")) + 1;
  assert.equal(check(commented).placeholders[0].line, line);
});

test("the worked example guides pass every check", () => {
  for (const name of ["example-research-desk.md", "example-support-desk.md"]) {
    const r = checkGuide(join(dirname(TEMPLATE), name));
    assert.deepEqual(r.problems, [], name);
    assert.equal(r.ok, true, name);
  }
});

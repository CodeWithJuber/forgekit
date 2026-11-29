// forge CLI — `forge skill-audit`: what each skill costs to carry (src/skill_audit.js). Advisory:
// it reads the skill folders and prints proposals; it never rewrites a skill.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { BRAND, heading, paint, table } from "./shared.js";

const out = (x) => console.log(JSON.stringify(x, null, 2));
const n = (x) => Math.round(x).toLocaleString("en-US");

/** Short flag names for the table; --json keeps the full kinds. */
const SHORT = {
  "description-too-long": "desc-long",
  "description-too-short": "vague",
  "description-no-cue": "no-cue",
  "ambiguous-description": "ambiguous",
  "repeated-paragraph": "repeat",
  "duplicate-across-skills": "duplicate",
  boilerplate: "boilerplate",
  "body-over-budget": "over-budget",
};

/** Where skills live by default: this repo's tools, its project skills, the user's skills. */
export function defaultSkillDirs(root = process.cwd(), home = homedir()) {
  return [
    join(root, "global", "tools"),
    join(root, ".claude", "skills"),
    join(home, ".claude", "skills"),
  ].filter((d) => existsSync(d));
}

/** A path as a person reads it: relative inside the working tree, ~ under home. */
function shown(p, root = process.cwd(), home = homedir()) {
  const rel = relative(root, p);
  if (!rel.startsWith("..") && !isAbsolute(rel)) return rel || ".";
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

/** The flags as checked by the command's help entry, or read directly before it has one. */
async function readArgs(argv) {
  const { checkArgs } = await import("./args.js");
  const parsed = checkArgs("skill-audit", argv);
  if (parsed) return parsed;
  return parseArgs({
    args: argv.slice(1),
    options: {
      "body-budget": { type: "string" },
      json: { type: "boolean" },
      verbose: { type: "boolean" },
    },
    strict: true,
    allowPositionals: true,
  });
}

function render(report) {
  const { skills, totals, proposals } = report;
  const budget = report.options.bodyBudget;
  heading(`${BRAND.brand} skill-audit — what each skill costs to carry\n`);
  if (!skills.length) {
    console.log(
      `No SKILL.md found in ${report.dirs.map((d) => shown(d)).join(", ") || "the default skill folders"}.`,
    );
    return;
  }
  const rows = [["skill", "always-on", "body", "refs", "flags"].map((h) => paint(h, "dim"))];
  const byWeight = [...skills].sort(
    (a, b) => b.bodyTokens - a.bodyTokens || (a.name < b.name ? -1 : 1),
  );
  for (const s of byWeight)
    rows.push([
      s.name,
      n(s.alwaysOnTokens),
      s.bodyTokens > budget ? paint(n(s.bodyTokens), "warn") : n(s.bodyTokens),
      n(s.referenceTokens),
      s.flags.map((f) => SHORT[f.kind] ?? f.kind).join(", ") || paint("-", "dim"),
    ]);
  console.log(table(rows));

  const top = proposals.slice(0, 5);
  if (top.length) {
    console.log(`\n  top proposals (advisory: nothing was changed)`);
    for (const p of top)
      console.log(
        `  ${paint(`~${n(p.savingTokens)}`, "accent")} ${p.saves === "always-on" ? "a turn" : "a trigger"}  ${p.skill}: ${p.detail}`,
      );
    if (proposals.length > top.length)
      console.log(paint(`  +${proposals.length - top.length} more in --json`, "dim"));
  }

  const routing = skills.flatMap((s) =>
    s.flags.filter((f) => f.saves === "routing").map((f) => `${s.name}: ${f.detail}`),
  );
  if (routing.length) {
    console.log(`\n  routing`);
    for (const line of routing.slice(0, 8)) console.log(`  ${paint("!", "warn")} ${line}`);
    if (routing.length > 8) console.log(paint(`  +${routing.length - 8} more in --json`, "dim"));
  }

  console.log(
    `\n  ${totals.skills} skill${totals.skills === 1 ? "" : "s"} · always-on ~${n(totals.alwaysOn)} tokens a turn` +
      (totals.alwaysOnSaving ? ` (→ ~${n(totals.projectedAlwaysOn)})` : "") +
      ` · body avg ~${n(totals.avgBodyTokens)} a trigger` +
      (totals.perTriggerSaving
        ? ` (→ ~${n(totals.projectedAvgBodyTokens)}; ~${n(totals.perTriggerSaving)} saved over one trigger of each)`
        : "") +
      ` · references ~${n(totals.referenceTokens)} on demand`,
  );
}

export async function handleSkillAudit(argv) {
  const { values, positionals } = await readArgs(argv);
  const { auditSkills, discoverSkills } = await import("../skill_audit.js");
  const raw = values["body-budget"];
  const bodyBudget = raw === undefined ? undefined : Number(raw);
  if (bodyBudget !== undefined && !(Number.isInteger(bodyBudget) && bodyBudget >= 1))
    throw new Error(`--body-budget needs a whole number of tokens, got "${raw}"`);
  const named = positionals.map((p) => resolve(String(p)));
  const missing = named.filter((d) => !existsSync(d));
  if (missing.length)
    throw new Error(
      `${BRAND.cli} skill-audit: no such directory: ${missing.map((d) => shown(d)).join(", ")}`,
    );
  const dirs = named.length ? named : defaultSkillDirs();
  const report = { dirs, ...auditSkills(discoverSkills(dirs), { bodyBudget }) };
  if (values.json === true) return out(report);
  render(report);
}

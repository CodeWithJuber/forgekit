// forge skill mint — draft a skill from what this repository has actually learned: the rules a
// GUARD round admitted (forge guides), the lessons the self-correcting core keeps
// (the ledger, and any .forge/lessons/ files), and the fix and revert commits in git history. The draft names where every
// rule came from, is scanned with the same skill-gate rules as any skill you would install, and is
// only written when asked, never over a critical finding. The idea of turning a project's own
// history into skills comes from ECC's skill-create and instincts; the code is forgekit's own.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { readPlaybook } from "./guides.js";
import { scanInjection } from "./injection.js";
import { mergedLessons } from "./ledger_read.js";
import { heuristicScan, verdict } from "./skillgate.js";
import { epochDay } from "./util.js";

export const SOURCES = ["guides", "lessons", "git"];
const MAX_RULES = 12;
const MAX_FAILURES = 8;

const slugOf = (name) =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
const oneLine = (s, n = 240) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);

/** The words of a topic that are worth matching: four letters or more. */
const topicWords = (topic) =>
  String(topic ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);

/**
 * Draft a skill. Without a topic every source item is used, up to the caps.
 * @param {string} root
 * @param {string} name
 * @param {{topic?: string, from?: string[], today?: string}} [o]
 */
export function mintSkill(
  root,
  name,
  { topic, from = SOURCES, today = new Date().toISOString().slice(0, 10) } = {},
) {
  const slug = slugOf(name);
  if (!slug) throw new Error("the skill needs a name with letters or digits");
  const bad = from.filter((f) => !SOURCES.includes(f));
  if (bad.length) throw new Error(`--from takes ${SOURCES.join(", ")}, not ${bad.join(", ")}`);
  const words = topicWords(topic);
  const matches = (text) => !words.length || words.some((w) => text.toLowerCase().includes(w));
  const rules = [];
  const checks = new Set();
  if (from.includes("guides"))
    for (const r of readPlaybook(root).rules ?? []) {
      if (!matches(`${r.text} ${r.trigger ?? ""} ${r.origin ?? ""}`)) continue;
      rules.push(
        `- ${oneLine(r.text)}${r.trigger ? ` (when: ${oneLine(r.trigger, 120)})` : ""}. Learned from: ${oneLine(r.origin ?? "an admitted guide", 160)} [guide ${r.id}]`,
      );
      for (const c of r.checks ?? []) checks.add(c);
    }
  if (from.includes("lessons"))
    // The merged view: the ledger (the default store) and any legacy lesson files.
    // Only lessons outcomes have confirmed (status "active", as the cortex injects): a skill is
    // a stronger claim than a hint, so a candidate or a quarantined lesson stays out.
    for (const l of mergedLessons(root, epochDay())) {
      if (l.status !== "active" || !l.correctedBehavior) continue;
      const kw = [...(l.trigger?.keywords ?? []), ...(l.trigger?.files ?? [])].join(", ");
      if (!matches(`${l.correctedBehavior} ${l.whatWentWrong} ${kw}`)) continue;
      rules.push(
        `- ${oneLine(l.correctedBehavior)}${kw ? ` (when: ${oneLine(kw, 120)})` : ""}. Because: ${oneLine(l.whatWentWrong, 160)} [lesson ${l.id}]`,
      );
    }
  const failures = [];
  if (from.includes("git")) {
    let log = "";
    try {
      log = execFileSync("git", ["-C", root, "log", "--no-merges", "--format=%h %s", "-n", "400"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {}
    for (const line of log.split("\n")) {
      const m = line.match(/^(\w+) ((?:fix|revert|hotfix)\b.*)$/i);
      if (m && matches(m[2])) failures.push(`- ${oneLine(m[2], 160)} (${m[1]})`);
    }
  }
  const kept = rules.slice(0, MAX_RULES);
  const past = failures.slice(0, MAX_FAILURES);
  if (!kept.length && !past.length)
    throw new Error(
      `nothing to mint${words.length ? ` for "${topic}"` : ""}: no admitted guide, active lesson or fix commit matches`,
    );
  const about = topic ? oneLine(topic, 80) : "this repository";
  const text = [
    "---",
    `name: ${slug}`,
    `description: Rules this repository learned the hard way about ${about}, each with where it came from (${kept.length} rule(s), ${past.length} past failure(s)). Use it when working on ${about}, before changing code that broke before.`,
    "---",
    "",
    `# ${oneLine(name, 80)}`,
    "",
    "Rules this repository earned from real failures. Each one says where it came from, so it can",
    "be checked, and retired when it stops being true.",
    "",
    ...(kept.length ? ["## Rules", "", ...kept, ""] : []),
    ...(past.length ? ["## Past failures not to repeat", "", ...past, ""] : []),
    "## Before you finish",
    "",
    `- Run ${[...checks].map((c) => `\`${c}\``).join(", ") || "the project's tests"} and \`${BRAND.cli} verify\`.`,
    "",
    "## Provenance",
    "",
    `Drafted by \`${BRAND.cli} skill mint\` on ${today} from ${from.join(", ")}. Review every line before installing it.`,
    "",
  ].join("\n");
  const findings = [
    ...heuristicScan(text).map((f) => ({ sev: f.sev, msg: f.msg })),
    ...scanInjection(text).map((f) => ({
      sev: f.kind === "turn-marker" ? "critical" : "high",
      msg: `${f.kind}: ${f.excerpt}`,
    })),
  ];
  const sev = {
    critical: findings.some((f) => f.sev === "critical"),
    high: findings.some((f) => f.sev === "high"),
  };
  return {
    name: oneLine(name, 80),
    slug,
    text,
    sources: { rules: kept.length, failures: past.length },
    scan: { findings, verdict: verdict(sev), critical: sev.critical },
  };
}

/**
 * Write a minted skill to .claude/skills/<slug>/SKILL.md in this repository. Refuses a draft
 * with a critical scan finding, and never overwrites.
 * @param {string} root
 * @param {ReturnType<typeof mintSkill>} m
 */
export function writeSkill(root, m) {
  if (m.scan.critical) throw new Error(`the draft has a critical scan finding: ${m.scan.verdict}`);
  const dir = join(root, ".claude", "skills", m.slug);
  const file = join(dir, "SKILL.md");
  if (existsSync(file)) throw new Error(`${file} exists; it is never overwritten`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, m.text, { flag: "wx" });
  return file;
}

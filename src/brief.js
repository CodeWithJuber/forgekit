// forge brief — the anatomy of a strong prompt for a deliverable, as a file to fill and a check
// run by code: the task and what success means, the context files to read first, a reference
// with its patterns as Always/Never rules, a success brief, the rules, ask-before-executing,
// the three rules that matter most and a plan of at most five steps, and alignment before work.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { blankExamples } from "./vault.js";

/** The eight parts, by the headings that may name them. @type {[string, RegExp][]} */
export const PARTS = [
  ["Task", /^task\b/i],
  ["Context files", /^context\b/i],
  ["Reference", /^reference\b/i],
  ["Success brief", /^success\b/i],
  ["Rules", /^rules?\b/i],
  ["Conversation", /^conversation\b|^questions?\b/i],
  ["Plan", /^plan\b/i],
  ["Alignment", /^align/i],
];
export const MAX_STEPS = 5;
const PLACEHOLDER =
  /<fill\b[^>]*>|\[(?:task|success criteria|filename|insert|todo)[^\]]*\]|\b(?:TODO|TBD)\b/i;

const clean = (h) =>
  h
    .replace(/[*_`]/g, "")
    .replace(/^\d+[.)]\s*/, "")
    .trim();

/**
 * Write a brief to fill in. Never overwrites.
 * @param {string} task
 * @param {{files?: string[], reference?: string, out: string}} o
 */
export function newBrief(task, o) {
  const t = String(task ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) throw new Error("the brief needs a task");
  if (existsSync(o.out)) throw new Error(`${o.out} exists; it is never overwritten`);
  const files = (o.files ?? []).filter(Boolean);
  const text = [
    `# Brief: ${t}`,
    "",
    "## 1. Task",
    `I want to ${t} so that <fill: the success criteria, observable>.`,
    "",
    "## 2. Context files",
    "Read these files completely before responding:",
    ...(files.length
      ? files.map((f) => `- \`${f}\`: <fill: what it contains>`)
      : ["- <fill: a file, and what it contains>"]),
    "",
    "## 3. Reference",
    o.reference
      ? `The reference is \`${o.reference}\`.`
      : "<fill: paste or attach the reference you want to match>",
    "",
    "What makes this reference work:",
    "- Always <fill: a pattern, tone, structure or rule taken from the reference>",
    "- Never <fill: what the reference avoids>",
    "",
    "## 4. Success brief",
    "- Type of output and length: <fill: contract, memo, report, proposal, landing page, post…>",
    "- The reader's reaction: <fill: what they should think, feel or do after reading>",
    "- Does not sound like: <fill: generic AI, too casual, too formal, jargon-heavy…>",
    "- Success means: <fill: they sign, approve, reply or act>",
    "",
    "## 5. Rules",
    "My context file holds my standards, constraints, landmines and audience. Read it fully before",
    "starting. If you are about to break one of my rules, stop and tell me.",
    "",
    "## 6. Conversation",
    "Do not start executing yet. Ask me clarifying questions first (use AskUserQuestion when you",
    "have it), so we refine the approach together, step by step.",
    "",
    "## 7. Plan",
    "Before you write anything, list the 3 rules from my context file that matter most for this",
    `task. Then give me your execution plan, ${MAX_STEPS} steps at most.`,
    "",
    "## 8. Alignment",
    "Begin work only once we have aligned.",
    "",
  ].join("\n");
  writeFileSync(o.out, text, { flag: "wx" });
  return { file: o.out };
}

/** `## heading` sections with their bodies, from text with comments and code blanked. */
function sections(md) {
  const out = [];
  let cur = null;
  for (const line of md.split("\n")) {
    const h = line.match(/^#{2,3}\s+(.+?)\s*#*\s*$/);
    if (h) {
      cur = { heading: clean(h[1]), body: [] };
      out.push(cur);
    } else if (cur) cur.body.push(line);
  }
  return out.map((s) => ({ ...s, body: s.body.join("\n").trim() }));
}

/** Words of real text in a string: markdown marks and ellipses do not count. */
const words = (s) =>
  String(s)
    .replace(/[*_`…]|\.{3}/g, " ")
    .split(/\s+/)
    .filter((w) => /\w/.test(w)).length;

/**
 * Whether a line answers a question: a "Label: answer" line needs an answer after the colon;
 * a sentence that mentions the label needs at least three words besides it.
 */
function answers(line, re) {
  const m = line.match(re);
  if (!m) return false;
  const after = line.slice((m.index ?? 0) + m[0].length);
  const colon = after.indexOf(":");
  if (colon >= 0) return words(after.slice(colon + 1)) >= 1;
  return words(line.replace(re, " ").replace(/^\s*[-*]\s*/, "")) >= 3;
}

/**
 * Check a brief: the eight parts present and filled, a task with its success criteria, at
 * least one Always or Never rule, the four success-brief answers, a plan of at most five
 * steps, and no placeholder left.
 * @param {string} file
 */
export function checkBrief(file) {
  const raw = readFileSync(file, "utf8");
  const md = blankExamples(raw);
  const secs = sections(md);
  const problems = [];
  const found = {};
  for (const [name, re] of PARTS) {
    const s = secs.find((x) => re.test(x.heading));
    if (!s) problems.push(`missing part: ${name}`);
    else if (!s.body) problems.push(`empty part: ${name}`);
    else found[name] = s.body;
  }
  if (found.Task && !/\bso that\s+[^\s.…]+(?:\s+[^\s.…]+)+/i.test(found.Task))
    problems.push('the task does not say what success means ("so that …" and the outcome)');
  if (found["Context files"]) {
    const items = found["Context files"].split("\n").filter((l) => /^\s*[-*]\s+\S/.test(l));
    if (!items.length) problems.push("the context files part lists no file");
    else if (items.some((l) => /:\s*$/.test(l.replace(/[*_`]/g, "").trim())))
      problems.push("a context file is listed without what it contains");
  }
  if (found.Reference) {
    const rules = [
      ...found.Reference.matchAll(
        /^\s*[-*]?\s*(?:\*\*)?(?:always|never)\b(?:\*\*)?[\s:,–-]*(.*)$/gim,
      ),
    ];
    if (!rules.some((m) => words(m[1]) >= 2))
      problems.push('the reference has no "Always…" or "Never…" rule with its rule written out');
  }
  if (found["Success brief"]) {
    const lines = found["Success brief"].split("\n");
    /** @type {[string, RegExp][]} */
    const asks = [
      ["type and length", /type|length|format/i],
      ["the reader's reaction", /reaction|think|feel/i],
      ["what it must not sound like", /not sound|avoid/i],
      ["what success means", /success means|success is|they (?:sign|approve|reply|act)/i],
    ];
    for (const [label, re] of asks)
      if (!lines.some((l) => answers(l, re)))
        problems.push(`the success brief does not answer ${label}`);
  }
  if (found.Plan) {
    const steps = found.Plan.split("\n").filter((l) => /^\s*\d+[.)]\s+\S/.test(l)).length;
    if (steps > MAX_STEPS) problems.push(`the plan has ${steps} steps; keep it to ${MAX_STEPS}`);
  }
  const placeholders = [];
  md.split("\n").forEach((line, i) => {
    if (PLACEHOLDER.test(line)) placeholders.push({ line: i + 1, text: line.trim().slice(0, 80) });
  });
  if (placeholders.length) problems.push(`${placeholders.length} line(s) still to fill in`);
  return { file, ok: problems.length === 0, problems, placeholders };
}

// forge aios — the final checks of an "AI operating system" guide (the ai-os-designer skill's
// output), run by code rather than by the model that wrote it: the nine sections, three to five
// agent blueprints each with its seven parts, every agent in the workflow, a named human approval
// point, a seven-day plan that covers every day, and no placeholder text.
import { readFileSync } from "node:fs";
import { blankExamples } from "./vault.js";

/** The guide's nine sections, by the headings that may name them. */
/** @type {[string, RegExp][]} */
export const SECTIONS = [
  ["Executive summary", /executive summary|^summary$/i],
  ["Recommended AI operating system", /operating system|^the system$|^system design/i],
  ["Agent blueprints", /blueprint/i],
  ["Workflow diagram", /workflow/i],
  ["Prompt templates", /prompt/i],
  ["Tools and stack", /tools?\b|stack/i],
  ["7-day implementation plan", /7[- ]day|seven[- ]day|implementation plan|rollout/i],
  ["Common mistakes to avoid", /mistakes|pitfalls/i],
  ["Final recommendations", /recommendation/i],
];

/** What each agent blueprint must say, by the labels that may introduce it. */
export const AGENT_PARTS = [
  ["purpose", "purpose|role|mission"],
  ["system prompt", "system prompt|prompt"],
  ["responsibilities", "responsibilit(?:y|ies)"],
  ["inputs", "inputs?"],
  ["outputs", "outputs?|inputs? (?:and|&) outputs?"],
  ["tools or data", "tools?|data sources?|data"],
  ["success criteria", "success"],
  ["failure modes and guardrails", "failure|guardrails?|risks?"],
];

// Words every agent name may carry; they say nothing about which agent it is.
const GENERIC = new Set(["agent", "agents", "assistant", "bot", "worker", "the", "and", "ai"]);

export const MIN_AGENTS = 3;
export const MAX_AGENTS = 5;
const PLACEHOLDER =
  /\b(?:TODO|TBD|FIXME)\b|lorem ipsum|\[(?:insert|your|name|tbd|todo|placeholder)[^\]]*\]|<(?:describe|fill|add|insert)[^>]*>/i;
const APPROVAL =
  /human[- ](?:review|approval|sign[- ]?off|in[- ]the[- ]loop)|approval (?:point|gate|checkpoint|step)|\b(?:approves?|signs? off)\b/i;

const clean = (h) =>
  h
    .replace(/[*_`]/g, "")
    .replace(/^\d+[.)]\s*/, "")
    .trim();

/** Headings at `level` with their bodies (up to the next heading at that level or above). */
function split(md, level) {
  const out = [];
  let cur = null;
  const lines = md.split("\n");
  lines.forEach((line, i) => {
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h && h[1].length <= level) {
      cur = h[1].length === level ? { heading: clean(h[2]), line: i + 1, body: [] } : null;
      if (cur) out.push(cur);
    } else if (cur) cur.body.push(line);
  });
  return out.map((s) => ({ ...s, body: s.body.join("\n") }));
}

/** The agent's short name: "Agent 2: Research Scout" → "Research Scout". */
const agentName = (h) => h.replace(/^agent\s*\d*\s*[:.\-—–]\s*/i, "").trim() || h;

/**
 * Run the final checks on a guide.
 * @param {string} file
 */
export function checkGuide(file) {
  // Comments and fenced code are blanked with their line breaks kept: a "## Role" inside a
  // prompt example is not a heading, and line numbers stay those of the file.
  const md = blankExamples(readFileSync(file, "utf8"));
  const top = split(md, 2);
  const problems = [];
  const sections = {};
  for (const [name, re] of SECTIONS) {
    const s = top.find((x) => re.test(x.heading) && !Object.values(sections).includes(x));
    if (s) sections[name] = s;
    else problems.push(`missing section: ${name}`);
  }
  const blueprints = sections["Agent blueprints"];
  const agents = blueprints
    ? split(blueprints.body, 3).map((a) => {
        const name = agentName(a.heading);
        const missing = AGENT_PARTS.filter(
          ([, labels]) =>
            !new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*|#{4,6}\\s+)?(?:${labels})\\b`, "im").test(
              a.body,
            ),
        ).map(([part]) => part);
        const flow = sections["Workflow diagram"]?.body.toLowerCase() ?? "";
        // The name, or its distinctive words ("Support" in "Support Agent"), must appear.
        const core = name
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 3 && !GENERIC.has(w))
          .join(" ");
        const inWorkflow =
          flow.includes(name.toLowerCase()) || (core !== "" && flow.includes(core));
        return { name, line: a.line, missing, inWorkflow };
      })
    : [];
  if (blueprints && (agents.length < MIN_AGENTS || agents.length > MAX_AGENTS))
    problems.push(
      `${agents.length} agent blueprint(s): keep the team to ${MIN_AGENTS}–${MAX_AGENTS} agents, each one necessary`,
    );
  for (const a of agents) {
    if (a.missing.length) problems.push(`agent "${a.name}" lacks: ${a.missing.join(", ")}`);
    if (sections["Workflow diagram"] && !a.inWorkflow)
      problems.push(`agent "${a.name}" does not appear in the workflow`);
  }
  if (!APPROVAL.test(md)) problems.push("no human approval point is named");
  const plan = sections["7-day implementation plan"]?.body ?? "";
  // "Day 3", "Days 1-2", "Day 4 to 5" and "Days 6–7" all count.
  const covered = new Set();
  for (const m of plan.matchAll(
    /\bdays?\s*(\d+)(?:\s*(?:-|–|—|to|through|and|&)\s*(?:day\s*)?(\d+))?/gi,
  )) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let d = Math.min(a, b); d <= Math.max(a, b) && d <= 31; d++) covered.add(d);
  }
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => !covered.has(d));
  if (sections["7-day implementation plan"] && days.length)
    problems.push(`the 7-day plan does not cover day ${days.join(", ")}`);
  const placeholders = [];
  md.split("\n").forEach((line, i) => {
    if (PLACEHOLDER.test(line)) placeholders.push({ line: i + 1, text: line.trim().slice(0, 80) });
  });
  if (placeholders.length) problems.push(`${placeholders.length} line(s) with placeholder text`);
  return {
    file,
    ok: problems.length === 0,
    problems,
    sections: Object.keys(sections),
    agents,
    missingDays: days,
    placeholders,
  };
}

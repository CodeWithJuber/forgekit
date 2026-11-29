// forge aios — the final checks of an "AI operating system" guide (the ai-os-designer skill's
// output), run by code rather than by the model that wrote it: the nine sections, three to five
// agent blueprints each with its seven parts, every agent in the workflow, a named human approval
// point, a seven-day plan that covers every day, and no placeholder text.
import { readFileSync } from "node:fs";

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
  const md = readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "");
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
        const words = name
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 4);
        const inWorkflow = flow.includes(name.toLowerCase()) || words.some((w) => flow.includes(w));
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
  const days = [1, 2, 3, 4, 5, 6, 7].filter(
    (d) => !new RegExp(`\\bday\\s*${d}\\b`, "i").test(plan),
  );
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

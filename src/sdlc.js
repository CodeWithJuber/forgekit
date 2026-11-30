// forge sdlc — the artifact chain of Anthropic's AI-native SDLC playbook: each stage ends by
// committing one file the next stage reads (intent.md → spec.md → plan.md → code → PR), in one
// folder per change under intent/. `check` holds each file to its required parts, `status` reads
// the stage times from git, and `band` is the deterministic control band of the Maintain stage:
// mean and standard deviation over a rolling window with Western Electric rules, a tier from the
// band config, and the breach written as the next intent.md. No model is called here; the tier
// says what a model may then do.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { cleanText } from "./loop.js";

export const INTENT_DIR = "intent";
export const SOURCES = ["idea", "ticket", "incident"];

/** Required parts of each artifact, by the headings that may name them. */
export const PARTS = {
  "intent.md": [
    ["Problem", /^problem\b/i],
    ["Proposed outcome", /^(proposed )?outcome\b/i],
    ["Affected users and systems", /^affected\b/i],
    ["Constraints", /^constraints?\b/i],
    ["Open questions", /^open questions?\b/i],
  ],
  "spec.md": [
    ["Requirements", /^requirements?\b/i],
    ["Design", /^design\b/i],
    ["Areas of concern", /^(areas of )?concerns?\b|^risks?\b/i],
  ],
  "plan.md": [
    ["Files that change", /^files\b|^changes\b/i],
    ["Order of the work", /^order\b|^steps\b|^sequence\b/i],
    ["Tests that prove it", /^tests?\b|^verification\b/i],
  ],
};

export const PLACEHOLDER =
  /\b(?:TODO|TBD|FIXME)\b|lorem ipsum|^\s*\.\.\.\s*$|<(?:describe|fill|add|insert)[^>]*>/im;
// One printable line: control and invisible characters dropped (loop.js), whitespace collapsed.
const oneLine = (s, max = 160) =>
  cleanText(String(s ?? ""), max * 2)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export function slug(title) {
  return (
    String(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") ||
    // A title with no Latin letters still gets its own folder.
    `change-${createHash("sha256").update(String(title)).digest("hex").slice(0, 8)}`
  );
}

const today = () => new Date().toISOString().slice(0, 10);

/** Write `text` to `file` only when it does not exist yet. */
function writeNew(file, text) {
  if (existsSync(file)) return false;
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text, { flag: "wx" });
  return true;
}

/**
 * Start a change: intent/<date>-<slug>/intent.md from the playbook's template. The commit
 * records who wrote it and when, so the file has no author field. Never overwrites.
 * @param {string} title
 * @param {{root: string, source?: string, date?: string}} o
 */
export function newIntent(title, o) {
  const t = oneLine(title, 120);
  if (!t) throw new Error("the intent needs a title");
  const source = o.source ?? "idea";
  if (!SOURCES.includes(source)) throw new Error(`source is one of ${SOURCES.join(", ")}`);
  const date = o.date ?? today();
  const dir = join(o.root, INTENT_DIR, `${date}-${slug(t)}`);
  const file = join(dir, "intent.md");
  const text = [
    "---",
    `title: ${t}`,
    `source: ${source}`,
    "status: draft",
    `date: ${date}`,
    "---",
    "",
    `# ${t}`,
    "",
    "## Problem",
    "<!-- What is wrong today, for whom, and how you know: link the sources (tickets, threads, data). -->",
    "",
    "## Proposed outcome",
    "<!-- What is true when this is done, and how it will be measured. -->",
    "",
    "## Affected users and systems",
    "",
    "## Constraints",
    "<!-- Policy, security, compliance, budget, deadlines, what must not change. -->",
    "",
    "## Open questions",
    '<!-- List them, or write "none". -->',
    "",
  ].join("\n");
  if (!writeNew(file, text)) throw new Error(`${file} exists; it is never overwritten`);
  return { file, dir };
}

/** The `## heading` sections of a markdown file, with HTML comments removed from the bodies. */
export function sections(md) {
  // A heading's body runs to the next heading at its level or above, so "## Requirements"
  // followed by "### Functional" and its bullets has content.
  const lines = md.replace(/<!--[\s\S]*?-->/g, (x) => x.replace(/[^\n]/g, " ")).split("\n");
  const heads = [];
  lines.forEach((line, i) => {
    const h = line.match(/^(#{2,6})\s+(.+?)\s*#*\s*$/);
    if (h) heads.push({ level: h[1].length, heading: h[2].trim(), line: i + 1 });
  });
  return heads.map((h, k) => {
    const next = heads.slice(k + 1).find((x) => x.level <= h.level);
    return {
      ...h,
      body: lines
        .slice(h.line, next ? next.line - 1 : lines.length)
        .join("\n")
        .trim(),
    };
  });
}

/**
 * Hold an intent.md, spec.md or plan.md to its required parts: each present, each with content,
 * no placeholder text.
 * @param {string} file
 */
export function checkArtifact(file) {
  const kind = basename(file);
  const parts = PARTS[kind];
  if (!parts) throw new Error(`check reads intent.md, spec.md or plan.md, not ${kind}`);
  const md = readFileSync(file, "utf8");
  const secs = sections(md);
  const missing = [];
  const empty = [];
  for (const [name, re] of parts) {
    const s = secs.find((x) => re.test(x.heading));
    if (!s) missing.push(name);
    else if (!s.body) empty.push(name);
  }
  const placeholders = [];
  md.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n")
    .forEach((line, i) => {
      if (PLACEHOLDER.test(line)) placeholders.push({ line: i + 1, text: oneLine(line, 80) });
    });
  return {
    file,
    kind,
    ok: !missing.length && !empty.length && !placeholders.length,
    missing,
    empty,
    placeholders,
  };
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Commit times (seconds) that touched `rel`, oldest first. */
function commitTimes(root, rel) {
  const out = git(root, ["log", "--reverse", "--format=%ct", "--", rel]);
  return out ? out.split("\n").filter(Boolean).map(Number) : [];
}

/**
 * Each change under intent/: its stage, when each artifact was first committed, the time between
 * stages, and how often intent.md changed after spec.md was committed (rework).
 * @param {string} root
 */
export function status(root) {
  const base = join(root, INTENT_DIR);
  if (!existsSync(base))
    return { changes: [], gitRepo: git(root, ["rev-parse", "--git-dir"]) !== null };
  const hours = (a, b) => (a && b ? Math.round(((b - a) / 3600) * 10) / 10 : null);
  const changes = readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const at = {};
      const present = {};
      for (const f of ["intent.md", "spec.md", "plan.md"]) {
        const rel = `${INTENT_DIR}/${e.name}/${f}`;
        present[f] = existsSync(join(base, e.name, f));
        at[f] = commitTimes(root, rel);
      }
      // The earliest commit time, not the first listed: rebases reorder history.
      const first = (f) => (at[f].length ? Math.min(...at[f]) : null);
      const stage = present["plan.md"]
        ? "plan"
        : present["spec.md"]
          ? "spec"
          : present["intent.md"]
            ? "intent"
            : "empty";
      const uncommitted = Object.keys(present).filter((f) => present[f] && !at[f].length);
      return {
        change: e.name,
        stage,
        uncommitted,
        committed: {
          intent: first("intent.md"),
          spec: first("spec.md"),
          plan: first("plan.md"),
        },
        intentToSpecHours: hours(first("intent.md"), first("spec.md")),
        specToPlanHours: hours(first("spec.md"), first("plan.md")),
        intentEditsAfterSpec: first("spec.md")
          ? at["intent.md"].filter((t) => t > /** @type {number} */ (first("spec.md"))).length
          : 0,
      };
    })
    .sort((a, b) => a.change.localeCompare(b.change));
  return { changes, gitRepo: git(root, ["rev-parse", "--git-dir"]) !== null };
}

// ── Control bands ──────────────────────────────────────────────────────────

/**
 * Readings from CSV (`timestamp,value`, header optional) or JSON ([{t|timestamp|time, v|value}]
 * or [[t, v]]). Timestamps are ISO dates or epoch seconds or milliseconds.
 * @returns {{t: number, v: number}[]} sorted by time, milliseconds
 */
export function parseReadings(text, name = "") {
  const toMs = (x) => {
    if (typeof x === "number" || /^\d+(\.\d+)?$/.test(String(x).trim())) {
      const n = Number(x);
      return n < 1e11 ? n * 1000 : n;
    }
    return Date.parse(String(x).trim());
  };
  let rows = [];
  const trimmed = text.trim();
  if (name.endsWith(".json") || trimmed.startsWith("[")) {
    const j = JSON.parse(trimmed);
    if (!Array.isArray(j)) throw new Error("JSON readings are an array");
    rows = j.map((r) =>
      Array.isArray(r) ? [r[0], r[1]] : [r?.t ?? r?.timestamp ?? r?.time, r?.v ?? r?.value],
    );
    // A missing value is a gap, not a zero.
    rows = rows.filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "");
  } else {
    rows = trimmed
      .split(/\r?\n/)
      .map((l) => l.split(","))
      .filter((c) => c.length >= 2 && c[1].trim() !== "" && Number.isFinite(Number(c[1])));
  }
  const out = rows
    .map(([t, v]) => ({ t: toMs(t), v: Number(v) }))
    .filter((r) => Number.isFinite(r.t) && Number.isFinite(r.v));
  if (!out.length) throw new Error("no readings found");
  return out.sort((a, b) => a.t - b.t);
}

const DEFAULT_TIERS = {
  "1sigma": { action: "log" },
  "2sigma": { action: "diagnose" },
  "3sigma": { action: "propose" },
};

/** Validate a band config (the playbook's bands.yaml fields, as JSON). */
export function parseBandConfig(text) {
  const c = JSON.parse(text);
  if (!c || typeof c !== "object" || typeof c.metric !== "string" || !c.metric.trim())
    throw new Error('the band config needs a "metric"');
  const m = String(c.baseline ?? "rolling_30d").match(/^rolling_(\d+)d$/);
  if (!m) throw new Error('"baseline" is rolling_<days>d, for example rolling_30d');
  if ((c.rules ?? "western_electric") !== "western_electric")
    throw new Error('"rules" supports western_electric');
  return {
    metric: oneLine(c.metric, 80),
    windowDays: Number(m[1]),
    recent: Math.max(8, Math.min(100, Number(c.recent) || 8)),
    minBaseline: Math.max(5, Number(c.min_baseline) || 20),
    tiers: { ...DEFAULT_TIERS, ...(c.tiers ?? {}) },
    systems: Array.isArray(c.systems) ? c.systems.map((s) => oneLine(s, 80)) : [],
  };
}

/**
 * Judge the latest readings against the rolling baseline before them with Western Electric
 * rules: one point beyond 3σ (tier 3); two of three beyond 2σ on one side (tier 2); four of five
 * beyond 1σ on one side (tier 1); eight in a row on one side of the mean (tier 1).
 * @param {{t: number, v: number}[]} readings
 * @param {ReturnType<typeof parseBandConfig>} cfg
 */
export function judge(readings, cfg) {
  if (readings.length <= cfg.recent) throw new Error(`need more than ${cfg.recent} readings`);
  const recent = readings.slice(-cfg.recent);
  const start = recent[0].t;
  const baseline = readings.filter((r) => r.t < start && r.t >= start - cfg.windowDays * 86400000);
  if (baseline.length < cfg.minBaseline)
    throw new Error(
      `only ${baseline.length} reading(s) in the ${cfg.windowDays}-day baseline; need ${cfg.minBaseline}`,
    );
  const mean = baseline.reduce((a, r) => a + r.v, 0) / baseline.length;
  const sd = Math.sqrt(baseline.reduce((a, r) => a + (r.v - mean) ** 2, 0) / (baseline.length - 1));
  // A flat baseline (σ = 0) flags a real change, not floating-point noise.
  const flat = Math.max(1e-9, Math.abs(mean) * 1e-9);
  const z = (v) =>
    sd > flat ? (v - mean) / sd : Math.abs(v - mean) <= flat ? 0 : Math.sign(v - mean) * Infinity;
  const pts = recent.map((r) => ({ ...r, z: z(r.v) }));
  const hits = [];
  const runs = (n, k, limit) => {
    for (let i = 0; i + n <= pts.length; i++) {
      const w = pts.slice(i, i + n);
      for (const side of [1, -1]) {
        const beyond = w.filter((p) => side * p.z > limit);
        if (beyond.length >= k) return { at: w[w.length - 1], side, count: beyond.length };
      }
    }
    return null;
  };
  const r1 = pts.filter((p) => Math.abs(p.z) > 3).pop();
  if (r1) hits.push({ rule: 1, level: 3, at: r1, detail: "one reading beyond 3σ" });
  const r2 = runs(3, 2, 2);
  if (r2)
    hits.push({
      rule: 2,
      level: 2,
      at: r2.at,
      detail: `two of three readings beyond 2σ ${r2.side > 0 ? "above" : "below"}`,
    });
  const r3 = runs(5, 4, 1);
  if (r3)
    hits.push({
      rule: 3,
      level: 1,
      at: r3.at,
      detail: `four of five readings beyond 1σ ${r3.side > 0 ? "above" : "below"}`,
    });
  const r4 = runs(8, 8, 0);
  if (r4)
    hits.push({
      rule: 4,
      level: 1,
      at: r4.at,
      detail: `eight readings in a row ${r4.side > 0 ? "above" : "below"} the mean`,
    });
  const level = Math.max(0, ...hits.map((h) => h.level));
  const tierName = level ? `${level}sigma` : null;
  const tier = tierName ? { name: tierName, ...cfg.tiers[tierName] } : null;
  return {
    metric: cfg.metric,
    windowDays: cfg.windowDays,
    baselineCount: baseline.length,
    mean,
    sd,
    band2: [mean - 2 * sd, mean + 2 * sd],
    recent: pts,
    rules: hits,
    level,
    tier,
    breach: Boolean(tier && tier.action !== "log"),
  };
}

const fmt = (n) => (Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : String(n));
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

/**
 * Write a breach as the next intent.md (source: incident) in the playbook's Plan format: the
 * anomaly and its evidence, the proposed outcome, the affected systems, constraints from the tier,
 * and open questions. Never overwrites an existing file.
 * @param {ReturnType<typeof judge>} r
 * @param {ReturnType<typeof parseBandConfig>} cfg
 * @param {{root: string, date?: string}} o
 */
export function breachIntent(r, cfg, o) {
  const date = o.date ?? today();
  const title = `${r.metric} left its control band`;
  // One open breach intent per metric: a breach that lasts several days is the same incident.
  const suffix = `-${slug(r.metric)}-breach`;
  const base = join(o.root, INTENT_DIR);
  const open = existsSync(base)
    ? readdirSync(base)
        .filter((d) => d.endsWith(suffix) && existsSync(join(base, d, "intent.md")))
        .sort()
        .pop()
    : undefined;
  if (open) return { file: join(base, open, "intent.md"), written: false };
  const dir = join(base, `${date}${suffix}`);
  const file = join(dir, "intent.md");
  const top = [...r.rules].sort((a, b) => b.level - a.level)[0];
  const tools = r.tier?.tools ? `tools ${r.tier.tools}` : "";
  const routes = Array.isArray(r.tier?.routes) ? `routes ${r.tier.routes.join(", ")}` : "";
  const text = [
    "---",
    `title: ${title}`,
    "source: incident",
    "status: draft",
    `date: ${date}`,
    `tier: ${r.tier?.name ?? "none"}`,
    "---",
    "",
    `# ${title}`,
    "",
    "## Problem",
    `${r.metric} broke Western Electric rule ${top.rule} (${top.detail}) at ${iso(top.at.t)}: value ${fmt(top.at.v)}, ${fmt(top.at.z)}σ from a baseline mean of ${fmt(r.mean)} (σ ${fmt(r.sd)}) over the previous ${r.windowDays} days (${r.baselineCount} readings).`,
    "",
    "## Evidence",
    "| time | value | σ from mean |",
    "| --- | --- | --- |",
    ...r.recent.map((p) => `| ${iso(p.t)} | ${fmt(p.v)} | ${fmt(p.z)} |`),
    "",
    `Rules broken: ${r.rules.map((h) => `${h.rule} (${h.detail})`).join("; ")}.`,
    "",
    "## Proposed outcome",
    `${r.metric} back inside its 2σ band (${fmt(r.band2[0])} to ${fmt(r.band2[1])}) with the cause named, and a test or eval that keeps this class of incident from coming back.`,
    "",
    "## Affected users and systems",
    cfg.systems.length
      ? cfg.systems.map((s) => `- ${s}`).join("\n")
      : "Not named in the band config; add `systems` to it.",
    "",
    "## Constraints",
    `Detection is deterministic. At this tier (${r.tier?.name}, action ${r.tier?.action}) a model may only ${r.tier?.action === "propose" ? "open a pull request into the review gate or run a pre-approved runbook" : "read and diagnose"}${tools || routes ? `: ${[tools, routes].filter(Boolean).join("; ")}` : ""}. Production changes go through the normal review gate.`,
    "",
    "## Open questions",
    "- What changed in the window: a deploy, a config change, traffic, a dependency?",
    "- Is the band still right, or should it be retuned after triage?",
    "",
  ].join("\n");
  return { file, written: writeNew(file, text) };
}

/** Read a file the CLI was pointed at, with a clear error. */
export function readInput(path) {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`not a file: ${path}`);
  return readFileSync(path, "utf8");
}

// ── Fenced agents, living context, usage (an AI-SDLC on GitHub) ─────────────

/** A path glob ("src/**", "specs/*.md", "CODEMAP.md") as a regular expression. */
export function globToRegExp(glob) {
  let re = "";
  const g = String(glob).replace(/\\/g, "/").replace(/^\.\//, "");
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      // "**/" is any number of whole folders (including none); a bare "**" is anything.
      if (g[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i++;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

const matchesAny = (file, globs) => globs.some((g) => globToRegExp(g).test(file));

/**
 * Files changed since `base` (from the merge base, so the base branch's own commits do not
 * count), including uncommitted and untracked files.
 * @param {string} root
 * @param {string} base
 */
export function changedSince(root, base) {
  if (git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]) === null)
    throw new Error(`unknown base: ${base}`);
  const mb = git(root, ["merge-base", base, "HEAD"]) || base;
  // Paths are relative to the repository root, so globs mean the same from any subfolder.
  // --no-renames lists both sides of a rename (moving a protected file is touching it),
  // and -z keeps unusual file names unquoted.
  const top = git(root, ["rev-parse", "--show-toplevel"]) || root;
  const tracked = git(top, ["diff", "--name-only", "--no-renames", "-z", mb]) ?? "";
  const untracked = git(top, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? "";
  return [...new Set(`${tracked}\0${untracked}`.split("\0").filter(Boolean))].sort();
}

/** Read and validate a fences config: {agents: {name: [globs]}, living?: {code, context}}. */
export function parseFences(text) {
  const c = JSON.parse(text);
  if (!c || typeof c.agents !== "object" || !Object.keys(c.agents).length)
    throw new Error('the fences config needs "agents": {"<agent>": ["<folder>/**", …]}');
  for (const [name, globs] of Object.entries(c.agents))
    if (!Array.isArray(globs) || !globs.length || globs.some((g) => typeof g !== "string"))
      throw new Error(`agents.${name} is a list of path globs`);
  if (c.accounts !== undefined) {
    if (!c.accounts || typeof c.accounts !== "object")
      throw new Error('"accounts" maps an account login to an agent');
    for (const [login, agent] of Object.entries(c.accounts))
      if (!c.agents[String(agent)])
        throw new Error(`accounts.${login} names an unknown agent "${agent}"`);
  }
  return {
    agents: c.agents,
    accounts: c.accounts ?? {},
    living: {
      code: c.living?.code ?? ["src/**", "app/**", "lib/**"],
      context: c.living?.context ?? ["specs/**", "design/**", "CODEMAP.md", "docs/code-map.md"],
    },
  };
}

/** Does the agent's change stay inside its own folders? */
/**
 * The agent a pull request speaks for, from the account that opened it (which its author
 * cannot change) through fences.json "accounts"; an explicit agent name is used as given.
 */
export function agentFor(fences, { agent, account }) {
  if (agent) return agent;
  const a = account ? fences.accounts[account] : undefined;
  if (!a)
    throw new Error(
      `account "${account ?? ""}" is not mapped to an agent in fences.json "accounts"`,
    );
  return a;
}

export function fenceCheck(files, fences, agent) {
  const own = fences.agents[agent];
  if (!own)
    throw new Error(
      `no fence for agent "${agent}"; known: ${Object.keys(fences.agents).join(", ")}`,
    );
  const outside = files.filter((f) => !matchesAny(f, own));
  return { agent, files: files.length, outside, ok: outside.length === 0 };
}

/** Living context: code that changed must come with its specs, design or code map in the same diff. */
export function livingCheck(files, fences) {
  const code = files.filter((f) => matchesAny(f, fences.living.code));
  const context = files.filter((f) => matchesAny(f, fences.living.context));
  return { code, context, ok: code.length === 0 || context.length > 0 };
}

const USAGE_HEADER = "timestamp,issue,phase,agent,tokens,costUsd";
const usageFile = (root) => join(root, ".forge", "sdlc", "usage.csv");
const field = (v, name) => {
  const s = String(v ?? "");
  if (!/^[A-Za-z0-9#._-]{1,40}$/.test(s))
    throw new Error(`--${name} is 1 to 40 letters, digits or . _ - #`);
  return s;
};

/** Append one phase's token and cost record to .forge/sdlc/usage.csv. */
export function usageAdd(root, { issue, phase, agent, tokens, cost, now = Date.now() }) {
  const t = Number(tokens);
  const c = Number(cost);
  if (!Number.isInteger(t) || t < 0) throw new Error("--tokens is a whole number of 0 or more");
  if (!Number.isFinite(c) || c < 0) throw new Error("--cost is a number of US dollars, 0 or more");
  const row = [
    new Date(now).toISOString(),
    field(issue, "issue"),
    field(phase, "phase"),
    field(agent, "agent"),
    t,
    c,
  ].join(",");
  const file = usageFile(root);
  mkdirSync(join(file, ".."), { recursive: true });
  // Append, never rewrite: two phases logging at once must not lose a row.
  if (!existsSync(file)) writeFileSync(file, `${USAGE_HEADER}\n`, { flag: "a" });
  appendFileSync(file, `${row}\n`);
  return { file, row };
}

/**
 * Tokens and cost per issue and phase, from the usage file.
 * @param {string} root
 * @param {{issue?: string}} [o]
 */
export function usageReport(root, { issue } = {}) {
  const file = usageFile(root);
  if (!existsSync(file)) return { file, rows: 0, issues: [] };
  const rows = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .slice(1)
    .filter(Boolean)
    .map((l) => l.split(","))
    .filter((c) => c.length >= 6 && (!issue || c[1] === String(issue)));
  const byIssue = new Map();
  for (const [, iss, phase, , tok, cost] of rows) {
    const i = byIssue.get(iss) ?? { issue: iss, tokens: 0, costUsd: 0, phases: new Map() };
    const p = i.phases.get(phase) ?? { phase, tokens: 0, costUsd: 0 };
    p.tokens += Number(tok) || 0;
    p.costUsd += Number(cost) || 0;
    i.tokens += Number(tok) || 0;
    i.costUsd += Number(cost) || 0;
    i.phases.set(phase, p);
    byIssue.set(iss, i);
  }
  const round = (n) => Math.round(n * 1e4) / 1e4;
  return {
    file,
    rows: rows.length,
    issues: [...byIssue.values()].map((i) => ({
      issue: i.issue,
      tokens: i.tokens,
      costUsd: round(i.costUsd),
      phases: [...i.phases.values()].map((p) => ({ ...p, costUsd: round(p.costUsd) })),
    })),
  };
}

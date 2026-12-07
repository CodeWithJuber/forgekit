// forge ship — the text it writes: the pull-request title and body, the automatic commit
// message, and what it reads back from CI (check states, the failing step's command). Pure:
// no git, no gh, no filesystem, so every rule here is tested on strings.
import { BRAND } from "./brand.js";
import { foldFragments, splitSections } from "./changelog_fragments.js";
import { stripHtmlComments } from "./squeeze_filters.js";
import { isTestFile } from "./test_files.js";

// ── pull request ─────────────────────────────────────────────────────────────────────

/** Subjects that describe ship's own follow-up commits, not the change. */
const NOT_A_TITLE = /^(?:fix\(ci\):|wip\b|fixup!|squash!|amend!)/i;
const TITLE_MAX = 120;

/**
 * The PR title: the subject of the branch's first commit that describes the change (its own
 * `fix(ci):` follow-ups and fixup commits never do), else a title made from the branch name.
 * @param {string[]} subjects commit subjects, oldest first
 * @param {string} branch
 */
export function prTitle(subjects, branch) {
  const real = subjects.map((s) => String(s ?? "").trim()).filter(Boolean);
  const pick =
    real.find((s) => !NOT_A_TITLE.test(s)) ??
    real[0] ??
    String(branch)
      .replace(/^ship\//, "")
      .replace(/[-_/]+/g, " ")
      .trim();
  return pick.length > TITLE_MAX ? `${pick.slice(0, TITLE_MAX - 1).trimEnd()}…` : pick;
}

/**
 * The headings of a pull-request template, each with the template text under it (HTML
 * comments removed: they are instructions to the author, not content).
 * @param {string} text
 * @returns {{lead: string, sections: {level: number, title: string, body: string}[]}}
 */
export function templateSections(text) {
  // To a fixed point: one pass can splice a new `<!--` together (`<!<!-- x -->--`).
  const clean = stripHtmlComments(String(text ?? "").replace(/\r\n/g, "\n"));
  /** @type {{level: number, title: string, body: string}[]} */
  const sections = [];
  const lead = [];
  let fence = false;
  for (const line of clean.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) fence = !fence;
    const m = fence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) sections.push({ level: m[1].length, title: m[2], body: "" });
    else if (sections.length) sections[sections.length - 1].body += `${line}\n`;
    else lead.push(line);
  }
  for (const s of sections) s.body = s.body.trim();
  return { lead: lead.join("\n").trim(), sections };
}

// Which template heading takes which part of the body. Files are tested first ("Files
// changed" would otherwise read as a summary), then checks ("Checklist" is not a check run).
/** @type {[string, RegExp][]} */
const PART_RULES = [
  ["files", /\bfiles?\b|\baffected\b|\bscope\b/i],
  ["checks", /\btest(?:s|ing|ed)?\b|\bverif\w*|\bchecks\b|\bvalidation\b|\bqa\b|\bci\b/i],
  [
    "summary",
    /summary|description|overview|what|changes\b|change log|changelog|motivation|context|why|about/i,
  ],
];
const PART_TITLES = { summary: "Summary", checks: "Checks", files: "Files changed" };

const STATUS_WORD = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
};
const FILES_MAX = 60;

/**
 * @typedef {{name: string, command: string, ok: boolean, code?: number, ms?: number}} CheckResult
 * @typedef {{checks?: CheckResult[], scanned?: number, note?: string}} GateSummary
 * @typedef {{status: string, path: string, from?: string}} FileChange
 */

/** @param {{file: string, text: string}[]} fragments @param {string[]} subjects */
function summaryPart(fragments, subjects) {
  if (fragments.length) return foldFragments("", fragments);
  const real = subjects.filter((s) => s && !NOT_A_TITLE.test(s));
  return (real.length ? real : subjects).map((s) => `- ${s}`).join("\n");
}

/** @param {GateSummary|null} gate */
function checksPart(gate) {
  const lines = [];
  for (const c of gate?.checks ?? []) {
    const time = typeof c.ms === "number" ? `, ${(c.ms / 1000).toFixed(1)}s` : "";
    lines.push(`- ${c.ok ? "✓" : "✗"} \`${c.command}\` (${c.name}${time})`);
  }
  if (!gate?.checks?.length)
    lines.push(
      `- no checks configured or detected (set \`ship.checks\` in the ${BRAND.cli} config)`,
    );
  if (typeof gate?.scanned === "number")
    lines.push(`- ✓ secret scan of ${gate.scanned} changed file(s): no credentials`);
  return lines.join("\n");
}

/** @param {FileChange[]} files */
function filesPart(files) {
  if (!files.length) return "- none";
  const shown = files.slice(0, FILES_MAX).map((f) => {
    const word = STATUS_WORD[f.status?.[0]] ?? "changed";
    return f.from ? `- \`${f.from}\` → \`${f.path}\` (${word})` : `- \`${f.path}\` (${word})`;
  });
  if (files.length > FILES_MAX) shown.push(`- … and ${files.length - FILES_MAX} more`);
  return shown.join("\n");
}

/**
 * The PR body: the branch's changelog.d fragments (else its commit subjects), the gate's
 * results and the files changed. With a repository PR template, its headings are mirrored in
 * order: each part goes under the first heading that asks for it, a heading no part fits keeps
 * the template's own text (a checklist), and a part no heading asked for follows at the end.
 * @param {{fragments?: {file: string, text: string}[], subjects?: string[], gate?: GateSummary|null,
 *   files?: FileChange[], template?: string|null}} input
 */
export function composePrBody({
  fragments = [],
  subjects = [],
  gate = null,
  files = [],
  template = null,
} = {}) {
  const parts = {
    summary: summaryPart(fragments, subjects),
    checks: checksPart(gate),
    files: filesPart(files),
  };
  const out = [];
  const placed = new Set();
  if (template?.trim()) {
    const t = templateSections(template);
    if (t.lead) out.push(t.lead);
    for (const s of t.sections) {
      const rule = PART_RULES.find(([part, re]) => !placed.has(part) && re.test(s.title));
      const part = rule?.[0];
      if (part) placed.add(part);
      out.push(`${"#".repeat(s.level)} ${s.title}\n\n${part ? parts[part] : s.body}`.trim());
    }
  }
  for (const part of ["summary", "checks", "files"])
    if (!placed.has(part)) out.push(`## ${PART_TITLES[part]}\n\n${parts[part]}`);
  out.push(`---\n_Opened with \`${BRAND.cli} ship\`._`);
  return `${out.join("\n\n")}\n`;
}

// ── commit message ───────────────────────────────────────────────────────────────────

/** Keep a Changelog section → conventional commit type. */
const TYPE_OF = {
  Added: "feat",
  Changed: "feat",
  Deprecated: "chore",
  Removed: "refactor",
  Fixed: "fix",
  Security: "fix",
};
const SUBJECT_MAX = 72;
const DOC_PATH = /\.(?:md|mdx|rst|txt|adoc)$|^docs\//i;
const MANIFEST =
  /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.(?:toml|lock)|go\.(?:mod|sum)|pyproject\.toml|requirements[^/]*\.txt|poetry\.lock|uv\.lock)$/;

/** One changelog entry as a commit description: its bold lead, else its first sentence. */
function describeEntry(text) {
  const first = String(text)
    .split(/\n\s*\n|\n-\s/)[0]
    .replace(/^\s*-\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  const bold = /^\*\*(.+?)\*\*/.exec(first);
  let d = (bold ? bold[1] : first.split(/(?<=[a-z0-9)`])\.\s/)[0]).replace(/\*\*/g, "");
  d = d.replace(/[.:;,\s]+$/, "").trim();
  if (/^[A-Z][a-z]/.test(d)) d = d[0].toLowerCase() + d.slice(1);
  return d;
}

/** Cut a subject at a word boundary so it fits `max` characters. */
function fit(subject, max = SUBJECT_MAX) {
  if (subject.length <= max) return subject;
  const cut = subject.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return (space > max / 2 ? cut.slice(0, space) : subject.slice(0, max)).replace(/[\s,;:.-]+$/, "");
}

/** The module a set of paths is about, when they are all about one (`src/ship.js`,
 *  `src/ship_text.js` and `test/ship.test.js` → `ship`). */
export function commitScope(paths) {
  const names = new Set();
  for (const p of paths) {
    if (DOC_PATH.test(p) || p.startsWith("changelog.d/") || p.startsWith(".")) continue;
    const base = p.split("/").pop() ?? "";
    const stem = base
      .replace(/\.[^.]+$/, "")
      .replace(/\.(?:test|spec)$/i, "")
      .replace(/^test_|_test$/i, "");
    const head = stem.split(/[_.-]/)[0].toLowerCase();
    if (head) names.add(head);
  }
  if (names.size !== 1) return "";
  const [only] = names;
  return /^[a-z][a-z0-9]{0,23}$/.test(only) ? only : "";
}

/** @param {string[]} paths */
function typeOfPaths(paths) {
  if (!paths.length) return "chore";
  if (paths.every((p) => DOC_PATH.test(p))) return "docs";
  if (paths.every((p) => isTestFile(p))) return "test";
  if (paths.every((p) => p.startsWith(".github/"))) return "ci";
  if (paths.every((p) => MANIFEST.test(p))) return "build";
  return "chore";
}

/** @param {string[]} paths */
function describePaths(paths) {
  if (paths.length === 1) return `update ${paths[0]}`;
  const dirs = paths.map((p) => p.split("/").slice(0, -1));
  const common = [];
  for (let i = 0; dirs.every((d) => d.length > i && d[i] === dirs[0][i]); i++)
    common.push(dirs[0][i]);
  return `update ${paths.length} files${common.length ? ` in ${common.join("/")}/` : ""}`;
}

/**
 * The `--commit-auto` message: a conventional subject. With a changelog.d fragment the type
 * comes from its first section (Added → feat, Fixed → fix, …) and the description from its
 * first entry; without one, both come from the changed paths.
 * @param {{fragments?: {file: string, text: string}[], paths?: string[]}} input
 */
export function autoCommitMessage({ fragments = [], paths = [] } = {}) {
  const scope = commitScope(paths);
  const tag = (type) => `${type}${scope ? `(${scope})` : ""}`;
  for (const { text } of fragments) {
    const { sections } = splitSections(text);
    const [first] = sections;
    if (!first) continue;
    const [name, body] = first;
    const desc = describeEntry(body);
    if (desc) return fit(`${tag(TYPE_OF[name] ?? "chore")}: ${desc}`);
  }
  return fit(`${tag(typeOfPaths(paths))}: ${describePaths(paths)}`);
}

/**
 * `message` with the repository's attribution lines appended as trailers, each once.
 * @param {string} message
 * @param {unknown} lines `ship.attribution` from the config: a string or a list of strings
 */
export function withAttribution(message, lines) {
  const list = (Array.isArray(lines) ? lines : typeof lines === "string" ? [lines] : [])
    .filter((l) => typeof l === "string")
    .map((l) => l.replace(/[\r\n]+/g, " ").trim())
    .filter(Boolean);
  const body = String(message).trimEnd();
  const have = new Set(body.split("\n").map((l) => l.trim()));
  const add = [...new Set(list)].filter((l) => !have.has(l));
  return add.length ? `${body}\n\n${add.join("\n")}\n` : `${body}\n`;
}

// ── CI ───────────────────────────────────────────────────────────────────────────────

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED", "PASS", "PASSED"]);
const FAILED = new Set([
  "FAILURE",
  "FAIL",
  "FAILED",
  "ERROR",
  "CANCELLED",
  "CANCELED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

/**
 * A check's state from `gh pr checks --json state`: passed, failed or still pending. Anything
 * unknown is pending: waiting on it is safe, and the timeout bounds the wait.
 * @param {unknown} state
 * @returns {"pass"|"fail"|"pending"}
 */
export function checkOutcome(state) {
  const s = String(state ?? "").toUpperCase();
  if (PASSED.has(s)) return "pass";
  if (FAILED.has(s)) return "fail";
  return "pending";
}

/** A GitHub Actions log line without its `<job>\t<step>\t<timestamp> ` prefix. */
export function stripActionsPrefix(line) {
  return String(line).replace(
    /^[^\t\n]*\t[^\t\n]*\t\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/,
    "",
  );
}

const RUNNER =
  /^(?:npm|npx|pnpm|yarn|bun|node|deno|pytest|python3?|tox|nox|uv|cargo|go|make|just|mvn|gradle|\.\/gradlew|dotnet|bundle|rake|composer|swift)$/;
const SHELL_CHARS = /[|&;<>`$\\]/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A command that reproduces a failed check locally, or null. First the failing step's own
 * command from the log (Actions prints `##[group]Run <command>` above each step), when it is
 * a plain runner invocation; else the gate check whose name the check's name contains.
 * @param {string} name the CI check's name
 * @param {string} log the failing job's log
 * @param {{name: string, command: string}[]} checks the gate's checks
 * @returns {string|null}
 */
export function inferRepro(name, log, checks = []) {
  for (const raw of String(log ?? "").split("\n")) {
    const m = /##\[group\]Run (.+)$/.exec(raw);
    if (!m) continue;
    const cmd = m[1].trim();
    if (cmd && !SHELL_CHARS.test(cmd) && RUNNER.test(cmd.split(/\s+/)[0])) return cmd;
  }
  const n = String(name ?? "").toLowerCase();
  const hit = checks
    .filter((c) => c.name && new RegExp(`\\b${escapeRe(c.name.toLowerCase())}\\b`).test(n))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return hit ? hit.command : null;
}

/** POSIX-quoted arguments, for printing a command a person can paste. Display only: ship
 *  itself never runs a command through a shell. */
export function shellQuote(args) {
  return args
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`))
    .join(" ");
}

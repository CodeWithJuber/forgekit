// forge md — the Markdown files an agent works from, as one chain: context and rules
// (AGENTS.md, CLAUDE.md), reusable skills (SKILL.md), then what to build (spec.md), how (plan.md)
// and the steps (tasks.md). For each file: whether it is there, whether this repository needs it,
// and what is wrong with it. Not every project needs all six; a missing optional file is not a
// finding. Sources for the checks:
//   - AGENTS.md: agents run the build and test commands it names, so a named command must exist
//     (agents.md);
//   - CLAUDE.md: kept short (Claude Code's docs suggest under about 200 lines), and when AGENTS.md
//     is there too, it imports it with `@AGENTS.md` instead of copying it, so the two cannot drift
//     (Claude Code docs, "Share one file with other coding tools");
//   - SKILL.md: a `name` that matches its folder and a `description` (the Agent Skills format);
//   - spec, plan, tasks: `forge sdlc analyze` for each change in flight.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { discoverSkills, parseSkillFile } from "./skill_audit.js";

export const CLAUDE_MD_LINES = 200;

const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

/**
 * The commands AGENTS.md names in code spans or fenced blocks that point at the repository's own
 * scripts: `npm run x`, `npm test`, `pnpm x`, `yarn x`, `bun run x`, `make x`.
 * @param {string} text
 */
export function namedCommands(text) {
  const spans = [
    ...text.matchAll(/`([^`\n]+)`/g),
    ...text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm),
  ].flatMap((m) => m[1].split(/\n|&&|;|\|\|/));
  const out = [];
  for (const raw of spans) {
    const s = raw.trim().replace(/^\$\s+/, "");
    let m = s.match(/^(npm|pnpm|bun|yarn) run ([\w:.-]+)/);
    if (m) out.push({ tool: "npm", name: m[2], text: s });
    else if ((m = s.match(/^(npm|pnpm|yarn|bun) (test|start)\b/)))
      out.push({ tool: "npm", name: m[2], text: s });
    else if ((m = s.match(/^(pnpm|yarn) ([\w:.-]+)$/)) && !BUILTINS.has(m[2]))
      out.push({ tool: "npm", name: m[2], text: s });
    else if ((m = s.match(/^make\b((?:\s+-\S+(?:\s+(?=-)|\s+\S+(?=\s))?)*)\s+([A-Za-z_][\w.-]*)/)))
      // Flags (-j4, -C dir) are skipped; the first plain word after them is the target.
      out.push({ tool: "make", name: m[2], text: s });
  }
  return out.filter((c, i, a) => a.findIndex((x) => x.tool === c.tool && x.name === c.name) === i);
}

/** pnpm and yarn commands that are the tool's own, not a package script. */
const BUILTINS = new Set(
  "install i add remove dlx exec update upgrade audit init create cache config link unlink outdated why list ls pack publish store env dedupe prune rebuild patch import fetch help version workspace workspaces info login logout set plugin".split(
    " ",
  ),
);

/** Every package.json script in the repository root and its workspace packages. */
function allScripts(root) {
  const names = new Set();
  const add = (file) => {
    try {
      for (const k of Object.keys(JSON.parse(read(file) ?? "{}").scripts ?? {})) names.add(k);
    } catch {}
  };
  add(join(root, "package.json"));
  // Workspace packages (npm, yarn, pnpm): the usual folders, one level down.
  for (const dir of ["packages", "apps", "libs", "services"]) {
    let entries = [];
    try {
      entries = readdirSync(join(root, dir));
    } catch {}
    for (const e of entries.slice(0, 200)) add(join(root, dir, e, "package.json"));
  }
  return names;
}

/** Whether a named command exists: a package.json script, or a Makefile target. */
function commandExists(root, c) {
  if (c.tool === "npm") return allScripts(root).has(c.name);
  const mk = read(join(root, "Makefile")) ?? read(join(root, "makefile")) ?? "";
  // A target may share its line with others ("build test: deps").
  const name = c.name.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
  return new RegExp(`^(?:[^:#\\n=]*\\s)?${name}(?:\\s[^:#\\n=]*)?:(?!=)`, "m").test(mk);
}

/** The agents besides Claude Code that work in this repository, from forge's config or their files. */
function otherAgents(root) {
  const found = new Set();
  try {
    const cfg = JSON.parse(read(join(root, ".forge", "forge.config.json")) ?? "{}");
    for (const t of Array.isArray(cfg.tools) ? cfg.tools : [])
      if (t !== "claude") found.add(String(t));
  } catch {}
  const markers = [
    [".codex", "codex"],
    ["GEMINI.md", "gemini"],
    [".gemini", "gemini"],
    [".cursor", "cursor"],
    [".cursorrules", "cursor"],
    [".github/copilot-instructions.md", "copilot"],
    [".kimi", "kimi"],
  ];
  for (const [path, name] of markers) if (existsSync(join(root, path))) found.add(name);
  return [...found].sort();
}

/** Paragraphs of 80 characters or more that two texts share word for word. */
function sharedParagraphs(a, b) {
  const paras = (t) =>
    new Set(
      t
        .split(/\n\s*\n/)
        .map((p) => p.replace(/\s+/g, " ").trim())
        .filter((p) => p.length >= 80),
    );
  const pb = paras(b);
  return [...paras(a)].filter((p) => pb.has(p));
}

/**
 * The whole chain for a repository.
 * @param {string} root
 * @param {{analyze?: (root: string, change: string) => {counts: Record<string, number>}}} [o]
 */
export function mdChain(root, { analyze } = {}) {
  /** @type {{file: string, role: string, present: boolean, needed: "yes"|"optional"|"no", findings: {level: "error"|"warn"|"info", message: string}[]}[]} */
  const rows = [];
  const agentsMd = read(join(root, "AGENTS.md"));
  const claudeMd = read(join(root, "CLAUDE.md"));
  const usesClaude = claudeMd !== null || existsSync(join(root, ".claude"));
  // Other agents read AGENTS.md: forge's tools list names one, or one of their files is here.
  const others = otherAgents(root);

  // AGENTS.md: the shared project instructions every coding agent reads.
  const agents = {
    file: "AGENTS.md",
    role: `project instructions for every agent${others.length ? ` (${others.join(", ")} read${others.length === 1 ? "s" : ""} it)` : ""}`,
    present: agentsMd !== null,
    // Needed when another agent works here, or when there is no CLAUDE.md either; a repository
    // only Claude Code works in is served by CLAUDE.md alone.
    needed: /** @type {"yes"|"optional"} */ (
      others.length || claudeMd === null ? "yes" : "optional"
    ),
    findings: /** @type {{level: "error"|"warn"|"info", message: string}[]} */ ([]),
  };
  if (agentsMd !== null) {
    for (const c of namedCommands(agentsMd))
      if (!commandExists(root, c))
        agents.findings.push({
          level: "error",
          message: `names \`${c.text}\`, but ${c.tool === "npm" ? `package.json has no "${c.name}" script` : `the Makefile has no ${c.name} target`}`,
        });
    if (!namedCommands(agentsMd).length)
      agents.findings.push({
        level: "warn",
        message: "names no build or test command; agents run the ones it gives",
      });
  } else if (claudeMd === null) {
    agents.findings.push({
      level: "warn",
      message:
        "no AGENTS.md or CLAUDE.md: agents start with no project rules (`forge init` writes both)",
    });
  }
  rows.push(agents);

  // CLAUDE.md: Claude Code's project instructions.
  const claude = {
    file: "CLAUDE.md",
    role: "Claude Code instructions",
    present: claudeMd !== null,
    needed: /** @type {"yes"|"optional"} */ (usesClaude && agentsMd === null ? "yes" : "optional"),
    findings: [],
  };
  if (claudeMd !== null) {
    const lines = claudeMd.split("\n").length;
    if (lines > CLAUDE_MD_LINES)
      claude.findings.push({
        level: "warn",
        message: `${lines} lines; it loads every session, so keep it under about ${CLAUDE_MD_LINES} and move task-specific rules into skills`,
      });
    if (agentsMd !== null) {
      if (!/^@AGENTS\.md\s*$/m.test(claudeMd)) {
        const shared = sharedParagraphs(claudeMd, agentsMd);
        claude.findings.push({
          level: shared.length ? "error" : "warn",
          message: shared.length
            ? `copies ${shared.length} paragraph(s) of AGENTS.md instead of importing it: add \`@AGENTS.md\` and keep only Claude-specific rules here`
            : "does not import AGENTS.md: add `@AGENTS.md` so both files stay one source",
        });
      }
    }
  } else if (agentsMd !== null && usesClaude) {
    claude.findings.push({
      level: "info",
      message: "no CLAUDE.md: Claude Code reads AGENTS.md as the project instructions",
    });
  }
  rows.push(claude);

  // SKILL.md: reusable capabilities.
  const skillDirs = [".claude/skills", ".agents/skills", "skills"]
    .map((d) => join(root, d))
    .filter((d) => existsSync(d));
  const skills = discoverSkills(skillDirs);
  const skill = {
    file: "SKILL.md",
    role: `reusable capabilities (${skills.length} skill${skills.length === 1 ? "" : "s"})`,
    present: skills.length > 0,
    needed: /** @type {const} */ ("optional"),
    findings: [],
  };
  for (const s of skills) {
    const { meta } = parseSkillFile(read(join(s.dir, "SKILL.md")) ?? "");
    const folder = basename(s.dir);
    if (!meta.name)
      skill.findings.push({ level: "error", message: `${folder}: no name in the frontmatter` });
    else if (meta.name !== folder)
      skill.findings.push({
        level: "warn",
        message: `${folder}: its name is "${meta.name}", not its folder's`,
      });
    if (!String(meta.description ?? "").trim())
      skill.findings.push({
        level: "error",
        message: `${folder}: no description, so no agent knows when to load it`,
      });
  }
  rows.push(skill);

  // spec.md, plan.md, tasks.md: one set per change in flight (forge sdlc).
  const intent = join(root, "intent");
  /** @type {string[]} */
  let changes = [];
  try {
    changes = readdirSync(intent).filter((d) => {
      try {
        return statSync(join(intent, d)).isDirectory() && existsSync(join(intent, d, "intent.md"));
      } catch {
        return false;
      }
    });
  } catch {}
  for (const [file, role] of [
    ["spec.md", "what to build"],
    ["plan.md", "how to build it"],
    ["tasks.md", "the steps"],
  ]) {
    const have = changes.filter((c) => existsSync(join(intent, c, file)));
    const row = {
      file,
      role: `${role}${changes.length ? ` (${have.length} of ${changes.length} change(s))` : ""}`,
      present: have.length > 0,
      needed: /** @type {"yes"|"no"} */ (changes.length ? "yes" : "no"),
      findings: /** @type {{level: "error"|"warn"|"info", message: string}[]} */ ([]),
    };
    for (const c of changes.filter((x) => !have.includes(x)))
      row.findings.push({
        level: "warn",
        message: `${c} has no ${file} yet (\`forge sdlc ${file.replace(".md", "")} ${c}\`)`,
      });
    rows.push(row);
  }
  if (analyze)
    for (const c of changes) {
      if (!existsSync(join(intent, c, "spec.md")) || !existsSync(join(intent, c, "plan.md")))
        continue;
      try {
        const r = analyze(root, c);
        if (r.counts.CRITICAL)
          rows
            .find((x) => x.file === "spec.md")
            ?.findings.push({
              level: "error",
              message: `${c}: ${r.counts.CRITICAL} CRITICAL gap(s) between spec, plan and tasks (\`forge sdlc analyze ${c}\`)`,
            });
      } catch {}
    }
  const errors = rows.flatMap((r) => r.findings).filter((f) => f.level === "error").length;
  const missing = rows.filter((r) => r.needed === "yes" && !r.present).map((r) => r.file);
  return { rows, errors, missing, ok: errors === 0 && missing.length === 0 };
}

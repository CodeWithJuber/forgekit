// forge config audit — the risk in the agent's OWN configuration. `forge scan <path>` vets a
// skill or MCP file someone hands you, as text; this reads the settings the agents on this
// machine already run with (Claude Code, Cursor, Gemini CLI, Codex, VS Code) and checks their
// STRUCTURE: which permission rule, hook command or MCP server entry carries the risk, at which
// JSON pointer, with the offending value as evidence and any secret in it masked.
//
// Read-only by construction: no file is written and nothing a config names is ever run. The
// only subprocess is `git check-ignore`, for the "is this file kept out of git" check.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative } from "node:path";
import { scanInjection } from "./injection.js";
import { shannonEntropy } from "./math.js";
import { parseJsonc } from "./scope.js";
import { hasSecret, redactSecrets } from "./secrets.js";
import { heuristicScan } from "./skillgate.js";
import { toPosix } from "./util.js";

/**
 * @typedef {"critical"|"high"|"medium"|"low"} Severity
 * @typedef {{id: string, severity: Severity, file: string, pointer: string, evidence: string,
 *   why: string, fix: string}} Finding
 * @typedef {{path: string, kind: string, parsed: boolean}} AuditedFile
 * @typedef {(id: string, pointer: string, evidence: string, why?: string) => void} Add
 */

/** Every finding the audit can report: its stable id, severity, and the why and fix it prints. */
export const CHECKS = {
  "perm.bypass-mode": {
    severity: "critical",
    why: "every tool call runs without a permission prompt",
    fix: 'use a mode that asks (Claude Code "default" or "acceptEdits", Codex approval_policy "on-request") and allow specific rules',
  },
  "perm.bash-any": {
    severity: "critical",
    why: "any shell command runs without asking",
    fix: "allow the exact commands this repo needs, e.g. Bash(npm test)",
  },
  "perm.skip-danger-prompt": {
    severity: "high",
    why: "the warning before bypass-permissions mode is switched off",
    fix: "remove skipDangerousModePermissionPrompt",
  },
  "perm.bash-interpreter": {
    severity: "high",
    why: "this wildcard lets the agent fetch or run arbitrary code without asking",
    fix: 'allow the full command (Bash(node scripts/build.js)) or move the rule to "ask"',
  },
  "perm.write-outside-repo": {
    severity: "high",
    why: "the agent can write files outside this repository without asking (shell rc files, ~/.ssh, other repos)",
    fix: "scope the rule to repository paths, e.g. Edit(src/**)",
  },
  "perm.secret-read": {
    severity: "high",
    why: "credential files are readable without asking",
    fix: "remove the rule and deny the path instead, e.g. permissions.deny: Read(~/.ssh/**)",
  },
  "perm.allow-denied": {
    severity: "medium",
    why: "a deny rule matches this allow, and deny wins",
    fix: "remove the allow entry so the file reads the way it behaves",
  },
  "perm.auto-approve-mcp": {
    severity: "medium",
    why: "every server in the repo's .mcp.json starts without approval, including one a pull request adds",
    fix: "remove enableAllProjectMcpServers and approve servers by name (enabledMcpjsonServers)",
  },
  "hook.pipe-to-shell": {
    severity: "critical",
    why: "the hook downloads code and pipes it into an interpreter every time it fires",
    fix: "vendor the script into the repo, review it, and call it by path",
  },
  "hook.eval-fetched": {
    severity: "critical",
    why: "the hook evaluates content fetched from the network every time it fires",
    fix: "vendor the script into the repo, review it, and call it by path",
  },
  "hook.decode-exec": {
    severity: "critical",
    why: "the hook decodes an opaque payload and executes it",
    fix: "replace it with the readable script it decodes to, kept in the repo",
  },
  "hook.world-writable": {
    severity: "high",
    why: "the command uses a path outside the repo and home that any local user can create or replace",
    fix: "move the script into the repository or your home directory",
  },
  "hook.network": {
    severity: "medium",
    why: "the command reaches the network every time it fires",
    fix: "confirm the host is yours and that nothing from the agent's context is sent to it",
  },
  "mcp.shell-download": {
    severity: "critical",
    why: "the server's start command downloads code and runs it in a shell",
    fix: "pin the package and start it directly (command + args), without a shell",
  },
  "mcp.unpinned-runner": {
    severity: "high",
    why: "every start runs whatever version was published last (supply chain)",
    fix: "pin an exact version: pkg@1.2.3 for npx/bunx, pkg==1.2.3 for uvx",
  },
  "mcp.plain-http": {
    severity: "high",
    why: "requests, and any credential they carry, cross the network unencrypted",
    fix: "use https:// (plain http only for localhost)",
  },
  "mcp.literal-secret": {
    severity: "critical",
    why: "a credential is stored in the config file as plain text",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the reference syntax the config itself uses
    fix: 'reference it from the environment instead ("${VAR}"; VS Code "${env:VAR}") and rotate this one',
  },
  "mcp.duplicate-name": {
    severity: "medium",
    why: "the same server name has two different definitions",
    fix: "rename one, or remove the stale definition",
  },
  "env.literal-secret": {
    severity: "critical",
    why: "a credential sits in plain text in the settings' env block",
    fix: "set it in your shell environment or a secret manager instead, and rotate this one",
  },
  "file.local-not-ignored": {
    severity: "high",
    why: "settings.local.json holds personal permissions and is meant to stay out of git",
    fix: "add .claude/settings.local.json to .gitignore (git rm --cached it if it is tracked)",
  },
  "file.secret-not-ignored": {
    severity: "high",
    why: "this file holds a literal credential and can be committed and pushed",
    fix: "move the secret out or gitignore the file; rotate the credential if it was ever committed",
  },
  "file.unparsed": {
    severity: "low",
    why: "the file could not be parsed, so its settings were not audited",
    fix: "fix the syntax; the agent may be ignoring this file too",
  },
  "instructions.turn-marker": {
    severity: "critical",
    why: "an instruction file carries forged conversation markers (a system-reminder tag, ChatML or Llama turn tokens), which make the text after them read as the harness or the user",
    fix: "remove them; to document one, put it inside a fenced code block",
  },
  "instructions.injection": {
    severity: "high",
    why: "an instruction file tells the agent to ignore its earlier or system instructions, or carries a fake tool call",
    fix: "remove the line, or quote it as an example inside a fenced code block",
  },
  "instructions.hidden-text": {
    severity: "high",
    why: "an instruction file holds invisible or direction-changing characters, so what the agent reads differs from what a reviewer sees",
    fix: "delete the invisible characters (zero-width, bidi controls, tag characters) and review the text around them",
  },
  "instructions.risky-command": {
    severity: "high",
    why: "an instruction file tells the agent to run a command that fetches and runs code, exfiltrates a credential or deletes outside the repo",
    fix: "remove it, or replace it with the exact, reviewed command the task needs",
  },
};

/** Instruction files the agents read as their own rules: memory, rules, agents, commands, skills. */
const INSTRUCTIONS = [
  { base: "root", rel: "CLAUDE.md" },
  { base: "root", rel: "CLAUDE.local.md" },
  { base: "root", rel: ".claude/CLAUDE.md" },
  { base: "root", rel: "AGENTS.md" },
  { base: "root", rel: "GEMINI.md" },
  { base: "root", rel: ".cursorrules" },
  { base: "root", rel: ".windsurfrules" },
  { base: "root", rel: ".github/copilot-instructions.md" },
  { base: "root", dir: ".claude/agents", ext: ".md" },
  { base: "root", dir: ".claude/commands", ext: ".md" },
  { base: "root", dir: ".claude/skills", skill: true },
  { base: "root", dir: ".cursor/rules", ext: ".mdc" },
  { base: "home", rel: ".claude/CLAUDE.md" },
  { base: "home", rel: ".codex/AGENTS.md" },
  { base: "home", rel: ".gemini/GEMINI.md" },
  { base: "home", dir: ".claude/agents", ext: ".md" },
  { base: "home", dir: ".claude/commands", ext: ".md" },
  { base: "home", dir: ".claude/skills", skill: true },
];
const MAX_INSTRUCTION_FILES = 300;
const MAX_INSTRUCTION_BYTES = 1_000_000;
// Characters that hide text from a person but not from an agent: the zero-width space, bidi
// embeddings, overrides and isolates (Trojan Source), the word joiner and invisible operators,
// a byte-order mark inside the text, and Unicode tag characters. The zero-width joiner and
// non-joiner and the left/right marks are left out: Persian, Hindi, Arabic and emoji need them.
const HIDDEN = /[\u200b\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/u;
// What HIDDEN must not see, kept the same length so line numbers hold: a byte-order mark at the
// start of the file, and the tag characters of a subdivision flag emoji (England, Scotland, Wales).
const visible = (text) =>
  text
    .replace(/^\ufeff/, " ")
    .replace(/\u{1f3f4}[\u{e0020}-\u{e007e}]{1,12}\u{e007f}/gu, (m) => " ".repeat(m.length));

const STRONG = new Set(["ignore-instructions", "disregard-above", "tool-call"]);

/**
 * Fenced code and inline code blanked (examples are documentation); comments are kept. A fence
 * may be indented (a list item's code block) and runs to the end of the file when it is never
 * closed, as Markdown renders it. An agent reads the raw text either way: this only keeps
 * documented examples from being flagged.
 */
function blankCode(text) {
  const lines = text.split("\n");
  /** @type {{ch: string, len: number} | null} */
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const closes = m && m[1][0] === fence.ch && m[1].length >= fence.len && /^[ \t]*$/.test(m[2]);
      lines[i] = " ".repeat(lines[i].length);
      if (closes) fence = null;
    } else if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      fence = { ch: m[1][0], len: m[1].length };
      lines[i] = " ".repeat(lines[i].length);
    }
  }
  return lines.join("\n").replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));
}

/** The instruction files that exist, as {abs, shown}. */
function instructionFiles(root, home) {
  const out = [];
  const seen = new Set();
  const push = (abs, shown) => {
    const real = realOr(abs);
    if (seen.has(real) || out.length >= MAX_INSTRUCTION_FILES) return;
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size > MAX_INSTRUCTION_BYTES) return;
    } catch {
      return;
    }
    seen.add(real);
    out.push({ abs, shown });
  };
  for (const spec of INSTRUCTIONS) {
    const base = spec.base === "root" ? root : home;
    const shown = (rel) => (spec.base === "root" ? rel : `~/${rel}`);
    if (spec.rel) {
      push(join(base, spec.rel), shown(spec.rel));
      continue;
    }
    const dir = join(base, spec.dir);
    let names = [];
    try {
      names = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const rel = spec.skill ? `${spec.dir}/${name}/SKILL.md` : `${spec.dir}/${name}`;
      if (!spec.skill && !name.endsWith(spec.ext)) continue;
      push(join(base, rel), shown(rel));
    }
  }
  return out;
}

/**
 * Audit the instruction files: injection phrasing and forged turn markers (outside code blocks),
 * hidden characters, and commands that fetch-and-run, exfiltrate or delete outside the repo.
 * @param {string} root
 * @param {string} home
 * @param {(file: string) => Add} addFor
 * @param {AuditedFile[]} files
 */
function auditInstructions(root, home, addFor, files) {
  for (const { abs, shown } of instructionFiles(root, home)) {
    let text;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    files.push({ path: shown, kind: "instructions", parsed: true });
    const add = addFor(shown);
    const prose = blankCode(text);
    const flags = scanInjection(prose);
    const marker = flags.find((f) => f.kind === "turn-marker");
    if (marker) add("instructions.turn-marker", "", show(marker.excerpt));
    // Only the signals no project rule needs: "keep this from the user", "from now on you must"
    // and "the system prompt" all appear in honest rules, so they are left to a reviewer here.
    const other = flags.find((f) => STRONG.has(f.kind));
    if (other) add("instructions.injection", "", show(`${other.kind}: ${other.excerpt}`));
    const hidden = visible(text).match(HIDDEN);
    if (hidden) {
      const at = hidden.index ?? 0;
      const line = text.slice(0, at).split("\n").length;
      add(
        "instructions.hidden-text",
        `line ${line}`,
        `U+${(hidden[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")} at line ${line}`,
      );
    }
    const risky = heuristicScan(prose).find(
      (f) => f.sev === "critical" && !/prompt-injection/.test(f.msg),
    );
    if (risky) add("instructions.risky-command", "", risky.msg);
  }
}

/**
 * A letter grade for the whole audit: F with any critical finding, D with three or more high,
 * C with one or two high, B with any medium, A otherwise.
 * @param {Record<Severity, number>} counts
 */
export function grade(counts) {
  if (counts.critical) return "F";
  if (counts.high >= 3) return "D";
  if (counts.high) return "C";
  if (counts.medium) return "B";
  return "A";
}

/** The configuration files audited, those that exist: where each lives and what kind it is. */
const FILES = [
  { rel: ".claude/settings.json", base: "root", kind: "claude-settings" },
  { rel: ".claude/settings.local.json", base: "root", kind: "claude-settings-local" },
  { rel: ".claude/settings.json", base: "home", kind: "claude-settings" },
  { rel: ".mcp.json", base: "root", kind: "claude-mcp" },
  { rel: ".claude.json", base: "home", kind: "claude-user" },
  { rel: ".cursor/mcp.json", base: "root", kind: "cursor-mcp" },
  { rel: ".cursor/mcp.json", base: "home", kind: "cursor-mcp" },
  { rel: ".gemini/settings.json", base: "root", kind: "gemini-settings" },
  { rel: ".codex/config.toml", base: "home", kind: "codex-config" },
  { rel: ".vscode/mcp.json", base: "root", kind: "vscode-mcp" },
];

const SEVERITIES = /** @type {Severity[]} */ (["critical", "high", "medium", "low"]);

/** An RFC 6901 pointer to the entry the path names. */
const ptr = (...parts) =>
  parts.map((p) => `/${String(p).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
/** @param {unknown} o */
const entries = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.entries(o) : []);
/** @param {unknown} a */
const list = (a) => (Array.isArray(a) ? [...a.entries()] : []);
/** Evidence text: secrets redacted first, then cut to one line. */
const show = (s, n = 160) => {
  const t = redactSecrets(String(s)).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
/** A secret as evidence: its first four characters only. */
const mask = (v) => `${String(v).slice(0, 4)}…`;
/** The real path of `p`; for a path not there yet, its nearest existing ancestor's real path
 *  plus the rest (macOS /var → /private/var, a symlinked TMPDIR). */
const realOr = (p) => {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    return parent === p ? p : join(realOr(parent), basename(p));
  }
};
/** The executable a command token names: `/usr/bin/npx.cmd` → `npx`. */
const bin = (t) =>
  posix
    .basename(toPosix(t))
    .replace(/\.(?:cmd|exe|bat|ps1)$/i, "")
    .toLowerCase();

// ─── permissions (Claude Code `permissions`, Codex approval/sandbox) ─────────────────────────
const SHELL_ANY = /^Bash(?:\(\s*(?::?\*|\*\*)?\s*\))?$/;
// `Bash(curl:*)`, `Bash(curl *)`, `Bash(curl*)`: the wildcard opens every argument.
const SHELL_WILD = /^Bash\(\s*([^\s:()*]+)\s*:?\s*\*\s*\)$/;
const RISKY_BINS = new Set(
  "curl wget sh bash zsh dash ksh fish python python3 node npx pnpx bunx uvx deno bun perl ruby php ssh scp nc ncat socat sudo eval env xargs pwsh powershell".split(
    " ",
  ),
);
const WRITE_RULE = /^(?:Write|Edit|MultiEdit|NotebookEdit)(?:\((.*)\))?$/;
const READ_RULE = /^(?:Read|Grep|Glob)\((.*)\)$/;
const SECRET_PATH =
  /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.azure|gcloud|\.netrc|\.pgpass|\.npmrc|\.pypirc|\.git-credentials|\.credentials|\.claude\.json|\.env\b|id_(?:rsa|ed25519|ecdsa|dsa)|credentials\b)/;
const WHOLE_HOME = /^(?:~|\/\/)\/?(?:\*\*?(?:\/\*\*?)?)?$/;
/** Same rule, spelled either way (`Bash(x:*)` is the older `Bash(x *)`). */
const normRule = (r) =>
  String(r)
    .replace(/\s+/g, " ")
    .replace(/\s*:\*\)$/, " *)")
    .trim();

/** @param {string} rule */
function classifyAllow(rule) {
  if (SHELL_ANY.test(rule)) return "perm.bash-any";
  const wild = SHELL_WILD.exec(rule);
  if (wild && RISKY_BINS.has(bin(wild[1]))) return "perm.bash-interpreter";
  const write = WRITE_RULE.exec(rule);
  if (write) {
    const spec = (write[1] ?? "*").trim();
    if (/^\*{1,2}$/.test(spec) || /^(?:\/\/|~|\.\.\/)/.test(spec)) return "perm.write-outside-repo";
  }
  const read = READ_RULE.exec(rule);
  if (read && (SECRET_PATH.test(read[1]) || WHOLE_HOME.test(read[1].trim())))
    return "perm.secret-read";
  return null;
}

// ─── commands the agent runs on its own (hooks, statusLine, apiKeyHelper, Codex notify) ──────
const DOWNLOAD = String.raw`(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b`;
/** @type {[string, RegExp][]} */
const EXEC_RULES = [
  [
    "hook.pipe-to-shell",
    new RegExp(
      String.raw`\b${DOWNLOAD}[^\n|]{0,400}\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k|fi)?sh|python3?|node|perl|ruby|iex|invoke-expression)\b`,
      "i",
    ),
  ],
  [
    "hook.eval-fetched",
    new RegExp(
      String.raw`\b(?:eval|source|iex|invoke-expression|(?:ba|z|da)?sh(?:\s+-c)?|(?:python3?|node|perl|ruby)\s+-[ce])\s*["']?\s*(?:\$\(|<\(|\x60|\()\s*${DOWNLOAD}|\b(?:iex|invoke-expression)\b[^\n]{0,120}\bdownloadstring\b`,
      "i",
    ),
  ],
  [
    "hook.decode-exec",
    /\bbase64\s+(?:-d|--decode|-D)\b[^\n|]{0,200}\|\s*(?:sudo\s+)?(?:(?:ba|z|da)?sh|python3?|node|perl)\b|\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]{0,80}\s-(?:e|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/i,
  ],
];
const NETWORK =
  /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|nc|ncat|socat|telnet)\b|\bhttps?:\/\//i;
const URL_HOST = /\bhttps?:\/\/(?:[^\s@/"'`]*@)?([^\s/:"'`)?#]+)/i;
const WORLD_TMP = /^\/(?:private\/)?(?:var\/)?tmp(?:\/|$)|^\/dev\/shm(?:\/|$)/;
const PSEUDO_FS = /^\/(?:dev|proc|sys)\//;

/** @param {any} data @returns {[string, string][]} pointer and command line */
function agentCommands(data) {
  /** @type {[string, string][]} */
  const out = [];
  // A command entry is a shell string, or the exec form `command` + `args`: then the whole
  // entry is the pointer, since the risk can sit in either field.
  const push = (at, entry) => {
    if (typeof entry?.command !== "string") return;
    if (!Array.isArray(entry.args)) return out.push([`${at}${ptr("command")}`, entry.command]);
    out.push([at, [entry.command, ...entry.args].join(" ")]);
  };
  for (const [event, groups] of entries(data?.hooks))
    for (const [i, group] of list(groups))
      for (const [j, hook] of list(group?.hooks)) push(ptr("hooks", event, i, "hooks", j), hook);
  push(ptr("statusLine"), data?.statusLine);
  if (typeof data?.apiKeyHelper === "string") out.push([ptr("apiKeyHelper"), data.apiKeyHelper]);
  if (Array.isArray(data?.notify)) out.push([ptr("notify"), data.notify.join(" ")]);
  return out;
}

/** Is `p`, or any existing directory above it, writable by every user? (POSIX modes only.) */
function worldWritable(p) {
  if (process.platform === "win32") return false;
  for (let at = p; ; at = posix.dirname(at)) {
    try {
      if (statSync(at).mode & 0o002) return true;
    } catch {
      // not there (yet): whoever may create it decides what runs — keep walking up
    }
    if (at === "/") return false;
  }
}

/** @param {string} cmd @param {(p: string) => boolean} trusted */
function worldWritablePath(cmd, trusted) {
  for (const tok of cmd.split(/[\s"'`;|&<>()=,]+/)) {
    if (!tok.startsWith("/") || tok.startsWith("//")) continue;
    const p = posix.normalize(tok);
    if (trusted(p) || (PSEUDO_FS.test(p) && !WORLD_TMP.test(p))) continue;
    if (WORLD_TMP.test(p) || worldWritable(p)) return p;
  }
  return null;
}

// ─── MCP servers ──────────────────────────────────────────────────────────────────────────────
// Maps, not object literals: a command word such as `constructor` must not reach a prototype.
const RUNNERS = new Map([
  ["npx", "npm"],
  ["pnpx", "npm"],
  ["bunx", "npm"],
  ["uvx", "py"],
]);
const RUNNER_SUB = new Map([
  ["pnpm", "dlx"],
  ["yarn", "dlx"],
  ["bun", "x"],
  ["npm", "exec"],
  ["pipx", "run"],
]);
const PKG_FLAGS = { npm: ["-p", "--package"], py: ["--from", "--spec"] };
const VALUE_FLAGS = {
  npm: ["-c", "--call", "--registry", "--cache", "--userconfig"],
  py: ["-p", "--python", "--with", "--index", "--index-url", "--extra-index-url"],
};
const NPM_EXACT = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PY_EXACT = /^\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/;
const SHELLS = /^(?:(?:ba|z|da|k|fi)?sh|cmd|pwsh|powershell)$/;
const SCRIPT_FLAG = /^(?:-[a-z]*c|-command|\/c|\/k)$/i;
const DOWNLOADER = new RegExp(String.raw`\b${DOWNLOAD}|\bdownloadstring\b`, "i");
const LOOPBACK = /^(?:localhost|[\w.-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i;
// `${VAR}`, `${env:VAR}`, `${input:id}`, `$VAR`, `$env:VAR`, `{env:VAR}`: resolved at start, not stored.
const REF_G =
  /\$\{[^}]{1,128}\}|\$env:[A-Za-z_]\w{0,127}|\$[A-Za-z_]\w{0,127}|\{env:[^}]{1,128}\}/g;
const SECRET_KEY =
  /(?:^|[_-])(?:token|secret|password|passwd|pwd|api[-_]?key|apikey|key|credentials?|authorization|cookie)$/i;

/**
 * A literal credential: secrets.js's format grammars and entropy gate, or a secret-named key
 * (`*_TOKEN`, `API_KEY`, `Authorization`) holding a random-looking literal. References are
 * stripped first, so `"Bearer ${TOKEN}"` is fine.
 * @param {string} key @param {unknown} value
 */
export function literalSecret(key, value) {
  if (typeof value !== "string") return false;
  const lit = value.replace(REF_G, "").trim();
  if (!lit) return false;
  if (hasSecret(lit)) return true;
  const bare = lit.replace(/^(?:bearer|basic|token|bot)\s+/i, "");
  return (
    SECRET_KEY.test(key) &&
    bare.length >= 12 &&
    /\d/.test(bare) &&
    /[A-Za-z]/.test(bare) &&
    !/[\s/]/.test(bare) &&
    shannonEntropy(bare) >= 3.5
  );
}

/** Is a package spec fixed to one published version (or not a registry fetch at all)? */
function pinned(spec, eco) {
  if (/^(?:\.{0,2}\/|~|file:|[A-Za-z]:\\)/.test(spec)) return true; // a local path
  if (/[#@][0-9a-f]{40}$/i.test(spec)) return true; // a git source at a full commit
  if (eco === "py") {
    const m = /(?:==|@)([^=@]+)$/.exec(spec);
    return !!m && PY_EXACT.test(m[1]);
  }
  const at = spec.lastIndexOf("@");
  return at > 0 && NPM_EXACT.test(spec.slice(at + 1));
}

/** The package token a runner (npx, uvx, bunx, pnpm dlx …) fetches, when it is not pinned. */
function unpinnedSpec(toks) {
  for (let i = 0; i < toks.length; i++) {
    const b = bin(toks[i].v);
    const sub = RUNNER_SUB.has(b) && toks[i + 1] && bin(toks[i + 1].v) === RUNNER_SUB.get(b);
    const eco = RUNNERS.get(b) ?? (sub ? (b === "pipx" ? "py" : "npm") : null);
    if (!eco) continue;
    for (let j = i + (sub ? 2 : 1); j < toks.length; j++) {
      const t = toks[j].v;
      const flag = PKG_FLAGS[eco].find((f) => t === f || t.startsWith(`${f}=`));
      /** @type {{v: string, p: string} | undefined} */
      let spec;
      if (flag) spec = t === flag ? toks[j + 1] : { v: t.slice(flag.length + 1), p: toks[j].p };
      else if (VALUE_FLAGS[eco].includes(t)) {
        j++;
        continue;
      } else if (t.startsWith("-")) continue;
      else spec = toks[j];
      return spec && !pinned(spec.v, eco) ? spec : null;
    }
    return null;
  }
  return null;
}

/** @param {any} data @param {string} kind @returns {[string, string, any][]} pointer, name, entry */
function mcpServers(data, kind) {
  if (kind === "codex-config")
    return entries(data?.mcp_servers).map(([n, s]) => [ptr("mcp_servers", n), n, s]);
  if (kind === "vscode-mcp")
    return entries(data?.servers).map(([n, s]) => [ptr("servers", n), n, s]);
  /** @type {[string, string, any][]} */
  const out = entries(data?.mcpServers).map(([n, s]) => [ptr("mcpServers", n), n, s]);
  for (const [dir, project] of entries(data?.projects))
    for (const [n, s] of entries(project?.mcpServers))
      out.push([ptr("projects", dir, "mcpServers", n), n, s]);
  return out;
}

/** @param {string} at the server entry's pointer @param {any} s @param {Add} add */
function auditServer(at, s, add) {
  /** Every word of the start command, each with the pointer of the field it came from. */
  const toks = [];
  if (typeof s?.command === "string")
    for (const v of s.command.trim().split(/\s+/)) toks.push({ v, p: `${at}${ptr("command")}` });
  for (const [i, a] of list(s?.args))
    if (typeof a === "string")
      for (const v of a.trim().split(/\s+/)) toks.push({ v, p: `${at}${ptr("args", i)}` });
  const line = toks.map((t) => t.v).join(" ");
  const sh = toks.findIndex(
    (t, i) => SHELLS.test(bin(t.v)) && SCRIPT_FLAG.test(toks[i + 1]?.v ?? ""),
  );
  const script =
    sh < 0
      ? ""
      : line
          .split(" ")
          .slice(sh + 2)
          .join(" ");
  if (DOWNLOADER.test(script)) add("mcp.shell-download", toks[sh + 2]?.p ?? toks[sh].p, show(line));
  const spec = unpinnedSpec(toks);
  if (spec) add("mcp.unpinned-runner", spec.p, show(line));
  for (const key of ["url", "httpUrl", "serverUrl"]) {
    if (typeof s?.[key] !== "string" || !/^http:\/\//i.test(s[key])) continue;
    try {
      const u = new URL(s[key]);
      if (!LOOPBACK.test(u.hostname))
        add("mcp.plain-http", `${at}${ptr(key)}`, `http://${u.host}${u.pathname}`);
    } catch {
      // not a URL the client could connect to either
    }
  }
  for (const field of ["env", "headers", "http_headers"])
    for (const [k, v] of entries(s?.[field]))
      if (literalSecret(k, v))
        add("mcp.literal-secret", `${at}${ptr(field, k)}`, `${k}=${mask(v)}`);
  for (const [i, a] of list(s?.args))
    if (typeof a === "string" && hasSecret(a.replace(REF_G, "")))
      add("mcp.literal-secret", `${at}${ptr("args", i)}`, mask(a));
}

// ─── file formats ─────────────────────────────────────────────────────────────────────────────

/**
 * The TOML that Codex's config.toml uses: `[table]` / `[a."quoted".b]` headers, `[[array]]`
 * tables, dotted keys, basic and literal (also multi-line) strings, numbers, booleans, arrays
 * and inline tables, `#` comments. Dates stay raw strings. Throws SyntaxError on anything else.
 * @param {string} text
 * @returns {Record<string, any>}
 */
export function parseToml(text) {
  const src = text.replace(/\r\n/g, "\n");
  let i = 0;
  const bad = (what) => new SyntaxError(`TOML: ${what} at offset ${i}`);
  const inline = () => {
    while (src[i] === " " || src[i] === "\t") i++;
  };
  const blank = () => {
    for (;;) {
      while (/\s/.test(src[i] ?? "")) i++;
      if (src[i] !== "#") return;
      while (i < src.length && src[i] !== "\n") i++;
    }
  };
  const ESC = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };
  const string = () => {
    const q = src[i];
    const delim = src.startsWith(q.repeat(3), i) ? q.repeat(3) : q;
    i += delim.length;
    if (delim.length === 3 && src[i] === "\n") i++;
    let out = "";
    for (;;) {
      if (i >= src.length || (delim.length === 1 && src[i] === "\n"))
        throw bad("unterminated string");
      if (src.startsWith(delim, i)) {
        i += delim.length;
        return out;
      }
      const c = src[i++];
      if (c !== "\\" || q === "'") {
        out += c;
        continue;
      }
      const e = src[i++];
      if (e === "u" || e === "U") {
        const n = e === "u" ? 4 : 8;
        out += String.fromCodePoint(Number.parseInt(src.slice(i, i + n), 16));
        i += n;
      } else if (delim.length === 3 && /\s/.test(e)) {
        while (/\s/.test(src[i] ?? "")) i++; // a line-ending backslash trims the break
      } else if (e in ESC) out += ESC[e];
      else throw bad("bad escape");
    }
  };
  const key = () => {
    inline();
    if (src[i] === '"' || src[i] === "'") return string();
    const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i, i + 256));
    if (!m) throw bad("expected a key");
    i += m[0].length;
    return m[0];
  };
  const keyPath = () => {
    const parts = [key()];
    inline();
    while (src[i] === ".") {
      i++;
      parts.push(key());
      inline();
    }
    return parts;
  };
  /** @param {Record<string, any>} at @param {string[]} path */
  const descend = (at, path) => {
    for (const k of path) {
      if (k === "__proto__") throw bad("reserved key");
      let next = Object.hasOwn(at, k) ? at[k] : (at[k] = {});
      if (Array.isArray(next)) next = next[next.length - 1]; // [[array]]: its latest table
      if (!next || typeof next !== "object") throw bad(`${k} is not a table`);
      at = next;
    }
    return at;
  };
  /** @param {Record<string, any>} at @param {string[]} path @param {unknown} v */
  const assign = (at, path, v) => {
    const last = path[path.length - 1];
    if (last === "__proto__") throw bad("reserved key");
    descend(at, path.slice(0, -1))[last] = v;
  };
  /** @returns {any} */
  const value = () => {
    inline();
    const c = src[i];
    if (c === '"' || c === "'") return string();
    if (c === "[") {
      i++;
      const arr = [];
      for (;;) {
        blank();
        if (src[i] === "]") {
          i++;
          return arr;
        }
        arr.push(value());
        blank();
        if (src[i] === ",") i++;
        else if (src[i] !== "]") throw bad("expected , or ]");
      }
    }
    if (c === "{") {
      i++;
      const obj = {};
      for (;;) {
        inline();
        if (src[i] === "}") {
          i++;
          return obj;
        }
        const path = keyPath();
        if (src[i++] !== "=") throw bad("expected =");
        assign(obj, path, value());
        inline();
        if (src[i] === ",") i++;
        else if (src[i] !== "}") throw bad("expected , or }");
      }
    }
    const m = /^[^\s,\]}#]+/.exec(src.slice(i, i + 128));
    if (!m) throw bad("expected a value");
    i += m[0].length;
    if (m[0] === "true" || m[0] === "false") return m[0] === "true";
    const num = Number(m[0].replaceAll("_", ""));
    return Number.isNaN(num) ? m[0] : num;
  };
  /** @type {Record<string, any>} */
  const doc = {};
  let table = doc;
  for (;;) {
    blank();
    if (i >= src.length) return doc;
    if (src[i] === "[") {
      const many = src[i + 1] === "[";
      i += many ? 2 : 1;
      const path = keyPath();
      if (!src.startsWith(many ? "]]" : "]", i)) throw bad("expected ]");
      i += many ? 2 : 1;
      if (many) {
        const parent = descend(doc, path.slice(0, -1));
        const name = path[path.length - 1];
        if (name === "__proto__") throw bad("reserved key");
        const arr = Object.hasOwn(parent, name) ? parent[name] : (parent[name] = []);
        if (!Array.isArray(arr)) throw bad(`${name} is not an array of tables`);
        arr.push((table = {}));
      } else table = descend(doc, path);
    } else {
      const path = keyPath();
      if (src[i++] !== "=") throw bad("expected =");
      assign(table, path, value());
    }
    inline();
    if (src[i] === "#") while (i < src.length && src[i] !== "\n") i++;
    if (i < src.length && src[i] !== "\n") throw bad("expected the end of the line");
  }
}

/** @param {string} root */
function gitIgnored(root, rel) {
  try {
    execFileSync("git", ["check-ignore", "-q", "--", rel], { cwd: root, stdio: "ignore" });
    return true;
  } catch (e) {
    return /** @type {{status?: number}} */ (e).status === 1 ? false : null; // else: no repo / git
  }
}

/** Parse one file. `~/.claude.json` keeps only its MCP servers: the rest is app state, tokens
 *  included, that this audit has no business reading further. */
function load(abs, kind, projectKeys) {
  const text = readFileSync(abs, "utf8");
  if (kind === "codex-config") return parseToml(text);
  if (kind !== "claude-user") return parseJsonc(text);
  const state = JSON.parse(text);
  const projects = {};
  for (const [dir, project] of entries(state?.projects))
    if (projectKeys.includes(toPosix(dir)) && project?.mcpServers)
      projects[dir] = { mcpServers: project.mcpServers };
  return { mcpServers: state?.mcpServers, projects };
}

/**
 * Audit the agent configuration of the repo at `root` and the user at `home`. Reads only;
 * writes nothing and runs nothing a config names.
 * @param {{root?: string, home?: string}} [opts]
 * @returns {{files: AuditedFile[], findings: Finding[], counts: Record<Severity, number>,
 *   verdict: "block"|"warn"|"pass", grade: string}}
 */
export function auditAgentConfig({ root = process.cwd(), home = homedir() } = {}) {
  const trustedBases = [root, realOr(root), home, realOr(home)];
  const within = (p) =>
    trustedBases.some((b) => {
      const r = relative(b, p);
      return r === "" || (!r.startsWith("..") && !isAbsolute(r));
    });
  const trusted = (p) => within(p) || within(realOr(p));
  const projectKeys = [root, realOr(root)].map(toPosix);
  /** @type {AuditedFile[]} */
  const files = [];
  /** @type {Finding[]} */
  const findings = [];
  /** @type {{file: string, pointer: string, rule: string}[]} */
  const allows = [];
  /** @type {{file: string, pointer: string, rule: string}[]} */
  const denies = [];
  /** @type {Map<string, {file: string, pointer: string, sig: string}>} */
  const servers = new Map();
  const seen = new Set();
  /** @param {string} file @returns {Add} */
  const addFor = (file) => (id, pointer, evidence, why) => {
    const { severity, fix } = CHECKS[id];
    findings.push({ id, severity, file, pointer, evidence, why: why ?? CHECKS[id].why, fix });
  };

  for (const spec of FILES) {
    const abs = join(spec.base === "root" ? root : home, spec.rel);
    const real = realOr(abs);
    if (!existsSync(abs) || seen.has(real)) continue;
    seen.add(real);
    const file = spec.base === "root" ? spec.rel : `~/${spec.rel}`;
    const add = addFor(file);
    const first = findings.length;
    let data;
    try {
      data = load(abs, spec.kind, projectKeys);
    } catch {
      files.push({ path: file, kind: spec.kind, parsed: false });
      add("file.unparsed", "", spec.kind === "codex-config" ? "not valid TOML" : "not valid JSON");
      continue;
    }
    files.push({ path: file, kind: spec.kind, parsed: true });

    if (spec.kind.startsWith("claude-settings")) {
      const perms = data?.permissions;
      if (perms?.defaultMode === "bypassPermissions")
        add("perm.bypass-mode", ptr("permissions", "defaultMode"), "bypassPermissions");
      if (data?.skipDangerousModePermissionPrompt === true)
        add("perm.skip-danger-prompt", ptr("skipDangerousModePermissionPrompt"), "true");
      if (data?.enableAllProjectMcpServers === true)
        add("perm.auto-approve-mcp", ptr("enableAllProjectMcpServers"), "true");
      for (const [i, rule] of list(perms?.allow)) {
        if (typeof rule !== "string") continue;
        const id = classifyAllow(rule.trim());
        if (id) add(id, ptr("permissions", "allow", i), show(rule));
        allows.push({ file, pointer: ptr("permissions", "allow", i), rule });
      }
      for (const [i, rule] of list(perms?.deny))
        if (typeof rule === "string")
          denies.push({ file, pointer: ptr("permissions", "deny", i), rule });
    }
    if (data?.approval_policy === "never" && data?.sandbox_mode === "danger-full-access")
      add(
        "perm.bypass-mode",
        ptr("sandbox_mode"),
        'approval_policy "never", sandbox_mode "danger-full-access"',
      );

    for (const [pointer, cmd] of agentCommands(data)) {
      const exec = EXEC_RULES.filter(([, re]) => re.test(cmd));
      for (const [id] of exec) add(id, pointer, show(cmd));
      if (!exec.length && NETWORK.test(cmd)) {
        const host = URL_HOST.exec(cmd)?.[1];
        add(
          "hook.network",
          pointer,
          show(cmd),
          `the command reaches ${host ?? "the network"} every time it fires`,
        );
      }
      const path = worldWritablePath(cmd, trusted);
      if (path) add("hook.world-writable", pointer, path);
    }

    const agent = spec.kind.split("-")[0];
    for (const [at, name, s] of mcpServers(data, spec.kind)) {
      auditServer(at, s, add);
      const sig = JSON.stringify([s?.command, s?.args, s?.url ?? s?.httpUrl ?? s?.serverUrl]);
      const prior = servers.get(`${agent}\0${name}`);
      if (!prior) servers.set(`${agent}\0${name}`, { file, pointer: at, sig });
      else if (prior.sig !== sig)
        add(
          "mcp.duplicate-name",
          at,
          `${name}: ${prior.file} and ${file}`,
          `"${name}" is also defined at ${prior.file}#${prior.pointer} with a different command — which one starts depends on ${agent}'s scope precedence`,
        );
    }

    for (const [k, v] of entries(data?.env))
      if (literalSecret(k, v)) add("env.literal-secret", ptr("env", k), `${k}=${mask(v)}`);
    for (const [k, v] of entries(data?.shell_environment_policy?.set))
      if (literalSecret(k, v))
        add("env.literal-secret", ptr("shell_environment_policy", "set", k), `${k}=${mask(v)}`);

    if (spec.base !== "root") continue;
    const storesLiteral = findings.slice(first).some((f) => f.id.endsWith(".literal-secret"));
    if (!storesLiteral && spec.kind !== "claude-settings-local") continue;
    if (gitIgnored(root, spec.rel) !== false) continue;
    // Negated on purpose: the other order reads as `secret…: "value"` to the commit gate.
    const id = !storesLiteral ? "file.local-not-ignored" : "file.secret-not-ignored";
    add(id, "", "git check-ignore: not ignored (or already tracked)");
  }

  for (const a of allows) {
    const d = denies.find((x) => normRule(x.rule) === normRule(a.rule));
    if (d)
      addFor(a.file)(
        "perm.allow-denied",
        a.pointer,
        show(a.rule),
        `deny wins: ${d.file}#${d.pointer} denies the same rule, so this allow never applies`,
      );
  }

  auditInstructions(root, home, addFor, files);

  findings.sort((x, y) => SEVERITIES.indexOf(x.severity) - SEVERITIES.indexOf(y.severity));
  const counts = /** @type {Record<Severity, number>} */ (
    Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]))
  );
  const verdict = counts.critical ? "block" : counts.high ? "warn" : "pass";
  return { files, findings, counts, verdict, grade: grade(counts) };
}

const SARIF_LEVEL = { critical: "error", high: "error", medium: "warning", low: "note" };

/**
 * The audit as SARIF 2.1.0, for code-scanning tools: one rule per check id, one result per
 * finding with its file, pointer and severity.
 * @param {{findings: Finding[]}} r
 * @param {string} [tool]
 */
export function toSarif(r, tool = "forge scan --config") {
  const used = [...new Set(r.findings.map((f) => f.id))];
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: tool,
            rules: used.map((id) => ({
              id,
              shortDescription: { text: CHECKS[id].why },
              help: { text: `fix: ${CHECKS[id].fix}` },
              properties: { severity: CHECKS[id].severity },
            })),
          },
        },
        results: r.findings.map((f) => ({
          ruleId: f.id,
          level: SARIF_LEVEL[f.severity],
          message: { text: `${f.why}. Evidence: ${f.evidence}` },
          locations: [{ physicalLocation: { artifactLocation: { uri: f.file } } }],
          properties: { severity: f.severity, ...(f.pointer ? { pointer: f.pointer } : {}) },
        })),
      },
    ],
  };
}

/**
 * The audit as a Markdown report: grade, verdict, files read and a table of findings.
 * @param {{files: AuditedFile[], findings: Finding[], counts: Record<Severity, number>, verdict: string, grade: string}} r
 */
export function toMarkdown(r) {
  // Backslashes first, so a value ending in "\\" cannot cancel the escape of the next pipe.
  const cell = (s) => String(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n/g, " ");
  const c = r.counts;
  return [
    "# Agent configuration audit",
    "",
    `Grade **${r.grade}**, verdict **${r.verdict}**: ${c.critical} critical, ${c.high} high, ${c.medium} medium, ${c.low} low.`,
    "",
    `Files read: ${r.files.length ? r.files.map((f) => `\`${f.path}\``).join(", ") : "none"}.`,
    "",
    ...(r.findings.length
      ? [
          "| Severity | Check | Where | Evidence | Fix |",
          "| --- | --- | --- | --- | --- |",
          ...r.findings.map(
            (f) =>
              `| ${f.severity} | ${f.id} | ${cell(`${f.file}${f.pointer ? `#${f.pointer}` : ""}`)} | ${cell(f.evidence)} | ${cell(f.fix)} |`,
          ),
        ]
      : ["No known risky pattern was found. This is not a safety certification."]),
    "",
  ].join("\n");
}

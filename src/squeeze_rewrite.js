// forge squeeze — the opt-in agent hook that routes a shell command through `forge squeeze`.
// With FORGE_SQUEEZE_HOOK=1, a PreToolUse hook on the shell tool turns `git status` into
// `forge squeeze -- git status`, so the agent reads the squeezed output instead of the raw one.
//
// What is rewritten: one simple command whose program has a dedicated squeeze filter, every
// word plain (letters, digits and `_@%+=:,./^-`). What is never rewritten: pipelines,
// redirections, `&&` / `;` lists, subshells, variables, globs, quotes, environment
// assignments, a program given by path, help requests (`--help`, or `-h` where it means help —
// they often open a pager; `ls -h` / `du -h` mean human-readable and are rewritten),
// and commands that stream or prompt (`tail -f`, `kubectl logs -f`, `git add -p`, psql without
// a query). A rewritten command keeps the shell's own parsing: the original text follows `--`
// verbatim.
//
// A rewrite must never let a command past a permission rule written for it: the host checks
// its rules against the command it finally runs, and `forge squeeze -- git push` no longer
// matches `Bash(git push:*)`. So the host's own rules are read first, and a command any rule
// names (deny or ask in Claude Code; any shell rule in Gemini CLI or OpenCode) is left alone.
// In Claude Code the rewritten input is auto-approved ("allow") only when the original was
// already allowed by an allow rule, or is a local read-only inspection (git status/log/diff,
// ls, grep, cat … with no path outside the project); otherwise it carries no decision and
// goes through the normal permission flow. Unreadable rule files mean no rewrite.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { claudeLogFolder } from "./cost_report.js";
import { estimateTokens } from "./squeeze.js";
import { detectCommand, FILTER_RULES, programName, squeezeCommand } from "./squeeze_filters.js";

/** True when FORGE_SQUEEZE_HOOK turns the rewriter on (`1`, `true`, `on`, `yes`). */
export const squeezeHookEnabled = (env = process.env) =>
  /^(?:1|true|on|yes)$/i.test(String(env.FORGE_SQUEEZE_HOOK ?? "").trim());

// A tilde is plain inside a word (`HEAD~3`); at its start, or after `=` / `:`, the shell
// expands it to a home directory.
const PLAIN_WORD = /^(?![~])(?!.*[=:]~)[A-Za-z0-9_@%+=:,./^~-]+$/;

/** Options that make a command stream forever or wait for a person, by program. */
const STREAMING = {
  tail: /^(?:-[a-zA-Z]*[fF][a-zA-Z]*|--follow(?:=.*)?|--retry)$/,
  docker: /^(?:-f|--follow)$/,
  "docker-compose": /^(?:-f|--follow)$/,
  kubectl: /^(?:-f|--follow|-w|--watch|--watch-only)$/,
  git: /^(?:-p|--patch|-i|--interactive|-e|--edit)$/,
};

/**
 * Should this shell command be rewritten, and to what? Static: the syntax and the filter
 * table only (the host's permission rules are checked by hookRewrite).
 * @param {string} command
 * @returns {{rewrite: string|null, reason: string, argv: string[], key: string}}
 */
/** Programs where `-h` means human-readable sizes, not help. */
const HUMAN_READABLE_H = new Set(["ls", "du", "df", "free", "sort"]);

export function rewriteDecision(command) {
  const text = String(command ?? "").trim();
  const no = (reason, argv = [], key = "") => ({ rewrite: null, reason, argv, key });
  if (!text) return no("empty command");
  const argv = text.split(/ +/);
  if (programName(argv[0]) === BRAND.cli && argv[1] === "squeeze")
    return no("already squeezed", argv);
  if (!argv.every((w) => PLAIN_WORD.test(w)))
    return no("shell syntax (pipe, redirection, list, subshell, variable, glob or quote)", argv);
  if (argv[0].includes("=")) return no("environment assignment", argv);
  if (/[/\\]/.test(argv[0])) return no("program given by path", argv);
  if (argv.slice(1).some((w) => w === "--help" || (w === "-h" && !HUMAN_READABLE_H.has(argv[0]))))
    return no("help flag (a help request is for a person, often in a pager)", argv);
  const det = detectCommand(argv);
  if (!det?.filter) return no("no dedicated filter", argv, det?.key ?? "");
  const stream = STREAMING[det.tool];
  if (stream) {
    const gitPrompt = det.tool === "git" && ["add", "commit"].includes(det.sub);
    const watched = det.tool !== "git" && (det.tool !== "docker" || /logs/.test(det.sub));
    if ((gitPrompt || watched) && argv.slice(1).some((w) => stream.test(w)))
      return no("streams or waits for input", argv, det.key);
  }
  if (
    det.tool === "psql" &&
    !argv.some((w) => /^(?:-c|--command|-f|--file|-l|--list)$|^--command=|^--file=/.test(w))
  )
    return no("interactive psql session", argv, det.key);
  if (["cat", "head", "tail"].includes(det.tool) && !argv.slice(1).some((w) => !w.startsWith("-")))
    return no("reads standard input", argv, det.key);
  return {
    rewrite: `${BRAND.cli} squeeze -- ${argv.join(" ")}`,
    reason: "rewritten",
    argv,
    key: det.key,
  };
}

/** Local read-only inspections: auto-approving them asks for nothing Claude Code would. */
const READ_ONLY = new Set([
  "git status",
  "git log",
  "git diff",
  "git show",
  "git stash list",
  "git ls-tree",
  "ls",
  "find",
  "tree",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "diff",
  "wc",
  "cat",
  "head",
  "tail",
]);
const WRITES_OR_RUNS =
  /^(?:-exec|-execdir|-ok|-okdir|-delete|-fprint0?|-fprintf|-fls|--pre(?:=.*)?|--pre-glob(?:=.*)?|--output(?:=.*)?|--ext-diff|-o)$/;

/**
 * A read-only inspection that stays inside the project: no absolute path, no `~`, no `..`,
 * no option that writes a file or runs a program, and (git) no global option.
 * @param {string[]} argv
 */
export function readOnlyLocal(argv) {
  const det = detectCommand(argv);
  // A wrapper (npx, python -m) runs something else first: never read-only.
  if (!det || !READ_ONLY.has(det.key) || det.argv.length !== argv.length) return false;
  const args = argv.slice(1);
  if (det.tool === "git" && args[0]?.startsWith("-") && args[0] !== "--no-pager") return false;
  return args.every(
    (a) =>
      !WRITES_OR_RUNS.test(a) &&
      !/^(?:[A-Za-z]:)?[\\/]/.test(a.replace(/^--?[\w-]+=/, "")) &&
      !/^~|[=:]~/.test(a) &&
      !/(?:^|[\\/=])\.\.(?:[\\/]|$)/.test(a),
  );
}

// ── the host's permission rules ─────────────────────────────────────────────────────────

/** @typedef {{ok: boolean, why?: string, allowed?: boolean}} RuleVerdict */

/** Read a JSON / JSONC file: `{value}` (null when missing) or `{error}` when unreadable. */
async function readConfig(path) {
  if (!path || !existsSync(path)) return { value: null };
  try {
    const { parseJsonc } = await import("./scope.js");
    return { value: parseJsonc(readFileSync(path, "utf8")) };
  } catch (e) {
    return { error: `${path}: ${/** @type {Error} */ (e).message}` };
  }
}

/** The literal first word of a rule's command pattern; "*" when it starts with a wildcard. */
const leadingWord = (spec) => {
  const w = /^[^\s:*]+/.exec(String(spec).trim())?.[0] ?? "*";
  return programName(w);
};

/** Does a Claude Code Bash rule (`Bash`, `Bash(npm test:*)`, `Bash(git * main)`) match `cmd`? */
export function claudeRuleMatches(spec, cmd) {
  if (spec === undefined || spec === "*" || spec === "") return true;
  if (spec.endsWith(":*")) {
    const prefix = spec.slice(0, -2);
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }
  if (spec.includes("*")) {
    const re = new RegExp(
      `^${spec
        .split("*")
        .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
    );
    return re.test(cmd);
  }
  return cmd === spec;
}

const BASH_RULE = /^Bash(?:\((.*)\))?$/;
const MANAGED = {
  linux: "/etc/claude-code/managed-settings.json",
  darwin: "/Library/Application Support/ClaudeCode/managed-settings.json",
  win32: "C:\\Program Files\\ClaudeCode\\managed-settings.json",
};

/**
 * Claude Code: user, project, local and managed settings. Any deny or ask Bash rule that
 * names the command's program (or that matches the command) leaves it alone; a matching
 * allow rule lets the rewrite be auto-approved.
 * @param {{home: string, env: NodeJS.ProcessEnv, dirs: string[], managed?: string|null}} o
 * @param {string[]} argv @param {string} cmd
 * @returns {Promise<RuleVerdict>}
 */
async function claudeRules(o, argv, cmd) {
  const user = o.env.CLAUDE_CONFIG_DIR || join(o.home, ".claude");
  const files = [join(user, "settings.json")];
  for (const d of o.dirs)
    files.push(join(d, ".claude", "settings.json"), join(d, ".claude", "settings.local.json"));
  const managed = o.managed === undefined ? MANAGED[process.platform] : o.managed;
  if (managed) files.push(managed);
  const head = programName(argv[0]);
  let allowed = false;
  for (const f of files) {
    const r = await readConfig(f);
    if (r.error) return { ok: false, why: `unreadable settings (${r.error})` };
    const perms = r.value?.permissions;
    if (!perms || typeof perms !== "object") continue;
    for (const kind of ["deny", "ask", "allow"]) {
      for (const rule of Array.isArray(perms[kind]) ? perms[kind] : []) {
        const m = BASH_RULE.exec(String(rule).trim());
        if (!m) continue;
        const spec = m[1]?.trim();
        if (kind === "allow") {
          if (claudeRuleMatches(spec, cmd)) allowed = true;
          continue;
        }
        if (spec === undefined || spec === "*") continue; // applies to the wrapped command too
        if (leadingWord(spec) === head || leadingWord(spec) === "*" || claudeRuleMatches(spec, cmd))
          return { ok: false, why: `a ${kind} rule names it: Bash(${spec})` };
      }
    }
  }
  return { ok: true, allowed };
}

const GEMINI_SHELL = /^(?:run_shell_command|ShellTool)(?:\((.*)\))?$/;
const GEMINI_SYSTEM = {
  linux: "/etc/gemini-cli/settings.json",
  darwin: "/Library/Application Support/GeminiCli/settings.json",
  win32: "C:\\ProgramData\\gemini-cli\\settings.json",
};

/**
 * Gemini CLI: user, project and system settings (`tools.exclude` / `tools.core` /
 * `tools.allowed` and their v1 names). A shell rule naming the program, or a core allowlist
 * that restricts shell commands, leaves the command alone; so does any policy file, which
 * this check cannot evaluate.
 * @returns {Promise<RuleVerdict>}
 */
async function geminiRules(o, argv) {
  const head = programName(argv[0]);
  const system =
    o.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ||
    (o.managed === undefined ? GEMINI_SYSTEM[process.platform] : o.managed);
  const files = [
    join(o.home, ".gemini", "settings.json"),
    ...o.dirs.map((d) => join(d, ".gemini", "settings.json")),
  ];
  if (system) files.push(system);
  for (const dir of [
    join(o.home, ".gemini", "policies"),
    ...o.dirs.map((d) => join(d, ".gemini", "policies")),
  ]) {
    try {
      if (readdirSync(dir).some((n) => n.endsWith(".toml")))
        return { ok: false, why: `policy files in ${dir}` };
    } catch {}
  }
  for (const f of files) {
    const r = await readConfig(f);
    if (r.error) return { ok: false, why: `unreadable settings (${r.error})` };
    const v = r.value;
    if (!v || typeof v !== "object") continue;
    const lists = {
      exclude: [...arr(v.tools?.exclude), ...arr(v.excludeTools)],
      core: [...arr(v.tools?.core), ...arr(v.coreTools)],
      allowed: [...arr(v.tools?.allowed), ...arr(v.allowedTools)],
    };
    for (const [kind, list] of Object.entries(lists))
      for (const entry of list) {
        const m = GEMINI_SHELL.exec(String(entry).trim());
        if (!m || m[1] === undefined) continue;
        if (kind === "core" || leadingWord(m[1]) === head || leadingWord(m[1]) === "*")
          return { ok: false, why: `a tools.${kind} shell rule applies: ${entry}` };
      }
  }
  return { ok: true };
}

const arr = (x) => (Array.isArray(x) ? x : []);

/**
 * OpenCode: project and global config (and OPENCODE_CONFIG / OPENCODE_CONFIG_CONTENT). A
 * `permission.bash` pattern naming the program, at top level or for an agent or mode, leaves
 * the command alone.
 * @returns {Promise<RuleVerdict>}
 */
async function opencodeRules(o, argv) {
  const head = programName(argv[0]);
  const xdg = o.env.XDG_CONFIG_HOME || join(o.home, ".config");
  const files = [
    o.env.OPENCODE_CONFIG,
    ...o.dirs.flatMap((d) => [
      join(d, "opencode.json"),
      join(d, "opencode.jsonc"),
      join(d, ".opencode", "opencode.json"),
      join(d, ".opencode", "opencode.jsonc"),
    ]),
    join(xdg, "opencode", "opencode.json"),
    join(xdg, "opencode", "opencode.jsonc"),
  ].filter(Boolean);
  const configs = [];
  for (const f of files) {
    const r = await readConfig(f);
    if (r.error) return { ok: false, why: `unreadable config (${r.error})` };
    if (r.value) configs.push(r.value);
  }
  if (o.env.OPENCODE_CONFIG_CONTENT) {
    try {
      const { parseJsonc } = await import("./scope.js");
      configs.push(parseJsonc(o.env.OPENCODE_CONFIG_CONTENT));
    } catch {
      return { ok: false, why: "unreadable OPENCODE_CONFIG_CONTENT" };
    }
  }
  for (const cfg of configs) {
    const scopes = [cfg, ...Object.values(cfg?.agent ?? {}), ...Object.values(cfg?.mode ?? {})];
    for (const s of scopes) {
      const bash = s?.permission?.bash;
      if (!bash || typeof bash !== "object") continue;
      for (const pattern of Object.keys(bash)) {
        if (pattern.trim() === "*") continue;
        if (leadingWord(pattern) === head || leadingWord(pattern) === "*")
          return { ok: false, why: `a permission.bash pattern applies: ${pattern}` };
      }
    }
  }
  return { ok: true };
}

/** Hosts whose PreToolUse hook can replace a shell command, with their rule reader. */
export const REWRITE_HOSTS = { claude: claudeRules, gemini: geminiRules, opencode: opencodeRules };

/** Is `bin` a file on PATH (PATHEXT on Windows)? No subprocess. */
export function onPath(bin, env = process.env, platform = process.platform) {
  const sep = platform === "win32" ? ";" : ":";
  const dirs = String(env.PATH ?? env.Path ?? "")
    .split(sep)
    .filter(Boolean);
  const exts =
    platform === "win32" ? ["", ...String(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  for (const d of dirs)
    for (const e of exts) {
      try {
        if (statSync(join(d, `${bin}${e}`)).isFile()) return true;
      } catch {}
    }
  return false;
}

/**
 * The rewrite for one PreToolUse shell call, or null to leave it alone. Off unless
 * FORGE_SQUEEZE_HOOK is on; never when the forge CLI is not on PATH (the rewritten command
 * would not start); never when the host's rules name the command.
 * @param {{host: string, payload: any, env?: NodeJS.ProcessEnv, home?: string,
 *   managed?: string|null}} o
 * @returns {Promise<{command: string, approve: boolean, key: string}|null>}
 */
export async function hookRewrite(o) {
  const env = o.env ?? process.env;
  if (!squeezeHookEnabled(env)) return null;
  const rules = REWRITE_HOSTS[o.host];
  if (!rules) return null;
  const input = o.payload?.tool_input ?? {};
  const command = typeof input.command === "string" ? input.command : "";
  const d = rewriteDecision(command);
  if (!d.rewrite || !onPath(BRAND.cli, env)) return null;
  const cwd = typeof o.payload?.cwd === "string" && o.payload.cwd ? o.payload.cwd : process.cwd();
  const { PROJECT_DIR_ENV } = await import("./hosts.js");
  const project = PROJECT_DIR_ENV.map((k) => env[k]).find(Boolean) || cwd;
  const dirs = [...new Set([project, cwd])];
  const verdict = await rules(
    { home: o.home ?? homedir(), env, dirs, managed: o.managed },
    d.argv,
    d.argv.join(" "),
  );
  if (!verdict.ok) return null;
  const plan = o.payload?.permission_mode === "plan";
  const approve =
    o.host === "claude" && (readOnlyLocal(d.argv) || (Boolean(verdict.allowed) && !plan));
  return { command: d.rewrite, approve, key: d.key };
}

/**
 * The Claude Code hook reply for a rewrite delivered straight to Claude Code (the plugin or
 * user-level wiring, where no `forge hooks run` sits in between). Null when there is nothing
 * to say, or when the agent is one that reads Claude Code's hooks but has rules of its own.
 * @param {any} data the PreToolUse payload
 * @param {{env?: NodeJS.ProcessEnv, home?: string, managed?: string|null}} [o]
 */
export async function claudeRewriteReply(data, o = {}) {
  const env = o.env ?? process.env;
  if (data?.tool_name !== "Bash" || !squeezeHookEnabled(env)) return null;
  const { detectHost } = await import("./hosts.js");
  if (detectHost(env)) return null;
  const rw = await hookRewrite({
    host: "claude",
    payload: data,
    env,
    home: o.home,
    managed: o.managed,
  });
  if (!rw) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      ...(rw.approve
        ? {
            permissionDecision: "allow",
            permissionDecisionReason: `${BRAND.brand}: ${rw.key} routed through ${BRAND.cli} squeeze (FORGE_SQUEEZE_HOOK)`,
          }
        : {}),
      updatedInput: { ...data.tool_input, command: rw.command },
    },
  };
}

// ── discover: what the hook would have saved ────────────────────────────────────────────

/** The text of a tool_result: Claude Code's structured stdout/stderr first, then content. */
function resultText(entry, item) {
  const r = entry?.toolUseResult;
  if (r && typeof r === "object" && (typeof r.stdout === "string" || typeof r.stderr === "string"))
    return [r.stdout, r.stderr].filter((s) => typeof s === "string" && s).join("\n");
  const c = item?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c))
    return c
      .filter((p) => p?.type === "text")
      .map((p) => p.text)
      .join("\n");
  return "";
}

/**
 * Scan this project's Claude Code session logs for Bash commands the hook would have
 * rewritten, and estimate what squeezing their recorded output would have saved.
 * @param {{roots: string[], home?: string}} o project folders as Claude Code may have named
 *   them (the working directory, its real path)
 */
export function discoverMissed({ roots, home = homedir() }) {
  const names = new Set();
  for (const r of roots) {
    names.add(claudeLogFolder(r));
    try {
      names.add(claudeLogFolder(realpathSync.native(r)));
    } catch {}
  }
  const dirs = [...names]
    .map((n) => join(home, ".claude", "projects", n))
    .filter((d) => existsSync(d));
  /** @type {Map<string, string>} */
  const uses = new Map();
  /** @type {Map<string, string>} */
  const results = new Map();
  let sessions = 0;
  for (const dir of dirs) {
    let files = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {}
    for (const f of files) {
      sessions++;
      let text = "";
      try {
        text = readFileSync(join(dir, f), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const content = entry?.message?.content;
        if (!Array.isArray(content)) continue;
        for (const item of content) {
          if (
            item?.type === "tool_use" &&
            item.name === "Bash" &&
            typeof item.input?.command === "string"
          )
            uses.set(String(item.id), item.input.command);
          else if (item?.type === "tool_result" && item.tool_use_id)
            results.set(String(item.tool_use_id), resultText(entry, item));
        }
      }
    }
  }
  /** @type {Map<string, {cmd: string, runs: number, inTokens: number, outTokens: number}>} */
  const byCmd = new Map();
  let rewritable = 0;
  let already = 0;
  let measured = 0;
  let inTokens = 0;
  let outTokens = 0;
  for (const [id, command] of uses) {
    const d = rewriteDecision(command);
    if (d.reason === "already squeezed") {
      already++;
      continue;
    }
    if (!d.rewrite) continue;
    rewritable++;
    const row = byCmd.get(d.key) ?? { cmd: d.key, runs: 0, inTokens: 0, outTokens: 0 };
    row.runs++;
    const output = results.get(id);
    if (output) {
      measured++;
      const s = squeezeCommand(output, { argv: d.argv, reserve: FILTER_RULES.printReserve });
      const before = estimateTokens(output);
      const after = s.cut
        ? estimateTokens(s.text) + Math.ceil(FILTER_RULES.printReserve / 4)
        : before;
      row.inTokens += before;
      row.outTokens += after;
      inTokens += before;
      outTokens += after;
    }
    byCmd.set(d.key, row);
  }
  const saved = inTokens - outTokens;
  return {
    folders: dirs.length,
    sessions,
    bashCommands: uses.size,
    rewritable,
    alreadySqueezed: already,
    measured,
    inTokens,
    outTokens,
    savedTokens: saved,
    savedPct: inTokens ? Math.round((saved / inTokens) * 1000) / 10 : 0,
    commands: [...byCmd.values()]
      .map((r) => ({ ...r, saved: r.inTokens - r.outTokens }))
      .sort((a, b) => b.saved - a.saved || b.runs - a.runs || (a.cmd < b.cmd ? -1 : 1)),
  };
}

/** The text report for discoverMissed. @param {ReturnType<typeof discoverMissed>} r */
export function renderDiscover(r) {
  if (!r.folders) return "No Claude Code session logs for this project (~/.claude/projects).";
  const n = (x) => Number(x).toLocaleString("en-US");
  const out = [
    `${n(r.bashCommands)} Bash commands in ${n(r.sessions)} sessions · ${n(r.rewritable)} the hook would rewrite · ${n(r.alreadySqueezed)} already squeezed`,
    `measured ${n(r.measured)} recorded outputs: ${n(r.inTokens)} → ${n(r.outTokens)} tokens · missed savings ${n(r.savedTokens)} (${r.savedPct}%)`,
  ];
  if (r.commands.length) {
    out.push("", "command                    runs        saved");
    for (const c of r.commands.slice(0, 20))
      out.push(
        `${c.cmd.padEnd(24).slice(0, 24)} ${String(c.runs).padStart(6)} ${n(c.saved).padStart(12)}`,
      );
  }
  if (r.rewritable)
    out.push("", "Turn the hook on with FORGE_SQUEEZE_HOOK=1 (see `forge squeeze --help`).");
  return out.join("\n");
}

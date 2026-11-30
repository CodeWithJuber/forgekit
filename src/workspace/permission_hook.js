#!/usr/bin/env node
// Claude Code's PreToolUse and PermissionRequest hook for the workspace (FR-007, FR-008). The
// workspace launches `claude -p ... --permission-prompts none --settings <file from
// writeHookSettings>`; the settings file runs this script on two events:
//
//   PreToolUse (every tool call, whether or not it would prompt: Read and Grep never prompt,
//     accept-edits allows edits, a repository's permissions.allow skips the prompt). The
//     deny-first check runs HERE, locally, with no broker needed for the verdict: a hit prints a
//     PreToolUse deny, anything else prints nothing. PreToolUse never allows.
//   PermissionRequest (calls that would prompt). The same local check first; then the broker
//     is asked over loopback (src/workspace/broker.js `brokerRoute`) and its PermissionRequest
//     decision is printed. Anything else prints NOTHING, and with no decision Claude Code denies
//     the call (documented for `-p` with `--permission-prompts none`).
//
// Both hook entries carry `onFailure: "block"` (Claude Code 2.1.295+): if this script cannot
// start, crashes, times out or prints invalid JSON, a PreToolUse call is blocked and a
// PermissionRequest is denied. Inside the script every failure also fails closed: no broker, a
// slow broker, a non-loopback URL, a reply of the wrong shape, an allow that would rewrite the
// input, an error in the deny-first check. The script exits 0. A local deny is also noted to
// the broker (best effort, a bounded wait, failure ignored) so the session log records it.
// Claude Code's PermissionRequest payload carries no tool_use_id (docs: "like PreToolUse hooks,
// but without tool_use_id"); one is forwarded when present.
//
// Deny first is forgekit's own protect-paths guard (global/guards/protect-paths.mjs
// `toolCallDecision`, reached through src/guard_api.js, the one src-to-global facade): secret
// paths, destructive commands and Code Mode scripts, judged the same as the guard judges them.
// This module adds only what the guard cannot see from the literal call: file paths as they
// resolve (Windows trailing spaces and dots, symlinks), a shell command with `$(printf …)`,
// `$(echo …)` and `$'…'` evaluated and other expansions read as wildcards (best effort: a name
// computed another way, such as base64, is not caught), PowerShell words judged as paths (the
// guard parses POSIX shell only), then WORKSPACE_PROTECT (`.git`) and the workspace's extra
// `--protect=` patterns. The broker imports the same check from this module.
//
// Environment (set by the workspace on the `claude` child; the coordinator adds the docs rows):
//   FORGE_WS_BROKER_URL        the broker route: http://127.0.0.1:<port>/... or
//                              http://[::1]:<port>/... only (anything else is refused)
//   FORGE_WS_TOKEN             the session token, sent in the broker's token header
//   FORGE_WS_SESSION           the workspace session id, sent in the broker's session header
//   FORGE_WS_APPROVAL_SECONDS  the broker's wait (default 120, 5..1800); the hook waits that
//                              plus HOOK_MARGIN_SECONDS for the answer
// Arguments: `--protect=<pattern>` adds a protected pattern (see protectedPathRule).
// node:http is loaded only when the broker is called: this runs before every tool call.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  globMatchesSecret,
  protectPathsDecision,
  secretKind,
  toolCallDecision,
} from "../guard_api.js";

/** Seconds the hook waits beyond the broker's own timeout, which answers first (a deny by
 *  timeout); the margin covers the loopback round trip. Claude Code's hook `timeout` should be
 *  hookTimeoutSeconds(), one more margin, so Claude Code never kills the hook mid-answer.
 *  Hand-set, 2026-11-30. */
export const HOOK_MARGIN_SECONDS = 5;
/** Claude Code's timeout for the PreToolUse hook: a local check plus at most one bounded note
 *  to the broker. Hand-set, 2026-11-30. */
export const HOOK_PRE_TIMEOUT_SECONDS = 10;
/** How long a deny note to the broker may take before it is dropped. Hand-set, 2026-11-30. */
export const HOOK_NOTE_WAIT_MS = 1500;
/** The largest hook payload read from stdin and the largest broker reply read. Hand-set,
 *  2026-11-30: twice the broker's 4 MiB body cap (an allow echoes the input), so a payload the
 *  broker would take is never cut here. */
export const HOOK_IO_MAX_BYTES = 8 * 1024 * 1024;
/** The longest hook timeout writeHookSettings writes: an hour, above any approval wait.
 *  Hand-set, 2026-11-30. */
export const HOOK_TIMEOUT_MAX_SECONDS = 3600;
/** The settings file's name inside the private directory. */
export const HOOK_SETTINGS_FILE = "permission-hook.settings.json";
/** This script, for the settings file's `args`. */
export const HOOK_PATH = fileURLToPath(import.meta.url);
const PROTECT_ARG = "--protect=";

const isPlain = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const sameKeys = (obj, keys) =>
  Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k));

// ── Deny first ────────────────────────────────────────────────────────────────────────────
// The verdict is forgekit's canonical guard (global/guards/protect-paths.mjs, through
// src/guard_api.js). The code below only shows it what a call really names when the literal
// text hides it, and applies the workspace's own patterns.

/** Patterns the workspace always adds to the canonical rule, which has no `.git` entry: an
 *  agent that writes `.git/config` (a hooks path, a filter) can run code. */
export const WORKSPACE_PROTECT = Object.freeze([".git/**"]);

/** Input fields that name a file: Edit/Write/MultiEdit/Read, NotebookEdit, Grep/Glob, MCP fs. */
const PATH_FIELDS = Object.freeze(["file_path", "notebook_path", "path"]);
/** Input fields holding a glob that selects files. */
const GLOB_FIELDS = Object.freeze({ Glob: "pattern", Grep: "glob" });
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
/** Word breaks for the raw view: quotes, `$` and backticks split, so `"$HOME/.ssh"` is seen. */
const RAW_WORD_BREAK = /[\s;|&<>()`'"{},=$]+/;
/** Word breaks for the flattened view (quotes already removed; globs kept). */
const WORD_BREAK = /[\s;|&<>(){},=]+/;
const GLOB_CHARS = /[*?[]/;
/** Shell words resolved through the filesystem (symlinks) per command. Hand-set, 2026-11-30. */
const WORDS_RESOLVED_MAX = 256;
const CANONICAL = "protected (forgekit protect-paths)";

/** Drop trailing spaces and dots (Windows ignores them: `.git ` is `.git`). Linear. */
function trimWindows(s) {
  let end = s.length;
  while (end > 0 && (s[end - 1] === " " || s[end - 1] === ".")) end--;
  return s.slice(0, end);
}

/** Path segments: `\` as a separator unless `slashes` is false, `.`/`..`/empty dropped. */
function segmentsOf(raw, slashes = true) {
  const text = slashes ? String(raw).replaceAll("\\", "/") : String(raw);
  return text.split("/").map(trimWindows).filter(Boolean);
}

/** `p` as Windows reads it: trailing spaces and dots dropped from each segment (`.env.` is
 *  `.env`); separators and `.`/`..` kept. */
function windowsPath(p) {
  return p
    .split(/([\\/])/)
    .map((part, i) => (i % 2 ? part : trimWindows(part) || part))
    .join("");
}

const segmentRe = (glob) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");

/**
 * A matcher for the workspace's extra protected patterns: the pattern a path hits, or null. A
 * pattern without "/" matches the file name; "<name>/**" matches a directory of that name
 * anywhere in the path. Case-insensitive, Windows trailing spaces and dots ignored.
 * @param {readonly string[]} patterns
 * @returns {(path: unknown) => string|null}
 */
export function protectedPathRule(patterns) {
  const rules = (Array.isArray(patterns) ? patterns : []).map((p) => {
    const dir = typeof p === "string" && p.endsWith("/**");
    const name = typeof p === "string" ? (dir ? p.slice(0, -3) : p) : "";
    if (!name || name.includes("/") || name.includes("\\"))
      throw new Error(`unsupported protected-path pattern: ${String(p)}`);
    return { p, dir, re: segmentRe(name) };
  });
  return (path) => {
    if (typeof path !== "string") return null;
    const segments = segmentsOf(path);
    const name = segments.at(-1);
    if (!name) return null;
    for (const r of rules)
      if (r.dir ? segments.some((s) => r.re.test(s)) : r.re.test(name)) return r.p;
    return null;
  };
}

/** A name a pattern stands for, for glob matching (`*.p12` → `x.p12`). */
const sampleOf = (p) => (p.endsWith("/**") ? p.slice(0, -3) : p).replace(/[*?]/g, "x");

/** One path segment's shell glob as a RegExp (`*`, `?`, `[…]`, `[!…]`). Linear to build. */
function globRegExp(seg) {
  let re = "";
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    const close = c === "[" ? seg.indexOf("]", i + 2) : -1;
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (close > 0) {
      const body = seg.slice(i + 1, close).replace(/\\/g, "\\\\");
      re += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
      i = close;
    } else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** The pattern sample a glob segment can select, or null. As in the canonical rule: a dotted
 *  sample needs a pattern that starts with "." (no dotglob), any other needs some literal text.
 *  An unparsable class fails closed. */
function globSegmentHit(seg, samples) {
  let re;
  try {
    re = globRegExp(seg);
  } catch {
    return "an unreadable glob";
  }
  const dotted = seg.startsWith(".");
  const literal = seg.replace(/\[[^\]]*\]|[*?.]/g, "");
  const hit = samples.find((s) => (s.startsWith(".") ? dotted : literal.length > 0) && re.test(s));
  return hit ? `a glob that can select ${hit}` : null;
}

/** The first pattern sample any glob segment of `word` can select, or null. */
function globWordHit(word, samples, slashes) {
  for (const seg of segmentsOf(word, slashes))
    if (GLOB_CHARS.test(seg)) {
      const hit = globSegmentHit(seg, samples);
      if (hit) return hit;
    }
  return null;
}

/** `\xHH`, `\uHHHH`, octal `\NNN` and simple escapes, as printf, `echo -e` and `$'…'` read
 *  them. */
const decodeEscapes = (s) =>
  s.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|0?[0-7]{1,3}|[\s\S])/g, (_, e) => {
    if (e[0] === "x" || e[0] === "u") return String.fromCharCode(Number.parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(Number.parseInt(e, 8));
    return e;
  });

/** The literal output of a substituted `printf …` or `echo …`; anything else is unknown (`*`). */
function substitutionOutput(cmd) {
  const args = [...cmd.matchAll(/'([^']*)'|"([^"]*)"|([^\s'"]+)/g)].map(
    (m) => m[1] ?? m[2] ?? m[3],
  );
  const name = (args.shift() ?? "").replaceAll("\\", "/").split("/").pop()?.toLowerCase();
  if (name === "printf") {
    while (args[0]?.startsWith("-")) args.shift();
    const format = decodeEscapes(args.shift() ?? "");
    let used = 0;
    const out = format.replace(/%(?:%|[-+ #0-9.]*[sbcdiuxXo])/g, (m) =>
      m === "%%" ? "%" : decodeEscapes(args[used++] ?? ""),
    );
    return out + args.slice(used).join("");
  }
  if (name === "echo") {
    while (/^-[neE]+$/.test(args[0] ?? "")) args.shift();
    return decodeEscapes(args.join(" "));
  }
  return "*";
}

/** A command with `$'…'` decoded, `$(printf|echo …)` and backtick forms evaluated (innermost
 *  first; the canonical guard does not run a printf format), and every other expansion replaced
 *  by a `*` wildcard (so `.$X` reads as the glob `.*`). */
function expandSubstitutions(text) {
  let s = text.replace(/\$'((?:[^'\\]|\\[\s\S])*)'/g, (_, body) => decodeEscapes(body));
  for (let pass = 0; pass < 8; pass++) {
    const next = s.replace(/\$\(([^()]*)\)|`([^`]*)`/g, (_, a, b) =>
      substitutionOutput(a ?? b ?? ""),
    );
    if (next === s) break;
    s = next;
  }
  return s.replace(
    /\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*(?::[A-Za-z_][A-Za-z0-9_]*)?|\$[0-9@*#?$!-]/g,
    "*",
  );
}

/** The physical path of `p` (absolute, or relative to `cwd`): the nearest existing ancestor
 *  resolved through symlinks, the rest appended. Null when it cannot be placed. */
export function physicalPath(p, cwd) {
  const text = String(p);
  const abs = isAbsolute(text)
    ? text
    : typeof cwd === "string" && isAbsolute(cwd)
      ? resolve(cwd, text)
      : null;
  if (!abs) return null;
  const rest = [];
  let cur = resolve(abs);
  for (let i = 0; i < 256; i++) {
    try {
      const real = realpathSync.native(cur);
      return rest.length ? join(real, ...rest.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return null;
      rest.push(basename(cur));
      cur = parent;
    }
  }
  return null;
}

/** Does `abs` name something on disk? (A word like `package.json/x` is ENOTDIR: no.) */
function exists(abs) {
  try {
    return lstatSync(abs, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** The canonical guard's verdict on one call, as a reason or null. */
function canonicalHit(tool, input, cwd) {
  const d = toolCallDecision({ tool_name: tool, tool_input: input, ...(cwd ? { cwd } : {}) });
  return d.block ? `${CANONICAL}: ${d.reason}` : null;
}

/** The quoted strings of a shell command (`"…"`, `'…'`), which keep their spaces. */
const quotedStrings = (command) =>
  [...command.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? "");

/** What a shell command names that the call's literal text hid (best effort; see the header). */
function shellHit(command, { powershell, cwd, rule, samples }) {
  const expanded = expandSubstitutions(command);
  // Bash: the canonical guard again, on the command with substitutions evaluated.
  if (!powershell && expanded !== command) {
    const d = protectPathsDecision({
      toolName: "Bash",
      command: expanded,
      cwd: cwd ?? process.cwd(),
    });
    if (d.block) return `${CANONICAL}: ${d.reason}`;
  }
  const words = new Set(command.split(RAW_WORD_BREAK));
  const flat = powershell
    ? expanded.replace(/['"`]/g, "").replaceAll("\\", "/")
    : expanded.replace(/['"\\]/g, "");
  for (const w of flat.split(WORD_BREAK)) words.add(w);
  for (const q of quotedStrings(command)) words.add(q); // `".env "` keeps its trailing space
  words.delete("");
  let resolved = 0;
  for (const word of words) {
    const slashes = powershell || /^[A-Za-z]:\\|^\\\\/.test(word);
    const trimmed = windowsPath(word);
    // PowerShell: the guard parses POSIX shell only, so each word is judged by its path and
    // glob predicates. Bash: the guard judged the words in context; only a word Windows reads
    // differently (a trailing dot or space: `.env.` is `.env`) is judged again here.
    let secret = null;
    if (powershell)
      secret =
        secretKind(trimmed) ??
        (GLOB_CHARS.test(trimmed) && globMatchesSecret(trimmed)
          ? "a glob that can select a secret"
          : null);
    else if (trimmed !== word) secret = secretKind(trimmed, { bash: true });
    if (secret) return `${CANONICAL}: ${secret} in the command`;
    const extra =
      rule(word) ?? (GLOB_CHARS.test(word) ? globWordHit(word, samples, slashes) : null);
    if (extra) return `protected path (${extra}) in the command`;
    if (cwd && resolved < WORDS_RESOLVED_MAX && !GLOB_CHARS.test(word) && word.length < 4096) {
      const abs = isAbsolute(word) ? word : resolve(cwd, word);
      if (!exists(abs)) continue;
      resolved++;
      const real = physicalPath(abs, cwd);
      if (!real || real === abs) continue;
      const viaLink = secretKind(real) ?? rule(real);
      if (viaLink) return `protected path (${viaLink}, through a link) in the command`;
    }
  }
  return null;
}

/**
 * Deny first: the reason a tool call must not run, or null. In order: the canonical guard on
 * the call as given; the canonical guard on each path field ON ITS OWN (it reads only the first
 * of file_path, notebook_path and path), as given, Windows-trimmed and symlink-resolved; for a
 * shell command, the canonical guard on its evaluated form and the words it hid (best effort);
 * then WORKSPACE_PROTECT and the `extra` patterns. Callers check uncheckableInput first (the
 * size cap bounds the work any single call can cause). Throws only on a pattern
 * protectedPathRule cannot read; callers deny then.
 * @param {string} tool
 * @param {unknown} input
 * @param {{cwd?: string|null, extra?: readonly string[]}} [opts] `cwd`: where relative paths
 *   point; `extra`: the workspace's patterns (protectedPathRule)
 * @returns {string|null}
 */
export function protectedCall(tool, input, { cwd = null, extra = [] } = {}) {
  if (!isPlain(input)) return null;
  const fields = /** @type {Record<string, unknown>} */ (input);
  const patterns = [...WORKSPACE_PROTECT, ...extra];
  const rule = protectedPathRule(patterns);
  const first = canonicalHit(tool, fields, cwd);
  if (first) return first;
  // The Grep tool's glob and type decide whether a directory search counts as reading it.
  const grepFilters = tool === "Grep" ? { glob: fields.glob, type: fields.type } : {};
  for (const field of PATH_FIELDS) {
    const p = fields[field];
    if (typeof p !== "string" || !p) continue;
    const trimmed = windowsPath(p);
    const real = physicalPath(trimmed, cwd);
    for (const alt of new Set([p, trimmed, real])) {
      if (!alt) continue;
      const hit = canonicalHit(tool, { [field]: alt, ...grepFilters }, cwd);
      if (hit) return hit;
    }
    const own = rule(p) ?? (real ? rule(real) : null);
    if (own) return `protected path (${own}): ${p}`;
  }
  const samples = patterns.map(sampleOf);
  const glob = Object.hasOwn(GLOB_FIELDS, tool) ? fields[GLOB_FIELDS[tool]] : undefined;
  if (typeof glob === "string" && glob && !glob.startsWith("!")) {
    const own = rule(glob) ?? globWordHit(glob, samples, true);
    if (own) return `protected path (${own}): ${glob}`;
  }
  if (SHELL_TOOLS.has(tool) && typeof fields.command === "string")
    return shellHit(fields.command, { powershell: tool === "PowerShell", cwd, rule, samples });
  return null;
}

/** The largest checked field, and total of checked fields, deny-first will parse. Hand-set,
 *  2026-11-30: the size cap bounds the work any single call can cause; real commands and
 *  paths are far smaller, and a longer script belongs in a file. */
export const CHECK_INPUT_MAX_BYTES = 64 * 1024;
/** The input fields deny-first reads. File content (Write `content`, Edit strings) is never
 *  parsed, so it is not capped: refusing it would only stop large files from being written. */
const CHECKED_FIELDS = Object.freeze([
  "command",
  "code",
  ...PATH_FIELDS,
  "pattern",
  "glob",
  "type",
]);

/**
 * Why an input is too large to check (deny it without parsing), or null.
 * @param {unknown} input
 * @returns {string|null}
 */
export function uncheckableInput(input) {
  if (!isPlain(input)) return null;
  const fields = /** @type {Record<string, unknown>} */ (input);
  let total = 0;
  for (const field of CHECKED_FIELDS) {
    const v = fields[field];
    if (v === undefined || v === null) continue;
    const bytes = Buffer.byteLength(typeof v === "string" ? v : (JSON.stringify(v) ?? ""));
    total += bytes;
    if (total > CHECK_INPUT_MAX_BYTES)
      return `the ${field} is over ${CHECK_INPUT_MAX_BYTES / 1024} KiB, too large to check: write it to a script file and run that file instead`;
  }
  return null;
}

// ── Talking to the broker ─────────────────────────────────────────────────────────────────

/**
 * The broker URL when it is plain http on 127.0.0.1 or [::1] with an explicit port and no
 * credentials, else null. `localhost` is refused: a hosts file can point it elsewhere.
 * @param {unknown} raw
 * @returns {URL|null}
 */
export function loopbackBrokerUrl(raw) {
  if (typeof raw !== "string" || !raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.username || url.password || !url.port) return null;
  return url.hostname === "127.0.0.1" || url.hostname === "[::1]" ? url : null;
}

/** Is `text` exactly Claude Code's PermissionRequest decision, with an allow that leaves the
 *  input as it was? Anything more or less is not printed. */
function isDecisionReply(text, toolInput) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return false;
  }
  if (!isPlain(v) || !sameKeys(v, ["hookSpecificOutput"])) return false;
  const out = v.hookSpecificOutput;
  if (!isPlain(out) || !sameKeys(out, ["hookEventName", "decision"])) return false;
  if (out.hookEventName !== "PermissionRequest" || !isPlain(out.decision)) return false;
  const d = out.decision;
  if (d.behavior === "allow")
    return (
      sameKeys(d, ["behavior", "updatedInput"]) && isDeepStrictEqual(d.updatedInput, toolInput)
    );
  if (d.behavior === "deny")
    return sameKeys(d, ["behavior", "message"]) && typeof d.message === "string";
  return false;
}

const preToolDeny = (reason) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
const permissionDeny = (reason) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: { behavior: "deny", message: reason },
    },
  });

/** POST `body`; the 200 reply's text, or null on any error, status, cap or the wait limit. */
async function post(url, body, headers, waitMs) {
  const { request: httpRequest } = await import("node:http");
  return new Promise((done) => {
    let settled = false;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    /** @type {import("node:http").ClientRequest|undefined} */
    let req;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req?.destroy();
      done(value);
    };
    req = httpRequest(
      url,
      {
        method: "POST",
        agent: false, // a fresh agent: never an environment proxy, never a pooled socket
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return finish(null);
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > HOOK_IO_MAX_BYTES) finish(null);
          else chunks.push(chunk);
        });
        res.on("end", () => finish(Buffer.concat(chunks).toString("utf8")));
        res.on("error", () => finish(null));
      },
    );
    timer = setTimeout(() => finish(null), waitMs);
    req.on("error", () => finish(null));
    req.end(body);
  });
}

/** Where and how to reach the broker, or null when the environment does not say. */
async function brokerTarget(env) {
  const url = loopbackBrokerUrl(env.FORGE_WS_BROKER_URL);
  const token = env.FORGE_WS_TOKEN;
  const session = env.FORGE_WS_SESSION;
  if (!url || typeof token !== "string" || !token || typeof session !== "string" || !session)
    return null;
  // Loaded only when the broker is needed: the PreToolUse path stays on Node built-ins.
  const broker = await import("./broker.js");
  const headers = { [broker.BROKER_TOKEN_HEADER]: token, [broker.BROKER_SESSION_HEADER]: session };
  return { url, session, headers, approvalSeconds: broker.approvalSeconds };
}

/** The events this script answers, as `--event=<name>` names them in the settings file. */
export const HOOK_EVENTS = Object.freeze(["PreToolUse", "PermissionRequest"]);
const EVENT_ARG = "--event=";
const UNREADABLE = "the hook payload could not be read; denied to fail closed";

/**
 * One hook run: what to print for this payload ("" for nothing). Never throws.
 *
 * With `event` (the settings file passes `--event=`), anything this script cannot act on is a
 * deny in that event's format: stdin that is not JSON (or over the cap), a payload that is not
 * an object, a missing or non-string tool_name, a tool_input that is not an object, a payload
 * for another event, an error. Without `event` (an older settings file) such input prints
 * nothing, as before.
 * @param {{stdin?: string|null, env?: Record<string, string|undefined>, waitMs?: number,
 *   extra?: readonly string[], event?: string}} [opts] `waitMs` overrides the broker wait
 *   (FORGE_WS_APPROVAL_SECONDS + HOOK_MARGIN_SECONDS); `extra`: more protected patterns;
 *   `event`: the event the settings file registered this run for
 * @returns {Promise<string>}
 */
export async function runHook({
  stdin = "",
  env = process.env,
  waitMs,
  extra = [],
  event: registered,
} = {}) {
  const fixed = HOOK_EVENTS.includes(registered ?? "") ? registered : null;
  const refuse = (reason) =>
    fixed === "PreToolUse" ? preToolDeny(reason) : fixed ? permissionDeny(reason) : "";
  try {
    let payload;
    try {
      payload = JSON.parse(String(stdin));
    } catch {
      return refuse(UNREADABLE);
    }
    if (!isPlain(payload) || typeof payload.tool_name !== "string" || !payload.tool_name)
      return refuse(UNREADABLE);
    if (!isPlain(payload.tool_input)) return refuse(UNREADABLE);
    const named = payload.hook_event_name;
    if (fixed && named !== undefined && named !== fixed)
      return refuse(`the payload is not for ${fixed}; denied to fail closed`);
    const event = fixed ?? named ?? "PermissionRequest";
    if (event !== "PreToolUse" && event !== "PermissionRequest") return "";
    const tool = payload.tool_name;
    const input = payload.tool_input;
    const cwd = typeof payload.cwd === "string" && isAbsolute(payload.cwd) ? payload.cwd : null;
    const toolUseId =
      typeof payload.tool_use_id === "string" && payload.tool_use_id
        ? payload.tool_use_id
        : undefined;
    const call = {
      tool_name: tool,
      ...(toolUseId ? { tool_use_id: toolUseId } : {}),
      ...(cwd ? { cwd } : {}),
    };

    let denied;
    try {
      // The size cap first: it bounds the work any single call can cause, so an input over it
      // is denied without being parsed.
      denied = uncheckableInput(input) ?? protectedCall(tool, input, { cwd, extra });
    } catch {
      denied = "the protected-path check failed"; // fail closed
    }
    if (denied) {
      const target = await brokerTarget(env).catch(() => null);
      if (target) {
        const note = { session: target.session, ...call, tool_input: {}, policy_deny: denied };
        await post(target.url, JSON.stringify(note), target.headers, HOOK_NOTE_WAIT_MS);
      }
      return event === "PreToolUse" ? preToolDeny(denied) : permissionDeny(denied);
    }
    if (event === "PreToolUse") return ""; // PreToolUse never allows: the normal rules decide

    const target = await brokerTarget(env);
    if (!target) return "";
    const limit =
      typeof waitMs === "number" && Number.isFinite(waitMs) && waitMs > 0
        ? waitMs
        : (target.approvalSeconds(env) + HOOK_MARGIN_SECONDS) * 1000;
    const body = JSON.stringify({ session: target.session, ...call, tool_input: input });
    const reply = await post(target.url, body, target.headers, limit);
    return reply !== null && isDecisionReply(reply, input) ? reply : "";
  } catch {
    return refuse("the hook failed; denied to fail closed");
  }
}

/**
 * The `timeout` (seconds) for the PermissionRequest hook in Claude Code's settings: the
 * approval wait plus two margins (the hook's own wait is one margin past the approval wait).
 * @param {number} approvalSec
 * @returns {number}
 */
export function hookTimeoutSeconds(approvalSec) {
  if (typeof approvalSec !== "number" || !Number.isFinite(approvalSec) || approvalSec <= 0)
    throw new Error("hookTimeoutSeconds: the approval wait must be a positive number of seconds");
  return Math.ceil(approvalSec) + 2 * HOOK_MARGIN_SECONDS;
}

/**
 * Write the private settings file `claude --settings <path>` reads: this script as the
 * PreToolUse and the PermissionRequest hook for every tool (exec form, `node <script>`, no
 * shell), and bypass mode disabled. The directory is 0700 and the file 0600 (POSIX), written
 * whole and renamed into place.
 * @param {string} dir a private directory (created when missing; a symlink is refused)
 * @param {{nodePath?: string, hookPath?: string, timeoutSec: number,
 *   protect?: readonly string[]}} opts absolute paths; `timeoutSec` for PermissionRequest;
 *   `protect`: extra patterns, passed to both hooks as `--protect=<pattern>`
 * @returns {string} the settings file's absolute path
 */
export function writeHookSettings(
  dir,
  { nodePath = process.execPath, hookPath = HOOK_PATH, timeoutSec, protect = [] },
) {
  if (typeof dir !== "string" || !dir)
    throw new Error("writeHookSettings: a directory is required");
  if (typeof nodePath !== "string" || !isAbsolute(nodePath))
    throw new Error("writeHookSettings: nodePath must be an absolute path");
  if (typeof hookPath !== "string" || !isAbsolute(hookPath))
    throw new Error("writeHookSettings: hookPath must be an absolute path");
  if (!Number.isSafeInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > HOOK_TIMEOUT_MAX_SECONDS)
    throw new Error(
      `writeHookSettings: timeoutSec must be a whole number 1..${HOOK_TIMEOUT_MAX_SECONDS}`,
    );
  protectedPathRule(protect); // throws on a pattern the hook could not read
  // `--event` tells the script its event even when stdin cannot be read, so it can deny in the
  // right format.
  const args = (event) => [
    hookPath,
    `${EVENT_ARG}${event}`,
    ...protect.map((p) => `${PROTECT_ARG}${p}`),
  ];
  const hook = (event, timeout) => [
    {
      matcher: "*",
      // A failed hook blocks the call (PreToolUse) or denies it (PermissionRequest), never lets
      // it through. Needs Claude Code 2.1.295+ (code.claude.com/docs/en/hooks, "Block the
      // action when a hook fails").
      hooks: [
        { type: "command", command: nodePath, args: args(event), timeout, onFailure: "block" },
      ],
    },
  ];
  const settings = {
    permissions: { disableBypassPermissionsMode: "disable" },
    hooks: {
      PreToolUse: hook("PreToolUse", HOOK_PRE_TIMEOUT_SECONDS),
      PermissionRequest: hook("PermissionRequest", timeoutSec),
    },
  };
  const home = resolve(dir);
  // lstat first: a symlink or a file in the folder's place is refused, never written through.
  // mkdir's mode never changes a folder that exists (one made under umask 022 is 0755), so the
  // folder is always chmodded to 0700, new or not.
  const notReal = "writeHookSettings: the settings folder must be a real directory";
  const found = lstatSync(home, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) throw new Error(`${notReal}, not a symlink or a file`);
  if (!found) mkdirSync(home, { recursive: true, mode: 0o700 });
  if (!lstatSync(home).isDirectory()) throw new Error(notReal);
  chmodSync(home, 0o700);
  const path = join(home, HOOK_SETTINGS_FILE);
  const temp = join(home, `.${globalThis.crypto.randomUUID()}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
  return path;
}

/** stdin as text, or null when it is over the cap. */
async function readStdin(max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  process.stdout.on("error", () => {
    process.exitCode = 0; // Claude Code went away; nothing to tell it
  });
  const args = process.argv.slice(2);
  const extra = args
    .filter((a) => a.startsWith(PROTECT_ARG))
    .map((a) => a.slice(PROTECT_ARG.length));
  const event = args.find((a) => a.startsWith(EVENT_ARG))?.slice(EVENT_ARG.length);
  let stdin = null;
  try {
    stdin = await readStdin(HOOK_IO_MAX_BYTES);
  } catch {
    stdin = null; // unreadable stdin is handled like garbage: a deny when the event is known
  }
  // Over the cap (null) reads as unparseable: a deny when the event is known.
  const out = await runHook({ stdin, extra, event });
  if (out) process.stdout.write(out);
}

// Run as a script (Claude Code runs `node <this file>`); importing it has no effect.
// realpath: node resolves the main module through symlinks (/tmp → /private/tmp on macOS).
const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === HOOK_PATH;
  } catch {
    return false;
  }
};
if (isMain())
  main().then(
    () => {
      process.exitCode = 0;
    },
    () => {
      process.exitCode = 0;
    },
  );

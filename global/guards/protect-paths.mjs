#!/usr/bin/env node
// PreToolUse guard — block reads/edits of secret/credential files and obviously destructive
// Bash. The whole rule set lives in Node (the secret-redact.sh → secret-redact.mjs pattern),
// for three reasons the shell version could not give:
//   1. ONE parser. The shell guard read its payload with jq, else a regex that stopped at the
//      first escaped quote — `echo "x"; cat .env` arrived as `echo \`, so every rule after it
//      silently missed (2 review-found bypasses, reproduced here as tests).
//   2. NO pipeline hazards. `printf … | grep -q` under `pipefail` fails when grep exits early
//      and printf takes SIGPIPE, so on a LARGE command the deny did not fire.
//   3. FAIL CLOSED. Exit 1 is a non-blocking hook error in Claude Code; `set -e` turned every
//      internal hiccup into a silent pass. Here any error denies with a reason (exit 2).
//
// Secret paths are matched per PATH TOKEN, never as a substring of the command: the command is
// split into shell words (quotes honoured), each simple command's FILE operands are found, and
// only those are tested. So `grep -rn process.env src`, `rg 'import\.meta\.env'`, `.env.example`
// and `messages.key.ts` pass, while `.env`, `.env.local`, `id_rsa`, `*.pem` and `*.key` stay
// blocked.
//
// The string of `sh -c …` / `eval …` is checked as a command line of its own, brace alternation
// (`.{env,x}`) is expanded, and the literal output of `$(echo …)` counts as part of its word.
//
// Every command is also NORMALIZED the way the shell would read it (see normalizeCommand):
// quotes and escapes removed, variables set earlier in the same command substituted
// (`f=.env; cat $f`), `$(echo …)`/`$(pwd)` replaced by their output, aliases and function
// bodies read as commands, `find -exec` and `xargs` given the files they act on, and inline
// programs (`python -c`, `node -e`, `perl -e`, `ruby -e`, `php -r`) scanned for secret paths,
// recursive deletes and the command strings they run. Data positions (echo text, commit
// messages, grep patterns, heredocs fed to cat) are left out of the destructive patterns.
//
// SCOPE: static analysis, not a sandbox. It cannot evaluate a program: a variable set outside
// the command, a value computed by a script, or a file read by a program it does not inspect
// stay unknown. Where an unknown would decide a destructive or remote-code verdict (a computed
// command name, a recursive delete of a computed path, eval of downloaded or decoded text) it
// fails closed. This layer sits behind the permission system and secret-redact.sh: best-effort
// hardening, never a boundary.
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

/**
 * @typedef {{cwd?: string, home?: string, readText?: (absPath: string) => string | null}} FsCtx
 * `bash`: the path is a Bash word. `dir`: it is searched RECURSIVELY (grep -r, rg, the Grep
 * tool), so a `secrets` directory itself is a secret store. `cwdUnknown`: the command changes
 * directory first, so a relative path cannot be resolved against the payload's cwd.
 * @typedef {FsCtx & {bash?: boolean, dir?: boolean, cwdUnknown?: boolean}} PathCtx
 * `brace`: an unquoted `{` (bash brace expansion). `subst`: the literal output of a
 * `$(echo …)`/`$(printf …)` inside the word.
 * `param`: an unquoted or double-quoted `$NAME`/`${…}` expansion. `inner`: the command names of
 * every `$(…)`/backtick/`<(…)` inside the word. `dyn`: a substitution whose output is not
 * known (anything but a literal echo/printf, `pwd` or `mktemp`).
 * @typedef {{text: string, glob: boolean, quoted: boolean, brace?: boolean, subst?: string[], param?: boolean, inner?: string[], dyn?: boolean, temp?: boolean}} Word
 * @typedef {{op: string, target: Word}} Redirect
 * `piped`: the segment reads the previous segment's output through `|`. `heredoc`: the bodies of
 * the heredocs fed to it (kept as data; an interpreter's is scanned as a program).
 * @typedef {{words: Word[], redirs: Redirect[], piped?: boolean, heredoc?: string[]}} Segment
 */

// ── What is a secret path. ONE predicate for a tool's path (Read/Edit/Grep/…) and for every
// file operand of a Bash command. Paths are compared with forward slashes (Claude Code sends
// native Windows paths) and case-insensitively (NTFS is; a `.ENV` is still a secret on POSIX).

/** Suffixes that mark a committed TEMPLATE of an env file (`.env.example`), never the real one. */
const ENV_TEMPLATE = new Set(["example", "sample", "template", "dist", "defaults"]);
/** Source and docs a `secrets/` directory legitimately holds in an app — a Next.js
 *  `app/docs/secrets/page.tsx` route, a Django `secrets` app. Code, not a secret store. */
const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx?|css|scss|sass|less|html?|py|rb|go|rs|java|kts?|swift|php|cs|c|cc|cpp|h|hpp|dart|exs?|scala|lua)$/i;
const SECRET_DIR = "path under secrets/ or .ssh/";

/** Forward slashes, no trailing slash (a trailing slash names the directory itself).
 *  @param {string} s */
const slashes = (s) =>
  String(s)
    .replaceAll("\\", "/")
    .replace(/(.)\/+$/, "$1");

/**
 * The kind of protected secret `raw` names, or null. In a Bash word (`ctx.bash`) a backslash is
 * usually regex text (`process\.env`), so only a drive/UNC-shaped word is re-slashed, and a bare
 * `name.env` is NOT an env file there: it is indistinguishable from `process.env`.
 * @param {string} raw
 * @param {PathCtx} [ctx]
 * @returns {string | null}
 */
export function secretKind(raw, ctx = {}) {
  const text = String(raw ?? "");
  const p =
    !ctx.bash || /^[A-Za-z]:\\|^\\\\/.test(text) ? slashes(text) : text.replace(/(.)\/+$/, "$1");
  if (!p) return null;
  const segs = p.split("/");
  const base = segs[segs.length - 1];
  const lower = segs.map((s) => s.toLowerCase());
  // `.env`, `.env.local`, `.env-local`, `.env-prod.local` — but not the `.env.example` template.
  // Segments are `\w+` so a separator can only be `.` or `-` between them: linear to match
  // (`[\w-]+` let `--…` split exponentially many ways, CodeQL js/redos).
  const env = /^\.env((?:[.-]\w+)*)~?$/i.exec(base);
  if (env) {
    if (!ENV_TEMPLATE.has(env[1].split(/[.-]/).pop()?.toLowerCase() ?? "")) return "env file";
  } else if (/.\.env$/i.test(base) && (!ctx.bash || segs.length > 1)) {
    return "env file"; // `prod.env`, `docker/app.env`
  }
  if (
    /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/i.test(base) ||
    /\.(?:pem|key)(?:\.(?:bak|old|orig|backup|save|tmp))?~?$/i.test(base)
  )
    return "credential/key file";
  if (lower.includes(".ssh")) return SECRET_DIR;
  if (lower.slice(0, -1).includes("secrets") && !CODE_FILE.test(base)) return SECRET_DIR;
  // A recursive search of the store itself (`grep -r KEY ./secrets/`, Grep on /run/secrets)
  // reads every file in it; the code-file exemption above is for single files like page.tsx.
  if (ctx.dir && lower.at(-1) === "secrets") return SECRET_DIR;
  if (
    /^(?:\.netrc|_netrc|\.git-credentials)$/i.test(base) ||
    (lower.at(-2) === ".aws" && lower.at(-1) === "credentials")
  )
    return "credential store";
  if (/^\.npmrc$/i.test(base) && npmrcIsSecret(p, ctx)) return "credential store";
  return null;
}

/**
 * True iff an npmrc's text carries a literal registry credential. `${NPM_TOKEN}` — the usual CI
 * spelling — references the environment and holds no secret, so it does not count.
 * @param {string} text
 */
export function npmrcHasToken(text) {
  const auth = /^[ \t]*(?:[^\s=#;]*:)?_(?:authToken|auth|password)[ \t]*=[ \t]*(.*)$/gim;
  for (const m of String(text).matchAll(auth)) {
    const v = m[1].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (v && !/^\$\{[A-Za-z_]\w*\}$/.test(v)) return true;
  }
  return false;
}

/**
 * A project `.npmrc` is ordinary config (`registry=`, `engine-strict=`) and reading it is
 * routine; only one holding a literal token is a credential store. The user-level npmrc is where
 * `npm login` writes the token, so it is always protected, and so is any spelling this guard
 * cannot resolve (`$DIR/.npmrc`, or a relative one after `cd`): fail closed.
 * @param {string} p forward-slashed path
 * @param {PathCtx} ctx
 */
function npmrcIsSecret(p, ctx) {
  if (/^~[^/]*\//.test(p) || /^\$\{?HOME\}?\//.test(p)) return true;
  if (/[$`]/.test(p)) return true;
  // `cd ~ && cat .npmrc`: the payload cwd is no longer where a relative path points.
  if (ctx.cwdUnknown && !/^(?:[A-Za-z]:)?\//.test(p)) return true;
  const cwd = slashes(ctx.cwd ?? process.cwd()).toLowerCase();
  const abs = slashes(/^(?:[A-Za-z]:)?\//.test(p) ? p : resolve(ctx.cwd ?? process.cwd(), p));
  // Only the project's own npmrc is ordinary config. One outside the project is user-level
  // or global (`~/.npmrc`, `/etc/npmrc`): protected without looking for HOME, which Git Bash
  // rewrites (`/home/u` → `C:/Program Files/Git/home/u`) before node reads it on Windows.
  const lowerAbs = abs.toLowerCase();
  if (lowerAbs !== cwd && !lowerAbs.startsWith(`${cwd.replace(/\/$/, "")}/`)) return true;
  const home = slashes(ctx.home ?? homedir()).toLowerCase();
  if (abs.slice(0, abs.lastIndexOf("/")).toLowerCase() === home) return true;
  return npmrcHasToken((ctx.readText ?? readHead)(abs) ?? "");
}

/**
 * The first MiB of a regular file, or null. Never opens a FIFO or a device: a blocking read
 * would hang the hook.
 * @param {string} p
 */
function readHead(p) {
  let fd;
  try {
    if (!statSync(p).isFile()) return null;
    fd = openSync(p, "r");
    const buf = Buffer.alloc(1 << 20);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// ── Globs. `cat .e*v` reads `.env` without ever spelling it, so a wildcard operand is tested
// against representative secret names. The shell never expands `*` to a dotfile, so a `.`-led
// name is only reachable by a glob that itself starts with `.`; a glob with no literal
// characters (`*`, `*.*`) is not a targeted read, so `grep -r x *` stays allowed.
const GLOB_SAMPLES = [
  ".env",
  ".env.local",
  ".env.production",
  ".env-local",
  "prod.env",
  "id_rsa",
  "id_ed25519",
  "server.pem",
  "server.key",
  ".netrc",
  "_netrc",
  ".git-credentials",
];

/** @param {string} glob one path segment */
function globRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    const close = c === "[" ? glob.indexOf("]", i + 2) : -1;
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (close > 0) {
      const body = glob.slice(i + 1, close).replace(/^[!^]/, "^");
      re += `[${body.replaceAll("\\", "\\\\")}]`;
      i = close;
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** More alternatives than this and the expansion is not trusted (callers fail closed). */
const BRACE_LIMIT = 64;

/**
 * Brace alternation, as bash and ripgrep/the Grep tool expand it: `*.{env,pem}` →
 * [`*.env`, `*.pem`]. A `{…}` with no top-level comma (`${HOME}`, `{}`) is literal. At most
 * BRACE_LIMIT results; a caller that gets that many treats the word as matching (fail closed).
 * @param {string} s
 * @returns {string[]}
 */
export function expandBraces(s) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} str */
  const walk = (str) => {
    if (out.length >= BRACE_LIMIT) return;
    // One pass, innermost group first (`{a,{b,c}}` → `{a,b}`, `{a,c}` → …): linear per call.
    /** @type {{at: number, cuts: number[]}[]} */
    const open = [];
    for (let k = 0; k < str.length; k++) {
      const ch = str[k];
      if (ch === "{") open.push({ at: k, cuts: [] });
      else if (ch === "," && open.length) open[open.length - 1].cuts.push(k);
      else if (ch === "}" && open.length) {
        const g = /** @type {{at: number, cuts: number[]}} */ (open.pop());
        if (!g.cuts.length) continue;
        let from = g.at + 1;
        for (const cut of [...g.cuts, k]) {
          walk(str.slice(0, g.at) + str.slice(from, cut) + str.slice(k + 1));
          from = cut + 1;
        }
        return;
      }
    }
    out.push(str);
  };
  walk(String(s));
  return out;
}

/**
 * True iff the wildcard pattern `glob` (a shell glob, an `rg -g` glob, the Grep tool's `glob`)
 * can select a protected secret file by name. Brace alternatives are tested one by one, and a
 * literal alternative (`{.env,x}`) is tested as a path.
 * @param {string} glob
 * @param {PathCtx} [ctx]
 */
export function globMatchesSecret(glob, ctx = {}) {
  const g = slashes(glob);
  if (g.startsWith("!")) return false; // an exclusion (`rg -g '!.env'`) never selects a file
  const alts = expandBraces(g);
  if (alts.length >= BRACE_LIMIT) return true;
  return alts.some((alt) => {
    const base = alt.split("/").pop() ?? "";
    // No wildcard in the name: the caller's literal check covers the word itself; an
    // alternative the braces produced gets that check here.
    if (!/[*?[]/.test(base)) return alt !== g && secretKind(alt, ctx) !== null;
    let re;
    try {
      re = globRegExp(base);
    } catch {
      return true; // an unparsable class: fail closed
    }
    const dotted = base.startsWith(".");
    const literal = base.replace(/\[[^\]]*\]|[*?.]/g, "");
    return GLOB_SAMPLES.some(
      (s) => (s.startsWith(".") ? dotted : literal.length > 0) && re.test(s),
    );
  });
}

// ── Shell words. Enough of POSIX sh to find each simple command, its operands and its
// redirections — NOT a parser. Quotes are honoured, so a quoted `;`, `>` or space never splits a
// word, and a quoted `*` is not a glob.

/**
 * Decode a `$'…'` (ANSI-C) string that starts at `cmd[i] === "$"`: `$'\x2eenv'` is `.env`.
 * @param {string} cmd
 * @param {number} i
 */
function ansiC(cmd, i) {
  /** @type {Record<string, string>} */
  const simple = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v" };
  let s = "";
  let j = i + 2;
  for (; j < cmd.length && cmd[j] !== "'"; j++) {
    if (cmd[j] !== "\\" || j + 1 >= cmd.length) {
      s += cmd[j];
      continue;
    }
    const e = cmd[++j];
    const hex = /^[0-9a-fA-F]+/.exec(cmd.slice(j + 1, j + (e === "x" ? 3 : 5)));
    const oct = /^[0-7]{1,3}/.exec(cmd.slice(j, j + 3));
    if ((e === "x" || e === "u") && hex) {
      s += String.fromCharCode(Number.parseInt(hex[0], 16));
      j += hex[0].length;
    } else if (oct) {
      s += String.fromCharCode(Number.parseInt(oct[0], 8));
      j += oct[0].length - 1;
    } else s += simple[e] ?? e;
  }
  return { text: s, end: j };
}

/** Shells that execute a heredoc body as code — theirs is scanned instead of skipped. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish"]);

/** `/usr/bin/CAT.exe` → `cat`. @param {string} t */
const cmdName = (t) =>
  (t.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase().replace(/\.exe$/, "");

/**
 * Split a Bash command into simple-command segments. `;` `&` `|` newlines and `( )` end a
 * segment; `$( … )`, backticks and `<( … )` are scanned as nested segments; a heredoc body is
 * skipped as data unless it is fed to a shell. Inside `$(( … ))` / `(( … ))` arithmetic, `<`
 * and `>` are operators (`1<<2` is a shift, not a heredoc) and a newline is not a command end.
 * @param {string} cmd
 * @returns {Segment[] & {lossy?: boolean}}
 */
export function shellSegments(cmd) {
  /** @type {Segment[]} */
  const done = [];
  /** @returns {{words: Word[], redirs: Redirect[], cur: Word | null, redir: string | null, pipeIn: boolean}} */
  const fresh = () => ({ words: [], redirs: [], cur: null, redir: null, pipeIn: false });
  let ctx = fresh();
  /** @type {{ctx: ReturnType<typeof fresh>, kind: string, dq: boolean, arith: number, start: number}[]} */
  const stack = [];
  let dq = false; // inside "…"
  let lossy = false;
  let unclosedSingle = false;
  let arith = -1; // ≥ 0 inside arithmetic: the count of `(` open within it
  /** @type {{delim: string, strip: boolean, exec: boolean, seg?: Segment}[]} */
  const heredocs = [];
  /** @param {string} s @param {boolean} [glob] @param {boolean} [quoted] */
  const add = (s, glob = false, quoted = false) => {
    ctx.cur ??= { text: "", glob: false, quoted: false };
    ctx.cur.text += s;
    if (glob) ctx.cur.glob = true;
    if (quoted) ctx.cur.quoted = true;
  };
  const endWord = () => {
    const w = ctx.cur;
    if (!w) return;
    ctx.cur = null;
    const op = ctx.redir;
    if (!op) {
      ctx.words.push(w);
      return;
    }
    ctx.redir = null;
    if (op === "<<" || op === "<<-") {
      heredocs.push({
        delim: w.text,
        strip: op === "<<-",
        // `sudo bash <<EOF`: the command past its wrappers, not the literal first word.
        exec: SHELLS.has(commandOf(ctx.words)?.name ?? ""),
      });
    } else ctx.redirs.push({ op, target: w });
  };
  /** @param {boolean} [pipeOut] the segment ends in `|`: the next one reads its output */
  const endSeg = (pipeOut = false) => {
    endWord();
    if (ctx.words.length || ctx.redirs.length) {
      /** @type {Segment} */
      const seg = { words: ctx.words, redirs: ctx.redirs, piped: ctx.pipeIn };
      done.push(seg);
      for (const h of heredocs) h.seg ??= seg; // the command its pending heredocs feed
    }
    ctx.pipeIn = pipeOut;
    ctx.words = [];
    ctx.redirs = [];
    ctx.redir = null;
  };
  /** @param {string} kind */
  const open = (kind) => {
    stack.push({ ctx, kind, dq, arith, start: done.length });
    ctx = fresh();
    dq = false;
    arith = kind === "$((" || kind === "((" ? 0 : -1;
  };
  const close = () => {
    endSeg();
    const f = /** @type {(typeof stack)[number]} */ (stack.pop());
    const inner = done.slice(f.start);
    ctx = f.ctx;
    dq = f.dq;
    arith = f.arith;
    if (f.kind === "(" || f.kind === "((") return;
    add("$()"); // an expansion inside a word: no longer a literal path
    const w = /** @type {Word} */ (ctx.cur);
    const names = inner.map((seg) => commandOf(seg.words)?.name ?? "").filter(Boolean);
    w.inner = [...(w.inner ?? []), ...names];
    // `cat "$(echo .env)"`: the literal words an echo/printf prints are what the word holds.
    const c = inner.length === 1 && !inner[0].redirs.length ? commandOf(inner[0].words) : null;
    if (c && (c.name === "echo" || c.name === "printf")) {
      const out = c.args.filter((a) => !/^-[neE]+$/.test(a.text)).map((a) => a.text);
      w.subst = [...(w.subst ?? []), ...out];
      if (c.args.some((a) => a.glob)) w.glob = true;
      if (c.args.some((a) => a.param || a.dyn)) w.dyn = true;
    } else if (c && c.name === "pwd") w.subst = [...(w.subst ?? []), "."];
    else if (c && c.name === "mktemp") w.temp = true;
    else w.dyn = true;
  };
  /** @param {number} i index of the newline ending the line that owns the heredocs */
  const skipHeredocs = (i) => {
    let pos = i + 1;
    for (const h of heredocs) {
      const body = [];
      while (pos < cmd.length) {
        let e = cmd.indexOf("\n", pos);
        if (e < 0) e = cmd.length;
        const line = cmd.slice(pos, e);
        pos = e + 1;
        if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
        body.push(line);
      }
      if (h.seg) h.seg.heredoc = [...(h.seg.heredoc ?? []), body.join("\n")];
    }
    heredocs.length = 0;
    return pos - 1;
  };
  /** At a command's start (only keywords so far) or after `for`: `((` there opens arithmetic,
   *  not two subshells. */
  const atCommandStart = () =>
    !ctx.cur && ctx.words.every((w) => KEYWORDS.has(w.text) || w.text === "for");
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const next = cmd[i + 1];
    if (dq) {
      if (c === '"') dq = false;
      else if (c === "\\" && next !== undefined && '"\\$`\n'.includes(next)) {
        if (next !== "\n") add(next, false, true);
        i++;
      } else if (c === "$" && next === "(" && cmd[i + 2] === "(") {
        open("$((");
        i += 2;
      } else if (c === "$" && next === "(") {
        open("$(");
        i++;
      } else if (c === "`") open("`");
      else {
        add(c, false, true);
        if (c === "$" && next !== undefined && PARAM_START.test(next))
          /** @type {Word} */ (ctx.cur).param = true;
      }
      continue;
    }
    if (arith >= 0 && "()<>#\n".includes(c)) {
      if (c === "(") arith++;
      else if (c === ")" && arith > 0) arith--;
      else if (c === ")") {
        if (next === ")") i++;
        close();
        continue;
      }
      if (c === "\n") endWord();
      else add(c);
      continue;
    }
    if (c === "\\") {
      if (next !== undefined && next !== "\n") add(next, false, true);
      i++;
    } else if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) unclosedSingle = true;
      const end = j < 0 ? cmd.length : j;
      add(cmd.slice(i + 1, end), false, true);
      i = end;
    } else if (c === '"') {
      dq = true;
      add("", false, true);
    } else if (c === "$" && next === "'") {
      const { text, end } = ansiC(cmd, i);
      add(text, false, true);
      i = end;
    } else if (c === "$" && next === "(" && cmd[i + 2] === "(") {
      open("$((");
      i += 2;
    } else if (c === "$" && next === "(") {
      open("$(");
      i++;
    } else if (c === "`") {
      if (stack.at(-1)?.kind === "`") close();
      else open("`");
    } else if (c === "(" && next === "(" && atCommandStart()) {
      open("((");
      i++;
    } else if (c === "(") open("(");
    else if (c === ")") {
      if (stack.length && stack.at(-1)?.kind !== "`") close();
      else endSeg();
    } else if (c === "\n") {
      endSeg();
      if (heredocs.length) {
        if (heredocs.some((h) => h.exec)) heredocs.length = 0;
        else i = skipHeredocs(i);
      }
    } else if (c === " " || c === "\t" || c === "\r") endWord();
    else if (c === "#" && !ctx.cur) {
      const e = cmd.indexOf("\n", i);
      i = (e < 0 ? cmd.length : e) - 1; // a comment runs to the end of the line
    } else if (c === ";") endSeg();
    else if (c === "|") {
      // `a | b` and `a |& b` pipe; `a || b` does not.
      const pipe = next !== "|" && cmd[i - 1] !== "|";
      if (next === "&") i++;
      endSeg(pipe);
    } else if (c === "&") {
      if (next === ">") {
        endWord();
        i += cmd[i + 2] === ">" ? 2 : 1;
        ctx.redir = ">";
      } else endSeg();
    } else if (c === "<" || c === ">") {
      // `2>file`: a bare number right before the operator is the fd, not an operand.
      if (ctx.cur && !ctx.cur.quoted && /^\d+$/.test(ctx.cur.text)) ctx.cur = null;
      else endWord();
      if (next === "(") {
        open(`${c}(`); // process substitution: a nested command used as a file argument
        i++;
        continue;
      }
      let op = c;
      if (c === "<" && cmd.startsWith("<<<", i)) {
        op = "<<<";
        i += 2;
      } else if (c === "<" && next === "<") {
        op = "<<";
        i++;
        if (cmd[i + 1] === "-") {
          op = "<<-";
          i++;
        }
      } else if (next === ">") {
        op = c === "<" ? "<>" : ">>";
        i++;
      } else if (c === ">" && next === "|") i++;
      else if (next === "&") {
        op = `${c}&`;
        i++;
      }
      ctx.redir = op;
    } else {
      add(c, c === "*" || c === "?" || c === "[");
      if (c === "{") /** @type {Word} */ (ctx.cur).brace = true; // bash brace expansion
      if (c === "$" && next !== undefined && PARAM_START.test(next))
        /** @type {Word} */ (ctx.cur).param = true;
    }
  }
  // An open quote or substitution at the end: the split may have lost structure, so callers
  // also judge the raw text (fail closed).
  if (dq || stack.length || unclosedSingle) lossy = true;
  while (stack.length) close();
  endSeg();
  return Object.assign(done, { lossy });
}

/** The character after `$` that starts a parameter expansion (`$x`, `${x}`, `$1`, `$@`). */
const PARAM_START = /[A-Za-z_{0-9@*#?$!]/;

// ── Commands: which word runs, and which of its arguments are FILES it reads or writes.

/** Shell keywords that may precede the command word. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);
/** Wrappers that run the next word as the command → their options that take a value.
 *  @type {Record<string, string[]>} */
const WRAPPERS = {
  sudo: [
    "-u",
    "-g",
    "-C",
    "-D",
    "-h",
    "-p",
    "-r",
    "-t",
    "-U",
    "-T",
    "--user",
    "--group",
    "--chdir",
  ],
  doas: ["-u", "-C"],
  env: ["-u", "-C", "-S", "--unset", "--chdir", "--split-string"],
  command: [],
  builtin: [],
  busybox: [],
  exec: ["-a"],
  nohup: [],
  nice: ["-n", "--adjustment"],
  ionice: ["-c", "-n", "-p"],
  stdbuf: ["-i", "-o", "-e"],
  time: ["-f", "-o", "--format", "--output"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  xargs: ["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s", "--arg-file", "--delimiter"],
};

/** Commands that change the working directory for what follows them. */
const CHDIR = new Set(["cd", "pushd", "popd", "chdir"]);
/** A wrapper option that runs the command in another directory: `env -C DIR`, `sudo -D DIR`,
 *  and sudo's login shell (`-i`, alone or in a cluster), which starts in the target's home.
 *  @param {string} name @param {string} a */
const wrapperChdir = (name, a) =>
  (name === "env" && /^(?:-C|--chdir)(?:=|$)/.test(a)) ||
  (name === "sudo" && (/^(?:-D|--chdir|--login)(?:=|$)/.test(a) || /^-[A-Za-z]*i/.test(a)));

/**
 * The command a segment runs, past `VAR=val` prefixes, keywords and wrappers. `chdir`: a
 * wrapper runs it in another directory.
 * @param {Word[]} words
 * @returns {{name: string, args: Word[], chdir: boolean} | null}
 */
function commandOf(words) {
  let i = 0;
  let chdir = false;
  while (i < words.length) {
    const w = words[i];
    // `FOO="a b" cat .env`: an assignment even when its value is quoted.
    if (/^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(w.text) || KEYWORDS.has(w.text)) {
      i++;
      continue;
    }
    const name = cmdName(w.text);
    const values = WRAPPERS[name];
    if (!values) return { name, args: words.slice(i + 1), chdir };
    let positional = name === "timeout" ? 1 : 0; // timeout DURATION cmd…
    for (i++; i < words.length; ) {
      const a = words[i].text;
      if (a === "--") {
        i++;
        break;
      }
      if (a.length > 1 && a.startsWith("-")) {
        if (wrapperChdir(name, a)) chdir = true;
        i += values.includes(a) ? 2 : 1;
      } else if (positional-- > 0) i++;
      else break;
    }
  }
  return null;
}

/**
 * How a command's arguments map to files. `patternFirst`: its first operand is a pattern or a
 * program (grep, sed, awk, jq), not a file. `dirs`: it searches a directory operand recursively
 * (grep, rg, ag, git grep). `strict`: every option value is checked as a path, even the `=`
 * value of an option not listed (`diff --from-file=.env`). `opts` names the options that take a
 * value:
 *   file    — a path (checked); it also supplies the pattern/program (`grep -f`, `sed -f`)
 *   pattern — a pattern or program, not a path; it supplies the pattern (`grep -e`, `sed -e`)
 *   glob    — a file glob, checked as one (`rg -g`, `grep --include`)
 *   value   — a count, size or delimiter, still checked as a path: FAIL CLOSED, because one
 *             table serves many commands and a flag it wrongly lists (`cat -n`) must never
 *             hide the file after it. A real count is never a secret name.
 *   skip    — any other non-path value (`git log --grep`, `rg -t`, `grep -A`)
 *   skip2 / file2 — two-word options (`jq --arg k v` / `jq --rawfile k FILE`)
 *   glued   — an optional value that is only ever glued (`sed -i[SUFFIX]`)
 * Short options are read getopt style: in a cluster (`-rnwe KEY`, `-eKEY`, `-n5`) letters are
 * flags up to the first one that takes a value, which is the rest of the word or else the next
 * word. Any option not listed is a flag.
 * @typedef {{patternFirst?: boolean, dirs?: boolean, strict?: boolean, opts?: Record<string, string>}} ArgSpec
 */
/** @param {string} kind @param {string[]} names */
const kinds = (kind, names) => Object.fromEntries(names.map((n) => [n, kind]));

/** @type {ArgSpec} */
const GREP = {
  patternFirst: true,
  dirs: true,
  opts: {
    ...kinds("pattern", ["-e", "--regexp"]),
    ...kinds("file", ["-f", "--file"]),
    ...kinds("glob", ["--include"]),
    ...kinds("skip", ["-A", "-B", "-C", "-m", "-d", "-D", "--exclude", "--exclude-dir"]),
    ...kinds("skip", ["--context", "--after-context", "--before-context", "--max-count"]),
    ...kinds("skip", ["--label", "--binary-files", "--devices", "--directories"]),
  },
};
/** @type {ArgSpec} */
const RG = {
  patternFirst: true,
  dirs: true,
  opts: {
    ...kinds("pattern", ["-e", "--regexp"]),
    ...kinds("file", ["-f", "--file"]),
    ...kinds("glob", ["-g", "--glob", "--iglob"]),
    ...kinds("skip", ["-A", "-B", "-C", "-m", "-t", "-T", "-r", "-E", "-M", "-j", "-d"]),
    ...kinds("skip", ["--type", "--type-not", "--type-add", "--type-clear", "--replace"]),
    ...kinds("skip", ["--context", "--after-context", "--before-context", "--max-count"]),
    ...kinds("skip", ["--encoding", "--engine", "--sort", "--sortr", "--color", "--colors"]),
    ...kinds("skip", ["--max-columns", "--threads", "--max-depth", "--max-filesize", "--pre"]),
    ...kinds("skip", ["--pre-glob", "--path-separator", "--context-separator"]),
  },
};
/** @type {ArgSpec} */
const AG = {
  patternFirst: true,
  dirs: true,
  opts: kinds("skip", ["-A", "-B", "-C", "-m", "-G", "-g", "--ignore", "--ignore-dir", "--depth"]),
};
/** @type {ArgSpec} */
const SED = {
  patternFirst: true,
  opts: {
    ...kinds("pattern", ["-e", "--expression"]),
    ...kinds("file", ["-f", "--file"]),
    ...kinds("skip", ["-l", "--line-length"]),
    ...kinds("glued", ["-i", "-I"]), // `sed -i.bak`, and GNU reads `-ie` as suffix `e`
  },
};
/** @type {ArgSpec} */
const AWK = {
  patternFirst: true,
  opts: {
    ...kinds("pattern", ["-e", "--source"]),
    ...kinds("file", ["-f", "--file"]),
    ...kinds("skip", ["-v", "-F", "--assign", "--field-separator"]),
  },
};
/** @type {ArgSpec} */
const JQ = {
  patternFirst: true,
  opts: {
    ...kinds("file", ["-f", "--from-file"]),
    ...kinds("skip", ["--indent", "-L"]),
    ...kinds("skip2", ["--arg", "--argjson"]),
    ...kinds("file2", ["--slurpfile", "--rawfile"]),
  },
};
/** Plain readers and writers (cat, head, sort, cp, …): every non-flag word is checked. */
/** @type {ArgSpec} */
const PLAIN = {
  strict: true,
  opts: kinds("value", ["-n", "-c", "--lines", "--bytes", "-k", "-t", "-S", "-T", "-w", "-d"]),
};

/** Commands that print file content → how to find their file operands.
 *  @type {Record<string, ArgSpec>} */
const READERS = {
  ...Object.fromEntries(
    [
      ...["cat", "tac", "nl", "head", "tail", "less", "more", "most", "bat", "batcat"],
      ...["xxd", "od", "hexdump", "strings", "base64", "sort", "uniq", "cut", "paste"],
      ...["fold", "rev", "diff", "cmp", "dd"],
      // A file sourced, opened in an editor, archived or sent is read just the same.
      ...["source", ".", "vim", "vi", "nvim", "nano", "emacs", "micro", "ed", "code", "subl"],
      ...["tar", "zip", "7z", "gzip", "bzip2", "xz", "zstd", "scp", "rsync", "curl", "wget"],
    ].map((n) => [n, PLAIN]),
  ),
  ...Object.fromEntries(["grep", "egrep", "fgrep"].map((n) => [n, GREP])),
  rg: RG,
  ag: AG,
  ack: AG,
  sed: SED,
  ...Object.fromEntries(["awk", "gawk", "mawk", "nawk"].map((n) => [n, AWK])),
  jq: JQ,
  yq: JQ,
};
/** git subcommands that print file or history content (RA-05, HI-07). */
const GIT_READERS = new Set([
  ...["show", "log", "diff", "stash", "cat-file", "archive", "grep", "blame", "annotate"],
  ...["show-index", "bundle", "whatchanged"],
]);
/** show/log/diff print the content of every file under a directory pathspec, like grep -r. */
/** @type {ArgSpec} */
const GIT_LOG = {
  dirs: true,
  opts: {
    ...kinds("value", ["-L"]), // `-L1,5:.env` / `-L :fn:.env` read that file's history
    ...kinds("skip", ["--grep", "--author", "--committer", "--format", "--pretty", "-S", "-G"]),
    ...kinds("skip", ["-n", "--max-count", "--skip", "--since", "--until", "--date", "-U"]),
  },
};
/** @type {ArgSpec} */
const GIT_GREP = {
  patternFirst: true,
  dirs: true,
  opts: {
    ...kinds("pattern", ["-e"]),
    ...kinds("file", ["-f"]),
    ...kinds("skip", ["-A", "-B", "-C", "-m", "-O", "--max-depth", "--threads"]),
  },
};
/** git's global options that take a value (`git -C dir show …`). */
const GIT_GLOBAL_VALUES = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
/** Commands that WRITE to their file operands (HI-06). */
const WRITERS = new Set(["tee", "cp", "mv", "install", "ln", "truncate"]);

/**
 * A word's candidate paths: itself, the value of `key=path` (`dd of=`), the path of `REV:path`
 * (`git show HEAD:.env`, the index forms `:.env` and `:0:.env`) and of `@file`
 * (`curl -d @file`).
 * @param {string} t
 */
function pathCandidates(t) {
  const out = [t];
  const eq = /^[A-Za-z_][\w.-]*=([\s\S]*)$/.exec(t);
  if (eq) out.push(eq[1], eq[1].replace(/^[@<]/, "")); // `-F file=@.env`, `--data=<.env`
  const colon = t.indexOf(":");
  if (colon >= 0 && !/^[A-Za-z]:[\\/]/.test(t)) {
    out.push(t.slice(colon + 1));
    const last = t.lastIndexOf(":");
    if (last !== colon) out.push(t.slice(last + 1));
  }
  if (t.startsWith("@")) out.push(t.slice(1));
  return out;
}

/**
 * The file operands among a command's arguments, under `spec`.
 * @param {Word[]} args
 * @param {ArgSpec} spec
 * @returns {{word: Word, glob?: boolean}[]}
 */
function operands(args, spec) {
  const opts = spec.opts ?? {};
  /** @type {{word: Word, glob?: boolean}[]} */
  const out = [];
  /** @type {Word[]} */
  const positional = [];
  let patternGiven = false;
  let endOfOpts = false;
  /** @param {string} kind @param {Word} word */
  const value = (kind, word) => {
    if (kind === "file" || kind === "pattern") patternGiven = true;
    if (kind === "glob") out.push({ word, glob: true });
    else if (kind === "file" || kind === "file2" || kind === "value") out.push({ word });
  };
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    const t = w.text;
    if (endOfOpts || t.length < 2 || !t.startsWith("-")) {
      positional.push(w);
      continue;
    }
    if (t === "--") {
      endOfOpts = true;
      continue;
    }
    if (t.startsWith("--")) {
      const eq = t.indexOf("=");
      const kind = opts[eq > 0 ? t.slice(0, eq) : t] ?? (spec.strict && eq > 0 ? "value" : "");
      if (!kind) continue;
      if (eq > 0) value(kind, { ...w, text: t.slice(eq + 1) });
      else if (kind === "skip2" || kind === "file2") {
        if (kind === "file2" && args[i + 2]) value(kind, args[i + 2]);
        i += 2;
      } else if (args[i + 1]) value(kind, args[++i]);
      continue;
    }
    for (let j = 1; j < t.length; j++) {
      const kind = opts[`-${t[j]}`];
      if (!kind) continue; // a flag letter
      if (kind === "glued") break;
      const rest = t.slice(j + 1);
      if (rest) value(kind, { ...w, text: rest });
      else if (args[i + 1]) value(kind, args[++i]);
      break;
    }
  }
  if (spec.patternFirst && !patternGiven) positional.shift();
  return [...out, ...positional.map((word) => ({ word }))];
}

/**
 * @param {Word} word
 * @param {PathCtx} ctx
 * @param {boolean} [asGlob]
 */
function isSecretWord(word, ctx, asGlob = false) {
  // `cat .{env,x}` is `cat .env .x`; an expansion too large to trust fails closed.
  const texts = word.brace ? expandBraces(word.text) : [word.text];
  if (texts.length >= BRACE_LIMIT) return true;
  texts.push(...(word.subst ?? []));
  return texts.some((t) =>
    pathCandidates(t).some(
      (c) => secretKind(c, ctx) !== null || ((asGlob || word.glob) && globMatchesSecret(c, ctx)),
    ),
  );
}

/**
 * The command string of `sh -c STRING` (`bash -lc …`, `bash -o pipefail -c …`), or null.
 * @param {Word[]} args
 */
function shellCommandString(args) {
  let c = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (t.startsWith("--")) continue; // `--norc`, `--login`, `--`
    if (/^[-+][A-Za-z]+$/.test(t)) {
      if (t[0] === "-" && t.includes("c")) c = true;
      if (/[oO]$/.test(t)) i++; // `-o pipefail`, `-euo pipefail`, `-O extglob`
      continue;
    }
    return c ? t : null;
  }
  return null;
}

/** `sh -c` / `eval` nesting deeper than this is not unpicked: it fails closed. */
const MAX_NEST = 8;

const READ_REASON =
  "reading a protected secret path via Bash is blocked. Read it yourself if intended.";
const REDIRECT_REASON =
  "reading a protected secret path via input redirection is blocked. Read it yourself if intended.";
const WRITE_REASON =
  "writing to a protected secret path via Bash is blocked. Edit it yourself if intended.";
const NEST_REASON = `a command nested more than ${MAX_NEST} levels deep in sh -c / eval cannot be checked — blocking to fail closed.`;

/**
 * The reason a Bash command reads or writes a protected secret path (P0-04, HI-06), or null.
 * Checked per simple command: redirection targets, a writer's operands and a reader's FILE
 * operands, never a grep pattern, a commit message or a `--grep=` value. The string of
 * `bash -c …` and `eval …` is checked as a command line of its own.
 * @param {string} cmd
 * @param {PathCtx} [fsCtx]
 * @param {number} [depth] `sh -c` / `eval` nesting, for the fail-closed bound
 * @returns {string | null}
 */
export function secretShellAccess(cmd, fsCtx = {}, depth = 0) {
  if (depth > MAX_NEST) return NEST_REASON;
  const segments = shellSegments(String(cmd));
  // `cd ~ && cat .npmrc`: once the command changes directory, a relative path no longer
  // resolves against the payload cwd, so `.npmrc` is judged without it (fail closed).
  const moved = segments.some(({ words }) => {
    const c = commandOf(words);
    return c !== null && (CHDIR.has(c.name) || c.chdir);
  });
  /** @type {PathCtx} */
  const ctx = { ...fsCtx, bash: true, cwdUnknown: moved || Boolean(fsCtx.cwdUnknown) };
  /** @param {{word: Word, glob?: boolean}[]} ops @param {ArgSpec} [spec] */
  const anySecret = (ops, spec) =>
    ops.some((o) => isSecretWord(o.word, spec?.dirs ? { ...ctx, dir: true } : ctx, o.glob));
  for (const { words, redirs } of segments) {
    for (const { op, target } of redirs) {
      const fd = op.endsWith("&") && /^(\d+-?|-)$/.test(target.text); // `2>&1`: no file
      if (op === "<<<" || fd || !isSecretWord(target, ctx)) continue;
      return op.startsWith(">") ? WRITE_REASON : REDIRECT_REASON;
    }
    const c = commandOf(words);
    if (!c) continue;
    const { name, args } = c;
    const nested =
      name === "eval"
        ? args.map((a) => a.text).join(" ")
        : SHELLS.has(name)
          ? shellCommandString(args)
          : null;
    if (nested) {
      const inner = secretShellAccess(nested, { ...fsCtx, cwdUnknown: ctx.cwdUnknown }, depth + 1);
      if (inner) return inner;
    }
    if (WRITERS.has(name) && anySecret(operands(args, PLAIN))) return WRITE_REASON;
    const inPlace = args.some((a) => /^-[A-Za-z]*i|^--in-place/.test(a.text));
    if (name === "sed" && inPlace && anySecret(operands(args, SED))) return WRITE_REASON;
    const target = args.find((a) => a.text.startsWith("of="));
    if (name === "dd" && target && isSecretWord({ ...target, text: target.text.slice(3) }, ctx))
      return WRITE_REASON;
    const spec = READERS[name];
    if (spec && anySecret(operands(args, spec), spec)) return READ_REASON;
    if (name === "git") {
      let i = 0;
      while (i < args.length && args[i].text.startsWith("-"))
        i += GIT_GLOBAL_VALUES.has(args[i].text) ? 2 : 1;
      const sub = args[i]?.text ?? "";
      const gitSpec = sub === "grep" ? GIT_GREP : GIT_LOG;
      if (GIT_READERS.has(sub) && anySecret(operands(args.slice(i + 1), gitSpec), gitSpec))
        return READ_REASON;
    }
  }
  return null;
}

// ── Normalization: what the shell will actually run.
// The secret check above reads words; the destructive rules below are patterns over a command
// line. Both see more once the line is NORMALIZED the way the shell would see it: quotes and
// escapes removed (`"rm"`, `r\m`, `$'\x72m'` are all `rm`), a variable assigned earlier in the
// same command replaced by its value (`R=rm; $R -rf /`), a `$(echo …)`/`$(pwd)` replaced by
// its output, and the arguments that are only data — what echo/printf print, a commit message,
// a grep pattern, a heredoc fed to cat — left out, so `git commit -m "block rm -rf /"` is not
// a delete. What cannot be known statically (a variable set outside the command, the output
// of most substitutions) is marked dynamic, and a few places where that matters fail closed:
// a computed command name that would be destructive under some name, a recursive delete of a
// computed path, eval or `sh -c` of text fetched from the network or decoded at run time.
// Still not a sandbox: this narrows what a creative spelling can hide; it cannot evaluate
// arbitrary programs.

/** Assignment prefixes and declaration builtins whose operands are `NAME=value`. */
const DECLARE = new Set(["export", "declare", "typeset", "local", "readonly"]);
/** Commands that download or decode: text they print is not reviewable before it runs. */
const OPAQUE_SOURCES = new Set([
  ...["curl", "wget", "fetch", "nc", "ncat", "socat", "http", "https", "aria2c"],
  ...["base64", "base32", "basenc", "xxd", "openssl", "gpg", "uudecode", "gunzip", "zcat"],
]);
/** Interpreters → the flags whose next word is an inline program. */
const INLINE_CODE = {
  python: ["-c"],
  python2: ["-c"],
  python3: ["-c"],
  pypy3: ["-c"],
  node: ["-e", "--eval", "-p", "--print"],
  nodejs: ["-e", "--eval", "-p", "--print"],
  bun: ["-e", "--eval", "-p", "--print"],
  perl: ["-e", "-E"],
  ruby: ["-e"],
  php: ["-r"],
};
/** Commands whose arguments are text they print, not something they run. */
const PRINTERS = new Set(["echo", "printf", "true", ":"]);
/** Disk and partition tools: one wrong device and the data is gone. */
const DISK_TOOLS = /^(?:mkfs(?:\.\w+)?|mke2fs|wipefs|mkswap|fdisk|sfdisk|gdisk|sgdisk|parted)$/;

/** The text a word will hold, given the variables known so far.
 *  @param {Word} w @param {Map<string, string | null>} vars */
function wordValue(w, vars) {
  let text = w.text;
  let dyn = Boolean(w.dyn);
  if (w.subst?.length && /^\$\(\)$/.test(text)) text = w.subst.join(" ");
  else if (w.subst?.length) text = text.replace("$()", w.subst.join(" "));
  if (w.param) {
    text = text.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*)|([0-9@*#?$!]))/g, (m, a, b) => {
      const name = a ?? b;
      if (name === "PWD") return ".";
      if (name === "HOME") return "$HOME"; // kept: the rules know `$HOME`
      const v = name ? vars.get(name) : undefined;
      if (typeof v === "string") return v;
      dyn = true; // set outside this command, a positional parameter, or computed
      return m;
    });
  }
  return { text, dyn, temp: Boolean(w.temp) };
}

/** Quote a word for the normalized line so a later split reads it back as one word.
 *  @param {string} text @param {Word} w */
function render(text, w) {
  if (text === "") return "''";
  if ((w.glob || w.brace) && !w.quoted) return text;
  if (/^[\w./:@%+=,~^-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** Plain-text literals of an inline program: '…', "…" and `…`, escapes undone.
 *  @param {string} code */
function codeStrings(code) {
  /** @type {string[]} */
  const out = [];
  for (const m of code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g))
    out.push(m[2].replace(/\\(.)/g, "$1"));
  return out;
}
/** An inline program that hands a string to the system shell or a process spawner. */
const RUNS_COMMAND =
  /\b(?:system|popen|check_output|check_call|Popen|spawn|spawnSync|execSync|execFileSync|exec|execFile|execvp?e?|shell_exec|passthru|proc_open|qx)\s*\(|\bsubprocess\.\w+\s*\(|`[^`]*`|%x\{/;
/** A recursive delete API aimed at the root, the home directory or the working tree. */
const API_DELETE = new RegExp(
  String.raw`\b(?:rmtree|rmSync|rm|rmdir|removedirs|remove_tree|rimraf|rm_rf|rm_r|deleteSync|emptyDirSync|removeSync)\s*\(\s*` +
    String.raw`(?:(["'\x60])(?:/|~|~/|\.|\./|\$HOME|[A-Za-z]:[\\/]{0,2})\1|os\.path\.expanduser\(\s*["']~["']\s*\)|Path\.home\(\)|(?:os|require\(\s*["']os["']\s*\))\.homedir\(\)|process\.env\.HOME|os\.environ\[\s*["']HOME["']\s*\]|ENV\[\s*["']HOME["']\s*\]|Dir\.home)`,
);

/**
 * The reason an inline interpreter program (`python -c`, `node -e`, `perl -e`, …) is blocked,
 * or null: it names a protected secret path, deletes the root, home or working tree, or runs a
 * command string that would itself be blocked.
 * @param {string} code
 * @param {PathCtx} fsCtx
 * @param {number} depth
 */
function inlineProgramReason(code, fsCtx, depth) {
  const strings = codeStrings(code);
  for (const lit of strings)
    if (secretKind(lit, { ...fsCtx, bash: false }) || globMatchesSecret(lit, fsCtx))
      return "an inline program reading or writing a protected secret path is blocked. Read it yourself if intended.";
  if (API_DELETE.test(code))
    return "an inline program deleting the root, home directory or working tree is blocked. Ask the user first.";
  if (RUNS_COMMAND.test(code)) {
    // Each string, and the strings of each list literal joined (`['rm', '-rf', '/']`).
    const lists = [...code.matchAll(/\[([^\]]*)\]/g)].map((m) => codeStrings(m[1]).join(" "));
    for (const candidate of [...strings, ...lists]) {
      if (!candidate.trim()) continue;
      const inner = protectPathsDecision(
        { toolName: "Bash", command: candidate, ...fsCtx },
        depth + 1,
      );
      if (inner.block) return `an inline program runs a blocked command: ${inner.reason}`;
    }
  }
  return null;
}

/**
 * The command line as the shell will run it, and the findings that only show after
 * normalization.
 * @param {string} cmd
 * @param {PathCtx} [fsCtx]
 * @param {number} [depth]
 * @returns {{code: string, full: string, lossy: boolean, reason: string | null}}
 *   `code`: data-only arguments left out (the destructive rules read this); `full`: every word
 *   (the secret check reads this); `lossy`: the split may have lost structure.
 */
export function normalizeCommand(cmd, fsCtx = {}, depth = 0) {
  const split = shellSegments(String(cmd));
  // `f() { rm -rf "$1"; }`: the body after `{` is a command of its own, not arguments of `f`.
  /** @type {Segment[] & {lossy?: boolean}} */
  const segments = Object.assign(
    split.flatMap((seg) => {
      const j = seg.words.findIndex((w, n) => n > 0 && w.text === "{" && !w.quoted);
      if (j < 0) return [seg];
      return [
        { words: seg.words.slice(0, j), redirs: [], piped: seg.piped },
        { words: seg.words.slice(j), redirs: seg.redirs, piped: false },
      ];
    }),
    { lossy: split.lossy },
  );
  /** @type {Map<string, string | null>} */
  const vars = new Map();
  /** @type {Map<string, string>} */
  const aliases = new Map();
  const code = [];
  const full = [];
  let reason = null;
  let lossy = Boolean(segments.lossy);
  /** @param {string} t */
  const assignment = (t) => /^([A-Za-z_]\w*)\+?=([\s\S]*)$/.exec(t);
  for (const seg of segments) {
    if (reason) break;
    const join = seg.piped ? " | " : " ; ";
    /** @type {{text: string, dyn: boolean, temp: boolean, w: Word}[]} */
    let words = seg.words.map((w) => ({ ...wordValue(w, vars), w }));
    // Leading `NAME=value` words, and declarations, update the variables for what follows.
    let k = 0;
    while (k < words.length && assignment(words[k].w.text)) k++;
    const declares = k < words.length && DECLARE.has(cmdName(words[k].text));
    const bare = k === words.length || declares;
    for (const x of declares ? words.slice(k + 1) : words.slice(0, k)) {
      const a = assignment(x.w.text);
      if (!a || !bare) continue;
      const v = wordValue({ ...x.w, text: a[2] }, vars);
      vars.set(a[1], v.dyn || x.w.glob ? null : v.text);
    }
    // `alias x='rm -rf /'; x`: the alias body stands in for its name.
    if (k < words.length && cmdName(words[k].text) === "alias") {
      for (const x of words.slice(k + 1)) {
        const a = /^([^=\s]+)=([\s\S]*)$/.exec(x.text);
        if (a) aliases.set(a[1], a[2]);
      }
    }
    if (k < words.length && aliases.has(words[k].text)) {
      const body = shellSegments(/** @type {string} */ (aliases.get(words[k].text)));
      const expanded = (body[0]?.words ?? []).map((w) => ({ ...wordValue(w, vars), w }));
      words = [...words.slice(0, k), ...expanded, ...words.slice(k + 1)];
    }
    // `echo / | xargs rm -rf`: xargs appends what it reads to the command, so literal text
    // piped from echo/printf is the command's operands.
    const prev = segments[segments.indexOf(seg) - 1];
    const xargsAt = words.findIndex((x) => cmdName(x.text) === "xargs");
    if (seg.piped && xargsAt >= 0 && prev) {
      const p = commandOf(prev.words);
      if (p && PRINTERS.has(p.name))
        for (const a of p.args)
          if (!/^-[neE]+$/.test(a.text)) words.push({ ...wordValue(a, vars), w: a });
    }
    const rendered = words.map((x) => render(x.text, x.w));
    const redirs = seg.redirs.map(
      ({ op, target }) => `${op}${render(wordValue(target, vars).text, target)}`,
    );
    full.push(join, [...rendered, ...redirs].join(" "));
    const c = commandOf(words.map((x) => ({ ...x.w, text: x.text })));
    const idx = c ? words.length - c.args.length - 1 : -1;
    const name = c?.name ?? "";
    const args = idx >= 0 ? words.slice(idx + 1) : [];
    const nameWord = idx >= 0 ? words[idx] : null;
    // The arguments that are code, for the destructive rules.
    let codeWords = rendered;
    if (PRINTERS.has(name) && !segments[segments.indexOf(seg) + 1]?.piped)
      codeWords = rendered.slice(0, idx + 1);
    else if (READERS[name]?.patternFirst && name !== "awk" && !name.endsWith("awk")) {
      const ops = new Set(
        operands(
          args.map((x) => ({ ...x.w, text: x.text })),
          READERS[name],
        ).map((o) => o.word.text),
      );
      codeWords = rendered.filter(
        (_, j) => j <= idx || ops.has(words[j].text) || words[j].text.startsWith("-"),
      );
    } else if (name === "git") {
      codeWords = rendered.filter((_, j) => {
        const prev = words[j - 1]?.text ?? "";
        return (
          !/^(?:-m|--message|-F|--file|--grep|--author|--format|--pretty)$/.test(prev) &&
          !/^(?:--message|--grep|--format|--pretty)=/.test(words[j].text)
        );
      });
    } else if (name === "gh") {
      codeWords = rendered.filter(
        (_, j) =>
          !/^(?:-b|--body|-t|--title|-m|--message|-f|-F|--field|--raw-field)$/.test(
            words[j - 1]?.text ?? "",
          ),
      );
    }
    // A nested `sh -c STRING` / `eval …` is judged as its own normalized line.
    // `docker exec app sh -c "…"`, `kubectl exec pod -- bash -c "…"`: a shell started further
    // along the words runs its string just the same.
    const innerShell = args.findIndex((x, j) => j > 0 && SHELLS.has(cmdName(x.text)));
    const nested =
      name === "eval"
        ? args.map((x) => x.text).join(" ")
        : SHELLS.has(name)
          ? shellCommandString(args.map((x) => ({ ...x.w, text: x.text })))
          : innerShell > 0
            ? shellCommandString(args.slice(innerShell + 1).map((x) => ({ ...x.w, text: x.text })))
            : null;
    if (nested && depth < MAX_NEST) {
      const inner = normalizeCommand(nested, fsCtx, depth + 1);
      reason ??= inner.reason;
      lossy ||= inner.lossy;
      code.push(
        join,
        codeWords
          .filter((t) => t !== render(nested, { text: nested, glob: false, quoted: true }))
          .join(" "),
        " ; ",
        inner.code,
      );
      full.push(" ; ", inner.full);
    } else code.push(join, codeWords.join(" "));

    // ── Findings that need the normalized words.
    const opaque = (/** @type {{w: Word}} */ x) =>
      (x.w.inner ?? []).some((n) => OPAQUE_SOURCES.has(n));
    if (name === "eval" || (SHELLS.has(name) && nested !== null)) {
      if (args.some(opaque))
        reason ??= `\`${name}\` of text that is downloaded or decoded at run time cannot be reviewed before it runs — blocked.`;
      else if (args.some((x) => x.dyn && /^\$\{?[A-Za-z_]\w*\}?$/.test(x.w.text)))
        reason ??= `\`${name}\` of a variable set outside this command cannot be checked — blocking to fail closed.`;
    }
    if (
      (SHELLS.has(name) || name === "source" || name === ".") &&
      nested === null &&
      args.some(opaque)
    )
      reason ??= `\`${name}\` of a script that is downloaded or decoded at run time cannot be reviewed before it runs — blocked.`;
    if (nameWord && (nameWord.dyn || opaque(nameWord))) {
      // A computed command name: destructive under any name it could take?
      const tail = args.map((x) => render(x.text, x.w)).join(" ");
      for (const guess of ["rm", "git", "chmod", "find", "dd", "mkfs", "shred"]) {
        const hit = COMMAND_RULES.find((r) => r.all.every((re) => re.test(`${guess} ${tail}`)));
        if (hit) {
          reason ??= `a command whose name is computed at run time would be destructive as \`${guess}\`: ${hit.reason}`;
          break;
        }
      }
    }
    if (name === "rm" && args.some((x) => /^-[A-Za-z]*[rR]|^--recursive$/.test(x.text))) {
      const targets = args.filter((x) => !x.text.startsWith("-"));
      if (
        targets.some(
          (x) =>
            x.dyn &&
            !x.temp &&
            /^["']?\$/.test(x.w.text.replace(/^\$\(\)$/, "$")) &&
            !/[A-Za-z0-9_.-]\//.test(x.text),
        )
      )
        reason ??=
          "a recursive delete of a path computed at run time cannot be checked — blocking to fail closed. Ask the user first.";
    }
    if (DISK_TOOLS.test(name) || (name === "shred" && args.some((x) => x.text.startsWith("/dev/"))))
      reason ??= `\`${name}\` formats or wipes a disk or partition. Ask the user first.`;
    const flags = INLINE_CODE[name] ?? INLINE_CODE[name.replace(/[\d.]+$/, "")];
    if (flags && depth < MAX_NEST) {
      for (let j = 0; j < args.length - 1; j++) {
        if (!flags.includes(args[j].text)) continue;
        reason ??= inlineProgramReason(args[j + 1].text, fsCtx, depth);
      }
      // `python3 - <<'PY' … PY`: with no script file, the heredoc IS the program.
      const script = args.find((x) => !x.text.startsWith("-"));
      if (!script)
        for (const body of seg.heredoc ?? []) reason ??= inlineProgramReason(body, fsCtx, depth);
    }
    if (name === "find")
      reason ??= findExecReason(
        args.map((x) => ({ ...x.w, text: x.text })),
        fsCtx,
      );
  }
  return { code: code.slice(1).join(""), full: full.slice(1).join(""), lossy, reason };
}

/** Programs that read, edit, archive or send the files `find -exec` hands them. */
const FILE_TOUCHERS = new Set([
  ...Object.keys({
    cat: 1,
    head: 1,
    tail: 1,
    less: 1,
    more: 1,
    bat: 1,
    strings: 1,
    base64: 1,
    xxd: 1,
    od: 1,
  }),
  ...[
    "cp",
    "mv",
    "tar",
    "zip",
    "scp",
    "rsync",
    "curl",
    "grep",
    "awk",
    "sed",
    "vim",
    "vi",
    "nano",
    "tee",
  ],
]);

/**
 * `find . -name .env -exec cat {} \;` reads `.env` without naming it to cat: the files find
 * selects are the operands of what it runs.
 * @param {Word[]} args @param {PathCtx} fsCtx
 */
function findExecReason(args, fsCtx) {
  const execAt = args.findIndex((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a.text));
  if (execAt < 0) return null;
  const runs = cmdName(args[execAt + 1]?.text ?? "");
  if (!FILE_TOUCHERS.has(runs) && !READERS[runs]) return null;
  for (let i = 0; i < execAt; i++) {
    if (!/^-(?:i?name|i?path|i?wholename)$/.test(args[i].text) || !args[i + 1]) continue;
    const pattern = args[i + 1].text;
    if (secretKind(pattern, { ...fsCtx, bash: true }) || globMatchesSecret(pattern, fsCtx))
      return READ_REASON;
  }
  return null;
}

// ── Destructive-command rules. A command word starts at the line start, after a separator, or
// after whitespace (so `sudo rm`, `env rm` and `/bin/rm` are all caught).
const B = "(^|[^A-Za-z0-9_.-])([^\\s;&|]*/)?";
const SEG = "([^;&|]*\\s)?"; // further args inside the SAME command segment
const END = "(?=\\s|$|[;&|)])";
// An absolute/home path operand, or the working tree itself: `.`, `..`, `./`, `./*`, `*`.
const TARGET = `["']?(/|~|\\$HOME|\\$\\{HOME\\}|(\\.\\.?/?\\*?|\\*)["']?${END})`;
const RECUR = "(-[A-Za-z]*[rR][A-Za-z]*|--recursive)";
// git behind an optional `env `/`command `/`VAR=val ` prefix, an absolute path, and git's own
// global options (HI-07).
const gitpfx = "([A-Za-z0-9_]+=\\S+\\s+|(env|command|sudo)\\s+)*(\\S*/)?git\\s+";
const gitopt =
  "(-C\\s+\\S+\\s+|--no-pager\\s+|-c\\s+\\S+\\s+|--git-dir=\\S+\\s+|--work-tree=\\S+\\s+)*";
// A pathspec naming the whole tree.
const ALL_PATHS = `["']?(\\.|\\./|:/|\\*)["']?${END}`;
/** A flag (`--long` or a short letter, possibly grouped) somewhere in the same segment.
 *  @param {string} long @param {string} short */
const flagIn = (long, short) =>
  `(?:[^;&|]*\\s)?(?:--${long}|-[A-Za-z]*${short}[A-Za-z]*)(?:\\s|$|[;&|])`;
// `git restore --staged .` only unstages; the working tree is untouched, so it stays allowed.
const STAGED_ONLY = `(?=${flagIn("staged", "S")})(?!${flagIn("worktree", "W")})`;
// The far end of a pipe, behind `sudo`/`doas`/`env`/`command` wrappers.
const PIPED =
  "\\|&?\\s*((sudo|doas)(\\s+(-[ugCDhprtUT]\\s+\\S+|-\\S+))*\\s+|env(\\s+-\\S+)*(\\s+[A-Za-z_]\\w*=\\S*)*\\s+|(command|exec|nohup)\\s+)*(\\S*/)?";

/** @type {{all: RegExp[], reason: string}[]} — first match wins. */
const COMMAND_RULES = [
  {
    // Recursive delete of an absolute/home path or the whole working tree, flags in any order.
    all: [
      new RegExp(
        `${B}rm\\s+${SEG}${RECUR}(\\s[^;&|]*)?\\s${TARGET}|${B}rm\\s+${SEG}${TARGET}[^;&|]*\\s${RECUR}(\\s|$)|${B}rm\\s+${SEG}--no-preserve-root`,
      ),
    ],
    reason:
      "destructive rm (recursive delete of an absolute/home path or the working tree) detected.",
  },
  {
    // `--force-with-lease` / `--force-if-includes` are the SAFE variants and stay allowed.
    all: [
      new RegExp(
        `${gitpfx}${gitopt}push\\s${SEG}(--force([\\s=]|$)|-[A-Za-z0-9]*f[A-Za-z0-9]*(\\s|$)|\\+\\S+(\\s|$))`,
      ),
    ],
    reason: "force-push blocked (--force-with-lease is allowed). Ask the user first.",
  },
  {
    all: [new RegExp(`${gitpfx}${gitopt}reset\\s${SEG}--hard(\\s|$)`)],
    reason: "`git reset --hard` discards uncommitted work. Ask the user first.",
  },
  {
    // The same data loss as `reset --hard`, spelled as a whole-tree checkout or restore.
    all: [
      new RegExp(
        `${gitpfx}${gitopt}(checkout\\s${SEG}${ALL_PATHS}|restore\\s(?!${STAGED_ONLY})${SEG}${ALL_PATHS})`,
      ),
    ],
    reason:
      "`git checkout .` / `git restore .` discard every uncommitted change. Ask the user first.",
  },
  {
    all: [
      new RegExp(`${gitpfx}${gitopt}clean\\s${SEG}(-[A-Za-z0-9]*f[A-Za-z0-9]*|--force)(\\s|$)`),
    ],
    reason: "`git clean -f` deletes untracked files for good. Ask the user first.",
  },
  {
    all: [new RegExp(`${B}find\\s[^;&|]*\\s(-delete|-exec\\s+(\\S*/)?rm)(\\s|$)`)],
    reason: "`find … -delete` / `-exec rm` detected. Ask the user first.",
  },
  {
    all: [new RegExp(`${B}chmod\\s+${SEG}(-[A-Za-z]*R[A-Za-z]*|--recursive)(\\s|$)`)],
    reason: "recursive chmod detected. Ask the user first.",
  },
  {
    all: [new RegExp(`${B}dd\\s+${SEG}of=`)],
    reason: "`dd … of=` overwrites its target. Ask the user first.",
  },
  {
    // Case-insensitive for the SQL keywords; the bare `TRUNCATE <table>` form stays
    // uppercase-only so the coreutils `truncate` command is not a false positive.
    all: [/\bdrop\s+(table|database|schema)\b|\btruncate\s+table\b|TRUNCATE\s+[A-Za-z0-9_"]/i],
    reason: "destructive SQL detected. Confirm with the user.",
  },
  {
    // Pipe-to-shell (`curl … | sh`, `| sudo bash`), or to an interpreter that runs its stdin as
    // the program (`| python3`, `| node -`). Boundary-aware, so `… | shellcheck` and
    // `… | python3 -m json.tool` are not caught.
    all: [
      new RegExp(
        `${PIPED}((sh|bash|zsh|dash|ksh|mksh|fish)(\\s|$|[;&|)])|(python[0-9.]*|node|nodejs|perl|ruby|php|deno|bun)(\\s+-)?\\s*($|[;&|)]))`,
      ),
    ],
    reason: "piping content to a shell is blocked.",
  },
];

/**
 * True iff a Grep tool filter keeps the search to source files: every alternative of its glob
 * ends in a code extension (`*.tsx`, `*.{ts,tsx}`), or, with no glob, its type names one (`ts`).
 * @param {string} glob
 * @param {string} type
 */
function codeOnlyFilter(glob, type) {
  if (glob) {
    const alts = expandBraces(glob);
    return alts.length < BRACE_LIMIT && alts.every((a) => !a.startsWith("!") && CODE_FILE.test(a));
  }
  return Boolean(type) && CODE_FILE.test(`x.${type}`);
}

/**
 * PURE decision over one tool call — the testable core. Its one filesystem touch is reading a
 * project `.npmrc` to see whether it holds a token (`readText`, injectable).
 * @param {{toolName?: string, filePath?: string, command?: string, glob?: string, type?: string} & FsCtx} [call]
 * @param {number} [depth] nesting of inline programs that run commands, for the fail-closed bound
 * @returns {{block: boolean, reason?: string}}
 */
export function protectPathsDecision(
  { toolName = "", filePath = "", command = "", glob = "", type = "", ...fsCtx } = {},
  depth = 0,
) {
  if (depth > MAX_NEST) return { block: true, reason: NEST_REASON };
  // A plugin install carries no `permissions.deny` block, so for Read/Grep this guard is the
  // only thing between the agent and `.env`.
  const verb = /^(Read|Grep|Glob|NotebookRead)$/.test(String(toolName)) ? "read" : "modify";
  if (filePath) {
    // The Grep tool searches a directory recursively, so a `secrets` store itself is protected —
    // unless its glob/type keeps the search to source files (a Next.js `app/…/secrets/` route).
    const dir = toolName === "Grep" && !codeOnlyFilter(String(glob), String(type));
    const what = secretKind(String(filePath), { ...fsCtx, dir });
    if (what)
      return {
        block: true,
        reason: `refusing to ${verb} ${what} (${filePath}). Handle it yourself if intended.`,
      };
  }
  // A literal name (`.env`) or a wildcard that can select one; an exclusion (`!.env`) never does.
  const g = String(glob);
  if (g && !g.startsWith("!") && (secretKind(g, fsCtx) || globMatchesSecret(g, fsCtx)))
    return {
      block: true,
      reason: `refusing to ${verb} files matching ${glob}: it selects a protected secret path. Handle it yourself if intended.`,
    };
  const cmd = String(command);
  if (cmd) {
    const io = secretShellAccess(cmd, fsCtx);
    if (io) return { block: true, reason: io };
    // The same checks on the line as the shell will run it (quotes, variables and echo
    // substitutions resolved), plus the findings only that view shows.
    const norm = normalizeCommand(cmd, fsCtx, depth);
    if (norm.reason) return { block: true, reason: norm.reason };
    const resolved = secretShellAccess(norm.full, fsCtx);
    if (resolved) return { block: true, reason: resolved };
    // Destructive patterns read the CODE view, so a commit message or an echoed warning that
    // mentions `rm -rf /` is not a delete. When the split may have lost structure, the raw
    // text is judged too.
    const texts = norm.lossy ? [norm.code, cmd] : [norm.code];
    for (const rule of COMMAND_RULES) {
      if (texts.some((t) => rule.all.every((re) => re.test(t))))
        return { block: true, reason: rule.reason };
    }
  }
  return { block: false };
}

/**
 * The shell commands a Claude Code Code Mode script spells out as `` $`…` `` templates, with
 * each `${…}` interpolation replaced by a placeholder word (its value only exists at run
 * time). Defense in depth: Claude Code also sends every nested Bash call through this hook
 * under its own name, but a script that never reaches its Bash call is refused up front.
 * @param {string} code
 * @returns {string[]}
 */
export function replShellCommands(code) {
  const src = String(code ?? "");
  const out = [];
  for (let i = src.indexOf("$`"); i !== -1; i = src.indexOf("$`", i + 1)) {
    let j = i + 2;
    let cmd = "";
    while (j < src.length && src[j] !== "`") {
      if (src[j] === "\\" && j + 1 < src.length) {
        cmd += src[j + 1];
        j += 2;
      } else if (src[j] === "$" && src[j + 1] === "{") {
        let depth = 1;
        j += 2;
        while (j < src.length && depth > 0) {
          if (src[j] === "{") depth++;
          else if (src[j] === "}") depth--;
          j++;
        }
        cmd += "__expr__";
      } else {
        cmd += src[j];
        j++;
      }
    }
    if (cmd.trim()) out.push(cmd);
    i = j;
  }
  return out;
}

/** @param {string} reason */
function deny(reason) {
  // Structured decision for current Claude Code; exit-2 + stderr is the version-agnostic
  // fallback that older versions (and `forge doctor`) rely on.
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }),
  );
  process.stderr.write(`BLOCKED by protect-paths guard: ${reason}\n`);
  process.exit(2);
}

async function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) raw += chunk;
  let data;
  try {
    data = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    deny("cannot parse the hook payload — blocking to fail closed");
    return;
  }
  // install.sh symlinks these guards into the installed package. A historic loose
  // standalone copy has no package modules and retains its own path checks. Resolve
  // only relative to this module, never from PATH, the workspace or the payload. The bridge
  // is optional (a package that ships this guard for its path rules has none), so it is
  // resolved as a module specifier and imported only when the file is there.
  const nativeBridge = new URL(import.meta.resolve("../../src/harness_native.js"));
  if (existsSync(nativeBridge)) {
    const { nativeHarnessDenial } = await import(nativeBridge.href);
    const reason = nativeHarnessDenial({ host: "claude", event: "PreToolUse", payload: data });
    if (reason) deny(reason);
  }
  const d = toolCallDecision(data);
  if (d.block) deny(String(d.reason));
}

/** The tools the path grammar applies to. The wildcard subscribes the supervisory gate to every
 *  native tool; arbitrary third-party tool arguments named "path" or "command" have no local
 *  filesystem semantics. */
const LEGACY_TOOLS = [
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "Bash",
  "Read",
  "Grep",
  "Glob",
  "NotebookRead",
];

/**
 * The guard's verdict on one hook payload: what main() decides after the native-harness check.
 * A Code Mode (REPL) script is judged by the shell commands it spells out; a tool outside
 * LEGACY_TOOLS is `{block: false}`. Exported for src/guard_api.js (the one src→global facade).
 * @param {{tool_name?: unknown, tool_input?: any, cwd?: unknown}} data
 * @returns {{block: boolean, reason?: string}}
 */
export function toolCallDecision(data) {
  const cwd = typeof data.cwd === "string" && data.cwd ? data.cwd : process.cwd();
  if (data.tool_name === "REPL") {
    for (const command of replShellCommands(data.tool_input?.code ?? "")) {
      const d = protectPathsDecision({ toolName: "Bash", command, cwd });
      if (d.block) return { block: true, reason: `in a Code Mode script: ${d.reason}` };
    }
    return { block: false };
  }
  if (typeof data.tool_name === "string" && !LEGACY_TOOLS.includes(data.tool_name))
    return { block: false };
  const inp = data.tool_input ?? {};
  return protectPathsDecision({
    toolName: /** @type {string} */ (data.tool_name),
    filePath: inp.file_path ?? inp.notebook_path ?? inp.path ?? "",
    command: inp.command ?? "",
    // The Grep tool's `glob`/`type` filters select the files it reads; Glob only lists names.
    glob: data.tool_name === "Grep" ? (inp.glob ?? "") : "",
    type: data.tool_name === "Grep" ? (inp.type ?? "") : "",
    cwd,
  });
}

// Run only as the hook entrypoint; importing it (tests) must evaluate no payload.
if (process.argv[1] && /protect-paths\.mjs$/i.test(process.argv[1])) {
  main().catch((err) => deny(`internal error (${err?.message ?? err}) — blocking to fail closed`));
}

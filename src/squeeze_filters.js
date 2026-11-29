// forge squeeze — per-command filters. The generic pipeline (src/squeeze.js) knows evidence,
// test runners and noise, but not what a command's output MEANS: that `git status` is a set of
// files by state, that a `git diff` hunk needs one line of context and not three, that eslint's
// findings read best by rule. This module detects the command from its argv (or from a shell
// command line, for the agent hook) and runs a filter written for that command first.
//
// The guarantees, in the order squeezeCommand applies them:
//   - Never blocks: a filter that throws falls back to the generic pipeline; a generic
//     pipeline that throws falls back to the raw output.
//   - Earns its keep: a result is kept only if it cuts at least 20% of the raw bytes; otherwise
//     the raw output is returned unchanged, byte for byte.
//   - Never worse: a result plus the bytes the caller reserves for its own lines (the recall
//     pointer, the stats footer) is never longer than the raw output.
// A filter that does not recognise the output (returns null) hands it to the generic pipeline.
import { cleanLines, estimateTokens, squeeze } from "./squeeze.js";
import {
  awsFilter,
  catFilter,
  clipLine,
  columns,
  curlFilter,
  dockerFilter,
  findFilter,
  grepFilter,
  groupPaths,
  headTail,
  helmListFilter,
  installFilter,
  kubectlGetFilter,
  listLine,
  logsFilter,
  lsFilter,
  plural,
  pnpmListFilter,
  psqlFilter,
  terraformFilter,
  treeFilter,
  wcFilter,
} from "./squeeze_filters_ops.js";

export const FILTER_RULES = Object.freeze({
  minCut: 0.2, // a result must be at least this much smaller than the raw output
  diffContext: 1, // context lines kept either side of a change in a diff
  diffMaxChanged: 200, // changed lines a diff keeps per file
  groupMax: 50, // entries a git status group lists before counting the rest
  printReserve: 200, // bytes the CLI may add to a squeezed result (recall pointer, footer)
});

/** @param {string} s */
const bytes = (s) => Buffer.byteLength(s, "utf8");

/**
 * @typedef {{argv: string[], sub: string, raw: string, exit: number|null, cwd: string}} FilterCtx
 * @typedef {(lines: string[], ctx: FilterCtx) => string|null} Filter
 * @typedef {{tool: string, sub: string, key: string, argv: string[], filter: Filter|null}} Detected
 */

// ── detection ───────────────────────────────────────────────────────────────────────────

/** A program name without its directory and Windows extension, lower-cased. */
export const programName = (s) =>
  String(s ?? "")
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.(?:exe|cmd|bat|ps1)$/i, "")
    .toLowerCase() ?? "";

/** The non-option words of `args`, skipping the values of `valueFlags`. */
function words(args, valueFlags = []) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("-")) {
      if (valueFlags.includes(a)) i++;
      continue;
    }
    if (/^\+/.test(a)) continue; // cargo +nightly
    out.push(a);
  }
  return out;
}

const GIT_VALUE_FLAGS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix"];
const KUBE_VALUE_FLAGS = [
  "-n",
  "--namespace",
  "--context",
  "--cluster",
  "--kubeconfig",
  "-s",
  "--server",
  "--user",
  "--token",
  "-l",
  "--selector",
  "-o",
  "--output",
  "-c",
  "--container",
  "--since",
  "--tail",
  "--field-selector",
  "--sort-by",
];
const DOCKER_VALUE_FLAGS = ["--context", "-c", "-H", "--host", "--config", "--log-level", "-l"];
const NPM_INSTALL = /^(?:install|i|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall|add|ci)$/;

/**
 * The tool, subcommand and filter for a command, by its argv. Wrappers (npx, pnpm exec,
 * python -m, uv run, poetry run, bundle exec) are looked through. `key` is what the savings
 * ledger records: the program and a known subcommand, never an argument.
 * @param {string[]} argv
 * @returns {Detected|null}
 */
export function detectCommand(argv) {
  let a = (argv ?? []).map(String);
  for (let n = 0; n < 4 && a.length; n++) {
    const h = programName(a[0]);
    if (["npx", "bunx", "pnpx"].includes(h)) {
      a = a.slice(1);
      while (a[0]?.startsWith("-")) a = a.slice(1);
    } else if (
      ["pnpm", "yarn", "npm", "bun"].includes(h) &&
      ["exec", "dlx", "x"].includes(a[1] ?? "")
    )
      a = a.slice(2);
    else if (/^(?:python[\d.]*|py)$/.test(h) && a[1] === "-m") a = a.slice(2);
    else if (["uv", "poetry", "pipenv", "pdm", "hatch", "rye"].includes(h) && a[1] === "run")
      a = a.slice(2);
    else if (h === "bundle" && a[1] === "exec") a = a.slice(2);
    else break;
  }
  if (!a.length) return null;
  const tool = programName(a[0]);
  const rest = a.slice(1);
  /** @param {string} sub @param {Filter|null} filter */
  const hit = (sub, filter) => ({
    tool,
    sub,
    key: sub ? `${tool} ${sub}` : tool,
    argv: a,
    filter,
  });
  const w = words(rest);
  switch (tool) {
    case "git": {
      const [sub, sub2] = words(rest, GIT_VALUE_FLAGS);
      if (sub === "stash")
        return sub2 === "list" ? hit("stash list", gitStashList) : hit("stash", null);
      const git = {
        status: gitStatus,
        log: gitLog,
        diff: gitDiff,
        show: gitShow,
        add: gitConfirm,
        commit: gitConfirm,
        push: gitConfirm,
        pull: gitConfirm,
        fetch: gitConfirm,
        "ls-tree": gitLsTree,
      }[sub];
      return git ? hit(sub, git) : hit("", null);
    }
    case "gh": {
      const [noun, verb] = words(rest, ["-R", "--repo"]);
      const sub = `${noun ?? ""} ${verb ?? ""}`.trim();
      const gh = {
        "pr view": ghView,
        "issue view": ghView,
        "pr checks": ghChecks,
        "run list": ghRunList,
      }[sub];
      return gh ? hit(sub, gh) : hit("", null);
    }
    case "cargo": {
      const sub = { t: "test", b: "build", c: "check" }[w[0]] ?? w[0];
      if (["test", "build", "check", "clippy"].includes(sub)) return hit(sub, cargoFilter);
      return sub === "add" ? hit("add", installFilter) : hit("", null);
    }
    case "go":
      return ["test", "build"].includes(w[0]) ? hit(w[0], goFilter) : hit("", null);
    case "dotnet":
      return w[0] === "build" ? hit("build", dotnetFilter) : hit("", null);
    case "make":
    case "gmake":
      return hit("", makeFilter);
    case "npm":
      return NPM_INSTALL.test(w[0] ?? "") ? hit("install", installFilter) : hit("", null);
    case "pnpm":
      if (/^(?:install|i|add|update|up)$/.test(w[0] ?? "")) return hit("install", installFilter);
      if (/^(?:list|ls|ll)$/.test(w[0] ?? "")) return hit("list", pnpmListFilter);
      return w[0] === "outdated" ? hit("outdated", pnpmListFilter) : hit("", null);
    case "yarn":
      return !w.length || /^(?:install|add)$/.test(w[0])
        ? hit("install", installFilter)
        : hit("", null);
    case "bun":
      return /^(?:install|i|add)$/.test(w[0] ?? "") ? hit("install", installFilter) : hit("", null);
    case "pip":
    case "pip3":
      return w[0] === "install" ? hit("install", installFilter) : hit("", null);
    case "poetry":
      return /^(?:add|install|update)$/.test(w[0] ?? "") ? hit(w[0], installFilter) : hit("", null);
    case "uv":
      if (/^(?:add|sync)$/.test(w[0] ?? "")) return hit(w[0], installFilter);
      return w[0] === "pip" && w[1] === "install"
        ? hit("pip install", installFilter)
        : hit("", null);
    case "jest":
    case "vitest":
      return hit("", jestFilter);
    case "tsc":
    case "vue-tsc":
      return hit("", tscFilter);
    case "eslint":
      return hit("", eslintFilter);
    case "pytest":
    case "py.test":
      return hit("", pytestFilter);
    case "ruff":
      return w[0] === "format" ? hit("format", null) : hit("check", lintByFile);
    case "mypy":
    case "dmypy":
      return hit("", lintByFile);
    case "golangci-lint":
      return hit("", golangciFilter);
    case "rspec":
      return hit("", rspecFilter);
    case "rubocop":
      return hit("", rubocopFilter);
    case "docker": {
      const [s1, s2] = words(rest, DOCKER_VALUE_FLAGS);
      if (s1 === "ps" || (s1 === "container" && /^(?:ls|ps|list)$/.test(s2 ?? "")))
        return hit("ps", dockerFilter);
      if (s1 === "images" || (s1 === "image" && /^(?:ls|list)$/.test(s2 ?? "")))
        return hit("images", dockerFilter);
      if (s1 === "logs" || (s1 === "container" && s2 === "logs")) return hit("logs", logsAdapter);
      if (
        s1 === "compose" &&
        words(rest.slice(rest.indexOf("compose") + 1), ["-f", "-p"])[0] === "logs"
      )
        return hit("compose logs", logsAdapter);
      return hit("", null);
    }
    case "docker-compose":
      return words(rest, ["-f", "-p"])[0] === "logs" ? hit("logs", logsAdapter) : hit("", null);
    case "kubectl": {
      const [sub] = words(rest, KUBE_VALUE_FLAGS);
      if (sub === "get") return hit("get", kubectlGetFilter);
      return sub === "logs" ? hit("logs", logsAdapter) : hit("", null);
    }
    case "helm":
      return /^(?:list|ls)$/.test(w[0] ?? "") ? hit("list", helmListFilter) : hit("", null);
    case "terraform":
    case "tofu":
      return w[0] === "plan" ? hit("plan", terraformFilter) : hit("", null);
    case "ls":
      return hit("", lsFilter);
    case "find":
      return hit("", findFilter);
    case "tree":
      return hit("", treeFilter);
    case "grep":
    case "egrep":
    case "fgrep":
    case "rg":
      return hit("", grepFilter);
    case "diff":
      return hit("", diffFilter);
    case "wc":
      return hit("", wcFilter);
    case "cat":
    case "head":
    case "tail":
      return hit("", (_lines, ctx) => catFilter(ctx.raw));
    case "curl":
      return hit("", curlFilter);
    case "psql":
      return hit("", psqlFilter);
    case "aws":
      return hit("", awsFilter);
    default:
      return hit("", null);
  }
}

/** The ledger key for any argv: the detected key, or a sanitised program name. */
export function commandKey(argv) {
  const d = argv?.length ? detectCommand(argv) : null;
  if (!d) return "stdin";
  return d.key.replace(/[^\w.+ -]/g, "").slice(0, 40) || "unknown";
}

/** Does this argv have a dedicated filter? */
export const hasFilter = (argv) => Boolean(detectCommand(argv)?.filter);

const logsAdapter = (lines) => logsFilter(lines);

// ── git ─────────────────────────────────────────────────────────────────────────────────

const STATUS_SECTIONS = {
  "Changes to be committed:": "staged",
  "Changes not staged for commit:": "unstaged",
  "Untracked files:": "untracked",
  "Unmerged paths:": "conflicts",
  "Ignored files:": "ignored",
};
const STATUS_CODES = {
  "new file": "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typechange: "T",
  "both modified": "UU",
  "both added": "AA",
  "both deleted": "DD",
  "added by us": "AU",
  "added by them": "UA",
  "deleted by us": "DU",
  "deleted by them": "UD",
};
const STATUS_ENTRY = new RegExp(
  `^(${Object.keys(STATUS_CODES).join("|")}):\\s+(.+?)(?:\\s+\\((?:new commits|modified content|untracked content)[^)]*\\))?$`,
);

/** git status (long or short): branch state on one line, then files grouped by state. */
export function gitStatus(lines) {
  /** @type {Record<string, string[]>} */
  const groups = { conflicts: [], staged: [], unstaged: [], untracked: [], ignored: [] };
  const info = [];
  let section = "";
  let long = false;
  for (const line of lines) {
    const t = line.trim();
    if (!t || /^\((?:use|commit or discard|fix conflicts|all conflicts fixed)\b/.test(t)) continue;
    if (STATUS_SECTIONS[t]) {
      section = STATUS_SECTIONS[t];
      long = true;
      continue;
    }
    if (line.startsWith("\t") && section) {
      const m = STATUS_ENTRY.exec(t);
      groups[section].push(m ? `${STATUS_CODES[m[1]]} ${m[2]}` : t);
      continue;
    }
    const short = long ? null : /^([ MADRCUT?!])([ MADRCUT?!]) (.+)$/.exec(line);
    if (short) {
      const [, x, y, path] = short;
      if (x === "?") groups.untracked.push(path);
      else if (x === "!") groups.ignored.push(path);
      else if (x === "U" || y === "U" || (x === y && (x === "A" || x === "D")))
        groups.conflicts.push(`${x}${y} ${path}`);
      else {
        if (x !== " ") groups.staged.push(`${x} ${path}`);
        if (y !== " ") groups.unstaged.push(`${y} ${path}`);
      }
      continue;
    }
    const branch = /^## (.+)$/.exec(t);
    if (branch) {
      info.push(branch[1]);
      continue;
    }
    if (/^no changes added to commit|^nothing added to commit but untracked/.test(t)) continue;
    const ahead = /^Your branch is (ahead of|behind) '([^']+)' by (\d+) commits?/.exec(t);
    if (ahead) {
      info.push(`${ahead[1] === "behind" ? "behind" : "ahead of"} ${ahead[2]} by ${ahead[3]}`);
      continue;
    }
    const up = /^Your branch is up to date with '([^']+)'/.exec(t);
    if (up) {
      info.push(`up to date with ${up[1]}`);
      continue;
    }
    info.push(t);
  }
  const out = info.length ? [info.join(" · ")] : [];
  for (const [name, list] of Object.entries(groups))
    if (list.length) out.push(`${name} (${list.length}): ${listLine(list, FILTER_RULES.groupMax)}`);
  return out.join("\n");
}

const COMMIT = /^[*|\\/ _.-]*commit ([0-9a-f]{7,64})(?:\s+\((.+)\))?\s*$/;
const GRAPH = /^[*|\\/ _.-]*/;

/** Commit blocks → `hash [refs] author: subject`, one line each. */
function commitLines(lines) {
  const out = [];
  /** @type {{hash: string, refs: string, author: string, subject: string}|null} */
  let cur = null;
  const flush = () => {
    if (!cur) return;
    out.push(
      `${cur.hash}${cur.refs ? ` [${cur.refs}]` : ""} ${cur.author || "?"}: ${cur.subject || "(no subject)"}`,
    );
    cur = null;
  };
  let commits = 0;
  for (const line of lines) {
    const c = COMMIT.exec(line);
    if (c) {
      flush();
      cur = { hash: c[1].slice(0, 7), refs: c[2] ?? "", author: "", subject: "" };
      commits++;
      continue;
    }
    if (!cur) {
      if (line.trim()) out.push(line);
      continue;
    }
    const s = line.replace(GRAPH, "").trim();
    if (!s) continue;
    const author = /^Author:\s+(.+?)(?:\s+<[^>]*>)?$/.exec(s);
    if (author) cur.author = author[1];
    else if (/^(?:Merge|Date|AuthorDate|Commit|CommitDate):/.test(s)) continue;
    else if (!cur.subject && cur.author) cur.subject = s;
  }
  flush();
  return commits ? out : null;
}

/** git log: hash, author and subject only. */
export function gitLog(lines) {
  return (commitLines(lines) ?? lines).join("\n");
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const LOCKFILE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|flake\.lock)$/;

/**
 * A unified diff condensed: per file one `path (+a -d)` line (new, deleted, renamed, binary
 * and lockfile noted), index / mode / ---/+++ headers gone, and each hunk's context cut to
 * `context` lines either side of a change. Lines that are not part of a diff pass through.
 * @param {string[]} lines @param {{context?: number, maxChanged?: number}} [o]
 * @returns {string[]}
 */
export function condenseDiff(lines, o = {}) {
  const context = o.context ?? FILTER_RULES.diffContext;
  const maxChanged = o.maxChanged ?? FILTER_RULES.diffMaxChanged;
  /** @typedef {{path: string, from: string, tags: string[], plus: number, minus: number,
   *   hunks: {header: string, body: string[]}[]}} DiffFile */
  /** @type {(string|DiffFile)[]} */
  const items = [];
  /** @type {DiffFile|null} */
  let file = null;
  /** @type {{header: string, body: string[]}|null} */
  let hunk = null;
  let left = 0;
  let right = 0;
  const open = (path, from = path) => {
    file = { path, from, tags: [], plus: 0, minus: 0, hunks: [] };
    items.push(file);
    hunk = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (hunk && (left > 0 || right > 0)) {
      const c = line[0] ?? " ";
      if (c === "\\") {
        hunk.body.push(line);
        continue;
      }
      if (c === "+" || c === "-" || c === " " || line === "") {
        hunk.body.push(line);
        if (c === "+") {
          file.plus++;
          right--;
        } else if (c === "-") {
          file.minus++;
          left--;
        } else {
          left--;
          right--;
        }
        continue;
      }
    }
    hunk = hunk && (left > 0 || right > 0) ? hunk : null;
    const git = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line);
    const plain = git ? null : /^diff (?:-\S+\s+)+(\S+)\s+(\S+)$/.exec(line);
    if (git || plain) {
      const m = git ?? plain;
      open(m[2], m[1]);
      continue;
    }
    const h = HUNK.exec(line);
    if (h && file) {
      hunk = { header: line, body: [] };
      file.hunks.push(hunk);
      left = h[2] === undefined ? 1 : Number(h[2]);
      right = h[4] === undefined ? 1 : Number(h[4]);
      continue;
    }
    const minus = /^--- (?:a\/)?(.+?)(?:\t.*)?$/.exec(line);
    if (minus && /^\+\+\+ /.test(lines[i + 1] ?? "")) {
      const plusPath = /^\+\+\+ (?:b\/)?(.+?)(?:\t.*)?$/.exec(lines[i + 1])?.[1] ?? minus[1];
      if (!file || file.hunks.length)
        open(plusPath === "/dev/null" ? minus[1] : plusPath, minus[1]);
      else if (plusPath !== "/dev/null") file.path = plusPath;
      i++;
      continue;
    }
    if (file && !file.hunks.length) {
      if (
        /^(?:index [0-9a-f]+\.\.[0-9a-f]+|old mode|new mode|similarity index|dissimilarity index|copy from|copy to)\b/.test(
          line,
        )
      )
        continue;
      if (/^new file mode/.test(line)) {
        file.tags.push("new");
        continue;
      }
      if (/^deleted file mode/.test(line)) {
        file.tags.push("deleted");
        continue;
      }
      const ren = /^rename (from|to) (.+)$/.exec(line);
      if (ren) {
        if (ren[1] === "from") file.from = ren[2];
        else file.path = ren[2];
        continue;
      }
      if (/^Binary files .* differ$|^GIT binary patch$/.test(line)) {
        file.tags.push("binary");
        continue;
      }
    }
    file = null;
    items.push(line);
  }
  const out = [];
  const files = items.filter((x) => typeof x !== "string");
  for (const it of items) {
    if (typeof it === "string") {
      out.push(it);
      continue;
    }
    const tags = [...it.tags];
    if (it.from !== it.path) tags.push(`renamed from ${it.from}`);
    const lock = LOCKFILE.test(it.path);
    if (lock && it.hunks.length) tags.push("lockfile: hunks omitted");
    out.push(`${it.path} (+${it.plus} -${it.minus})${tags.length ? ` [${tags.join(", ")}]` : ""}`);
    if (lock) continue;
    let changed = 0;
    let hidden = 0;
    for (const hk of it.hunks) {
      if (changed >= maxChanged) {
        hidden += hk.body.filter((l) => /^[+-]/.test(l)).length;
        continue;
      }
      out.push(hk.header);
      const body = hk.body;
      const near = body.map(() => false);
      body.forEach((l, k) => {
        if (/^[+-]/.test(l))
          for (let d = -context; d <= context; d++)
            if (k + d >= 0 && k + d < body.length) near[k + d] = true;
      });
      let skipped = false;
      for (let k = 0; k < body.length; k++) {
        const l = body[k];
        const isChange = /^[+-]/.test(l);
        if (isChange && changed >= maxChanged) {
          hidden++;
          continue;
        }
        if (!near[k] && !l.startsWith("\\")) {
          skipped = true;
          continue;
        }
        if (skipped && out[out.length - 1] !== hk.header) out.push(" …");
        skipped = false;
        out.push(l);
        if (isChange) changed++;
      }
    }
    if (hidden) out.push(`… +${plural(hidden, "more changed line")}`);
  }
  if (files.length > 1) {
    const plus = files.reduce((n, f) => n + (typeof f === "string" ? 0 : f.plus), 0);
    const minus = files.reduce((n, f) => n + (typeof f === "string" ? 0 : f.minus), 0);
    out.push(`${plural(files.length, "file")} changed, +${plus} -${minus}`);
  }
  return out;
}

/** git diff (and diff -u): see condenseDiff. */
export function gitDiff(lines) {
  return condenseDiff(lines).join("\n");
}

/** diff: a unified diff is condensed; the normal `3c3 < >` form has no context to cut. */
function diffFilter(lines) {
  return lines.some((l) => HUNK.test(l)) ? condenseDiff(lines).join("\n") : lines.join("\n");
}

/** git show: each commit header as one log line, its diff condensed. */
export function gitShow(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let j = i + 1;
    if (COMMIT.test(lines[i])) {
      while (j < lines.length && !/^diff /.test(lines[j]) && !COMMIT.test(lines[j])) j++;
      out.push(...(commitLines(lines.slice(i, j)) ?? lines.slice(i, j)));
    } else {
      while (j < lines.length && !COMMIT.test(lines[j])) j++;
      out.push(...condenseDiff(lines.slice(i, j)));
    }
    i = j;
  }
  return out.join("\n");
}

const GIT_PROGRESS =
  /^(?:remote: )?(?:Enumerating|Counting|Compressing|Writing|Receiving|Resolving|Unpacking|Delta compression|Updating files|Checking out files|Filtering content)\b|^(?:remote: )?Total \d+/;
const GIT_ERROR =
  /^(?:error|fatal|ERROR|FATAL)\b|^remote: (?:error|fatal)\b|\[(?:remote )?rejected\]|^CONFLICT\b|^Automatic merge failed|^Aborting$|failed to push|would be overwritten by|^Please (?:commit|move or remove)\b/;
const REF_UPDATE =
  /^\s*(?:[+*=!t-]\s+)?(\[new (?:branch|tag|reference)\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+(\S+)\s+->\s+(\S+)(?:\s+\((.+)\))?$/;

/**
 * git add / commit / push / pull / fetch: one confirmation line (what was committed, which
 * refs moved), every error and its first hints, repeated warnings counted. A failed command
 * also keeps the lines no pattern recognised (a pre-commit hook's own report).
 * @param {string[]} lines @param {FilterCtx} ctx
 */
export function gitConfirm(lines, ctx) {
  const errors = [];
  const hints = [];
  const confirm = [];
  const refs = [];
  const other = [];
  /** @type {Map<string, {first: string, n: number}>} */
  const warns = new Map();
  let where = "";
  let created = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t || GIT_PROGRESS.test(t)) continue;
    if (/^hint: /.test(t)) {
      hints.push(t);
      continue;
    }
    if (GIT_ERROR.test(t) || /^\s*! \[/.test(line)) {
      errors.push(t);
      continue;
    }
    if (/^warning: /.test(t)) {
      const key = t.replace(/'[^']*'/g, "'…'");
      const w = warns.get(key) ?? { first: t, n: 0 };
      w.n++;
      warns.set(key, w);
      continue;
    }
    const ref = REF_UPDATE.exec(line);
    if (ref) {
      const [, how, src, dst, note] = ref;
      refs.push(
        `${src === dst ? src : `${src} -> ${dst}`}${how.startsWith("[") ? ` ${how.slice(1, -1)}` : ""}${note ? ` (${note})` : ""}`,
      );
      continue;
    }
    if (/^(?:To|From) \S+$/.test(t)) {
      where = t;
      continue;
    }
    const url = /^remote:\s+(https?:\/\/\S+)/.exec(t);
    if (url) {
      if (!confirm.some((c) => c.includes(url[1]))) confirm.push(url[1]);
      continue;
    }
    if (/^remote:/.test(t)) continue;
    if (/^create mode \d+ /.test(t)) {
      created++;
      continue;
    }
    if (
      /^\[[^\]]+ [0-9a-f]{7,}\] |^\d+ files? changed\b|^nothing (?:to commit|added to commit)|^Everything up-to-date$|^Already up to date\.?$|^Updating [0-9a-f]+\.\.[0-9a-f]+$|^Fast-forward$|^Merge made by\b|^Successfully rebased\b|^branch '.+' set up to track\b|^Current branch .+ is up to date\.?$/.test(
        t,
      )
    ) {
      confirm.push(t);
      continue;
    }
    if (/^\S.* \| +\d+ ?[+-]*$|^\S.* \| +Bin\b/.test(t)) continue; // pull's per-file stat
    other.push(t);
  }
  if (created) confirm.push(`${plural(created, "file")} created`);
  const out = [];
  const summary = [
    where,
    ...confirm,
    refs.length ? `${plural(refs.length, "ref")}: ${listLine(refs, 8)}` : "",
  ].filter(Boolean);
  if (summary.length) out.push(summary.join(" · "));
  out.push(...errors);
  if (errors.length) out.push(...hints.slice(0, 3));
  for (const w of warns.values()) out.push(w.n > 1 ? `${w.first}  (×${w.n})` : w.first);
  if (ctx.exit || !summary.length) out.push(...headTail(other, 40, 20));
  return out.join("\n");
}

/** git stash list: `stash@{n} branch: subject`, one line each, patches dropped. */
export function gitStashList(lines) {
  const out = [];
  for (const line of lines) {
    const m = /^(stash@\{\d+\}): (?:WIP on|On) ([^:]+): (?:[0-9a-f]{7,} )?(.*)$/.exec(line);
    if (m) out.push(`${m[1]} ${m[2]}: ${m[3]}`);
    else if (/^stash@\{\d+\}/.test(line)) out.push(line);
  }
  return out.length ? out.join("\n") : lines.join("\n");
}

/** git ls-tree: paths grouped by directory, modes and object ids dropped. */
export function gitLsTree(lines) {
  const paths = [];
  const dirs = new Set();
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = /^\d{6} (blob|tree|commit) [0-9a-f]{7,64}(?:\s+(?:\d+|-))?\t(.+)$/.exec(line);
    const path = m ? m[2] : line.trim();
    if (m?.[1] === "tree") dirs.add(path);
    paths.push(path);
  }
  return groupPaths(paths, { dirs, max: 60 }).join("\n");
}

// ── GitHub CLI ──────────────────────────────────────────────────────────────────────────

/** HTML comments removed until none is left: one pass can splice a new `<!--` together
 *  (`<!<!-- x -->--`), so it repeats to a fixed point, then drops any unclosed opener. */
export function stripHtmlComments(text) {
  let out = text;
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(/<!--[\s\S]*?-->/g, "");
  }
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(/<!--/g, "");
  }
  return out;
}

/** Markdown body pruned: HTML comments, images and badges, runs of blank lines. */
function pruneBody(lines) {
  const text = stripHtmlComments(lines.join("\n"))
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[image]")
    .replace(/<img\b[^>]*>/gi, "[image]")
    .replace(/<\/?(?:details|summary|p|br|div)\b[^>]*>/gi, "");
  const out = [];
  for (const l of text.split("\n")) {
    const t = l.trimEnd();
    if (!t.trim() && (!out.length || !out[out.length - 1].trim())) continue;
    const view = /^View this (?:pull request|issue) on GitHub: (\S+)$/.exec(t.trim());
    out.push(view ? `url: ${view[1]}` : t);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return headTail(out, 100, 40);
}

const GH_FIELD = /^([a-z][\w -]*):\t(.*)$/;

/** gh pr view / gh issue view: the key fields that have a value, then the body, pruned. */
export function ghView(lines) {
  const out = [];
  let i = 0;
  let fields = 0;
  for (; i < lines.length && lines[i] !== "--"; i++) {
    const m = GH_FIELD.exec(lines[i]);
    if (!m) {
      if (!fields) break;
      continue;
    }
    fields++;
    const [, key, value] = m;
    const v = value.trim();
    if (!v || key === "projects" || (key === "auto-merge" && v === "disabled")) continue;
    out.push(`${key}: ${v}`);
  }
  const body = fields ? lines.slice(i + 1) : lines;
  if (fields && body.length) out.push("--");
  out.push(...pruneBody(body));
  return out.join("\n");
}

const CHECK_STATE = {
  "✓": "pass",
  "✔": "pass",
  pass: "pass",
  success: "pass",
  X: "fail",
  "✗": "fail",
  "×": "fail",
  fail: "fail",
  failure: "fail",
  "*": "pending",
  pending: "pending",
  queued: "pending",
  in_progress: "pending",
  "-": "skipped",
  skipping: "skipped",
  skipped: "skipped",
  cancel: "cancelled",
  cancelled: "cancelled",
};

/** gh pr checks: failures first with their link, the rest by state with names only. */
export function ghChecks(lines) {
  /** @type {{name: string, state: string, url: string}[]} */
  const rows = [];
  let summary = "";
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (/^\d+ (?:failing|successful|cancelled|skipped|pending)\b/.test(t)) {
      summary = t;
      continue;
    }
    if (/^(?:Some|All) checks (?:were|are)\b/.test(t) || /^NAME\s{2,}/.test(t)) continue;
    let name;
    let state;
    if (line.includes("\t")) {
      const f = line.split("\t");
      name = f[0];
      state = f[1];
    } else {
      const m = /^(\S+)\s+(.+?)(?:\s{2,}.*)?$/.exec(t);
      if (!m || !CHECK_STATE[m[1]]) continue;
      state = m[1];
      name = m[2];
    }
    const url = /https?:\/\/\S+/.exec(line)?.[0] ?? "";
    rows.push({ name: name.trim(), state: CHECK_STATE[state.trim()] ?? state.trim(), url });
  }
  if (!rows.length) return null;
  const by = (s) => rows.filter((r) => r.state === s);
  const out = [];
  for (const r of [...by("fail"), ...by("cancelled")])
    out.push(`${r.state}: ${r.name}${r.url ? `  ${r.url}` : ""}`);
  for (const s of ["pending", "pass", "skipped"]) {
    const list = by(s);
    if (list.length)
      out.push(
        `${s} (${list.length}): ${listLine(
          list.map((r) => r.name),
          30,
        )}`,
      );
  }
  const known = new Set(["fail", "cancelled", "pending", "pass", "skipped"]);
  for (const r of rows.filter((x) => !known.has(x.state))) out.push(`${r.state}: ${r.name}`);
  out.push(
    summary ||
      `${by("fail").length} failing, ${by("pass").length} successful, ${by("skipped").length} skipped, ${by("pending").length} pending`,
  );
  return out.join("\n");
}

/** gh run list: `state workflow branch #id title`, one line a run. */
export function ghRunList(lines) {
  const rows = [];
  const tabbed = lines.filter((l) => l.includes("\t"));
  if (tabbed.length) {
    for (const l of tabbed) {
      const f = l.split("\t");
      if (f.length < 7) continue;
      const [status, conclusion, title, workflow, branch, , id] = f;
      rows.push({ state: conclusion || status, title, workflow, branch, id });
    }
  } else {
    const table = columns(lines.filter((l) => l.trim()));
    if (!table?.cols.includes("ID")) return null;
    for (const r of table.rows)
      rows.push({
        state: CHECK_STATE[r.STATUS] ?? r.STATUS,
        title: r.TITLE ?? "",
        workflow: r.WORKFLOW ?? "",
        branch: r.BRANCH ?? "",
        id: r.ID,
      });
  }
  if (!rows.length) return null;
  return rows
    .map((r) => `${r.state} ${r.workflow} ${r.branch} #${r.id} ${clipLine(r.title, 80)}`)
    .join("\n");
}

// ── builds, tests, linters ──────────────────────────────────────────────────────────────

const CARGO_NOISE =
  /^\s*(?:Compiling|Checking|Downloaded|Downloading|Fresh|Updating|Locking|Blocking|Documenting|Packaging|Verifying|Archiving|Unpacking|Adding|Removing|Running|Doc-tests|Executable)\b/;
const RUST_DIAG = /^(warning|error)(\[\w+\])?: (.+)$/;
const RUST_SUMMARY =
  /generated \d+ warnings?|could not compile|aborting due to|build failed|previous errors?|warnings? emitted/;

/**
 * Rust diagnostics grouped: the first block of each message in full, every later block with
 * the same message reduced to its location (`also at: …`).
 * @param {string[]} lines
 */
function groupRustDiagnostics(lines) {
  /** @typedef {{key: string, body: string[], also: string[]}} Diag */
  /** @type {(string|Diag)[]} */
  const items = [];
  /** @type {Map<string, Diag>} */
  const byKey = new Map();
  /** @type {Diag|null} */
  let cur = null;
  /** @type {Diag|null} */
  let dupOf = null;
  for (const line of lines) {
    const h = RUST_DIAG.exec(line);
    if (h && !RUST_SUMMARY.test(line)) {
      const seen = byKey.get(line);
      if (seen) {
        dupOf = seen;
        cur = null;
      } else {
        cur = { key: line, body: [line], also: [] };
        dupOf = null;
        byKey.set(line, cur);
        items.push(cur);
      }
      continue;
    }
    if ((cur || dupOf) && line.trim()) {
      const loc = /^\s*-->\s+(\S+)/.exec(line);
      if (dupOf) {
        if (loc) dupOf.also.push(loc[1]);
      } else if (cur && cur.body.length < 40) cur.body.push(line);
      continue;
    }
    cur = null;
    dupOf = null;
    items.push(line);
  }
  const out = [];
  for (const it of items) {
    if (typeof it === "string") {
      if (it.trim() || (out.length && out[out.length - 1].trim())) out.push(it);
      continue;
    }
    out.push(...it.body);
    if (it.also.length) out.push(`  = also at (${it.also.length}): ${listLine(it.also, 10)}`);
  }
  return out;
}

/** cargo test / build / check / clippy: compile chatter counted, diagnostics grouped. */
export function cargoFilter(lines, ctx) {
  let compiled = 0;
  const kept = [];
  for (const l of lines) {
    if (CARGO_NOISE.test(l)) {
      if (/^\s*(?:Compiling|Checking)\b/.test(l)) compiled++;
      continue;
    }
    kept.push(l);
  }
  if (compiled) kept.unshift(`(compiled ${plural(compiled, "crate")})`);
  if (ctx.sub === "test") return squeeze(kept.join("\n")).text;
  return groupRustDiagnostics(kept).join("\n");
}

/** jest / vitest: console.log blocks and vitest stdout blocks go, then the test-runner rules. */
export function jestFilter(lines) {
  const kept = [];
  /** @type {"console"|"stdout"|null} */
  let mode = null;
  let skipIndent = 0;
  for (const l of lines) {
    const indent = l.length - l.trimStart().length;
    if (mode === "stdout") {
      if (!l.trim()) mode = null;
      continue;
    }
    if (mode === "console") {
      if (!l.trim() || indent > skipIndent) continue;
      mode = null;
    }
    if (/^\s*console\.(?:log|info|debug)\s*$/.test(l)) {
      mode = "console";
      skipIndent = indent;
      continue;
    }
    if (/^stdout \| /.test(l)) {
      mode = "stdout";
      continue;
    }
    kept.push(l);
  }
  return squeeze(kept.join("\n")).text;
}

const TSC_PLAIN = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/;
const TSC_PRETTY = /^(.+?):(\d+):(\d+) - (error|warning) (TS\d+): (.*)$/;

/** Diagnostics grouped by file: `file (n)` then `  line:col CODE message`. */
function renderByFile(files, noun) {
  const out = [];
  for (const [file, list] of files) {
    out.push(`${file} (${plural(list.length, noun)})`);
    // Each entry starts with its location; the same message at several places is one line.
    /** @type {Map<string, {ats: string[], body: string, more: string[]}>} */
    const same = new Map();
    for (const e of list) {
      const cut = e.text.indexOf(" ");
      const at = cut < 0 ? e.text : e.text.slice(0, cut);
      const body = cut < 0 ? "" : e.text.slice(cut + 1);
      const key = `${body}\n${e.more.join("\n")}`;
      const g = same.get(key) ?? { ats: [], body, more: e.more };
      g.ats.push(at);
      same.set(key, g);
    }
    for (const g of same.values()) {
      out.push(`  ${listLine(g.ats, 12)} ${g.body}`);
      for (const m of g.more) out.push(`    ${m}`);
    }
  }
  return out;
}

/** tsc: errors grouped by file; code frames and the pretty summary table go. */
export function tscFilter(lines) {
  /** @type {Map<string, {text: string, more: string[]}[]>} */
  const files = new Map();
  const tail = [];
  let last = null;
  for (const line of lines) {
    const m = TSC_PLAIN.exec(line) ?? TSC_PRETTY.exec(line);
    if (m) {
      const [, file, l, c, sev, code, msg] = m;
      last = { text: `${l}:${c} ${sev === "warning" ? "warning " : ""}${code} ${msg}`, more: [] };
      const list = files.get(file) ?? [];
      list.push(last);
      files.set(file, list);
      continue;
    }
    const t = line.trim();
    if (/^Found \d+ errors?\b/.test(t)) {
      tail.push(t);
      last = null;
      continue;
    }
    if (!t || /^Errors\s+Files$/.test(t) || /^\d+\s+\S+:\d+$/.test(t)) continue;
    if (last) {
      if (/^\d+\s/.test(line) || /^\s*~+\s*$/.test(line)) continue; // pretty code frame
      if (/^\s+\S/.test(line)) {
        if (last.more.length < 3) last.more.push(t);
        continue;
      }
    }
    tail.push(t);
  }
  if (!files.size) return null;
  return [...renderByFile(files, "error"), ...tail].join("\n");
}

const ESL_ROW = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}([@\w][\w@/.-]*))?\s*$/;
const ESL_UNIX = /^(.+?):(\d+):(\d+): (.+?) \[(Error|Warning)\/([\w@/.-]+)\]$/;
const ESL_SUMMARY = /^✖ \d+ problems?|potentially fixable with the `--fix` option/;

/** An absolute path under `cwd` made relative to it. */
function relTo(path, cwd) {
  const p = String(path);
  for (const root of [cwd, cwd?.replaceAll("\\", "/")])
    if (root && (p.startsWith(`${root}/`) || p.startsWith(`${root}\\`)))
      return p.slice(root.length + 1);
  return p;
}

/** Findings grouped by rule: identical messages share one line with all their locations. */
function renderByRule(rules) {
  const order = [...rules].sort(
    (a, b) =>
      b[1].errors - a[1].errors || b[1].errors + b[1].warnings - (a[1].errors + a[1].warnings),
  );
  const out = [];
  for (const [rule, r] of order) {
    const counts = [
      r.errors ? plural(r.errors, "error") : "",
      r.warnings ? plural(r.warnings, "warning") : "",
    ]
      .filter(Boolean)
      .join(", ");
    out.push(`${rule} (${counts || plural(r.issues, "issue")})`);
    for (const [msg, locs] of r.msgs)
      out.push(locs.length === 1 ? `  ${locs[0]} ${msg}` : `  ${msg} — ${listLine(locs, 12)}`);
  }
  return out;
}

/** @returns {(rule: string, sev: string, loc: string, msg: string) => void} */
function ruleRecorder(rules) {
  return (rule, sev, loc, msg) => {
    const r = rules.get(rule) ?? { errors: 0, warnings: 0, issues: 0, msgs: new Map() };
    if (/^e/i.test(sev)) r.errors++;
    else if (/^w/i.test(sev)) r.warnings++;
    else r.issues++;
    const locs = r.msgs.get(msg) ?? [];
    locs.push(loc);
    r.msgs.set(msg, locs);
    rules.set(rule, r);
  };
}

/** eslint (stylish or unix format): findings grouped by rule, errors first. */
export function eslintFilter(lines, ctx) {
  const rules = new Map();
  const record = ruleRecorder(rules);
  const tail = [];
  let file = "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const u = ESL_UNIX.exec(line);
    if (u) {
      record(u[6], u[5], `${relTo(u[1], ctx.cwd)}:${u[2]}:${u[3]}`, u[4]);
      continue;
    }
    const r = ESL_ROW.exec(line);
    if (r && file) {
      record(r[5] ?? "(no rule)", r[3], `${file}:${r[1]}:${r[2]}`, r[4].trim());
      continue;
    }
    if (ESL_SUMMARY.test(line.trim())) {
      tail.push(line.trim());
      continue;
    }
    if (/^\S/.test(line)) file = relTo(line.trim(), ctx.cwd);
    else tail.push(line.trim());
  }
  if (!rules.size) return null;
  return [...renderByRule(rules), ...tail].join("\n");
}

const PYTEST_HEAD =
  /^(?:platform |cachedir: |rootdir: |configfile: |inifile: |plugins: |testpaths: |collecting \.\.\.|hypothesis profile |benchmark: |Using --randomly-seed)/;

/**
 * pytest: the session header goes; a file whose tests all passed becomes a count, a file with
 * failures keeps one line saying how many; `-v` PASSED / SKIPPED lines are counted; banners
 * lose their padding; the failure reports and the summary stay as printed.
 */
export function pytestFilter(lines) {
  const out = [];
  let files = 0;
  let tests = 0;
  let listed = 0;
  const flush = () => {
    if (files) out.push(`(${plural(files, "file")} passed: ${plural(tests, "test")})`);
    files = 0;
    tests = 0;
  };
  for (const l of lines) {
    if (PYTEST_HEAD.test(l) || /^=+ test session starts =+$/.test(l)) continue;
    const prog = /^(\S+\.py) ([.sxXFE]+)\s*(?:\[\s*\d+%\])?$/.exec(l);
    if (prog) {
      const failed = (prog[2].match(/F/g) ?? []).length;
      const errors = (prog[2].match(/E/g) ?? []).length;
      if (!failed && !errors) {
        files++;
        tests += prog[2].length;
        continue;
      }
      flush();
      out.push(
        `${prog[1]}: ${prog[2].length} run, ${failed} failed${errors ? `, ${plural(errors, "error")}` : ""}`,
      );
      continue;
    }
    if (/^\S+::\S+ (?:PASSED|SKIPPED|XFAIL)\b/.test(l)) {
      listed++;
      continue;
    }
    flush();
    const banner = /^(=|_){3,} (.+?) [=_]{3,}$/.exec(l);
    out.push(banner ? `${banner[1].repeat(2)} ${banner[2]} ${banner[1].repeat(2)}` : l);
  }
  flush();
  if (listed) out.push(`(${plural(listed, "passed or skipped test")} not listed)`);
  return out.join("\n");
}

const MYPY = /^(.+?):(\d+)(?::(\d+))?: (error|note|warning): (.*?)(?:\s{2}\[([\w-]+)\])?$/;
const RUFF = /^(.+?):(\d+):(\d+): ([A-Z]+\d+) (?:\[\*\] )?(.*)$/;
const RUFF_HEAD = /^([A-Z]+[0-9]+) (?:\[\*\] )?(.+)$/;
const RUFF_LOC = /^\s*--> (.+?):(\d+):(\d+)$/;

/** ruff / mypy: findings grouped by file; code frames and help lines go. */
export function lintByFile(lines, ctx) {
  /** @type {Map<string, {text: string, more: string[]}[]>} */
  const files = new Map();
  const tail = [];
  let pending = "";
  /** @type {{file: string, entry: {text: string, more: string[]}}|null} */
  let last = null;
  const push = (file, text) => {
    const f = relTo(file, ctx.cwd);
    const entry = { text, more: [] };
    const list = files.get(f) ?? [];
    list.push(entry);
    files.set(f, list);
    last = { file: f, entry };
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    let m = RUFF.exec(line);
    if (m) {
      push(m[1], `${m[2]}:${m[3]} ${m[4]} ${m[5]}`);
      continue;
    }
    m = MYPY.exec(line);
    if (m) {
      if (m[4] === "note" && last && last.file === relTo(m[1], ctx.cwd)) {
        if (last.entry.more.length < 2) last.entry.more.push(m[5]);
        continue;
      }
      push(m[1], `${m[2]}${m[3] ? `:${m[3]}` : ""} ${m[6] ? `[${m[6]}] ` : ""}${m[5]}`);
      continue;
    }
    m = RUFF_LOC.exec(line);
    if (m && pending) {
      push(m[1], `${m[2]}:${m[3]} ${pending}`);
      pending = "";
      continue;
    }
    m = RUFF_HEAD.exec(t);
    if (m) {
      pending = `${m[1]} ${m[2]}`;
      continue;
    }
    if (/^\s*\d*\s*\|/.test(line) || /^\s*=?\s*help:/.test(line) || /^\s*\^+/.test(line)) continue;
    tail.push(t);
  }
  if (!files.size) return null;
  return [...renderByFile(files, "finding"), ...tail].join("\n");
}

/** go test / go build: module downloads counted, then (for tests) the test-runner rules. */
export function goFilter(lines, ctx) {
  let downloads = 0;
  const kept = lines.filter((l) => {
    if (!/^go: (?:downloading|finding|extracting) /.test(l)) return true;
    downloads++;
    return false;
  });
  if (downloads) kept.unshift(`(downloaded ${plural(downloads, "module")})`);
  return ctx.sub === "test" ? squeeze(kept.join("\n")).text : kept.join("\n");
}

const GOLANGCI = /^(.+?):(\d+)(?::(\d+))?: (.+) \(([\w-]+)\)$/;

/** golangci-lint: findings grouped by linter; code frames go, the issue count stays. */
export function golangciFilter(lines, ctx) {
  const rules = new Map();
  const record = ruleRecorder(rules);
  const tail = [];
  let inFrame = false;
  for (const line of lines) {
    const m = GOLANGCI.exec(line);
    if (m) {
      record(m[5], "", `${relTo(m[1], ctx.cwd)}:${m[2]}${m[3] ? `:${m[3]}` : ""}`, m[4]);
      inFrame = true;
      continue;
    }
    const t = line.trim();
    if (/^\d+ issues?[:.]?$/.test(t)) {
      tail.push(t);
      inFrame = false;
      continue;
    }
    if (/^\* [\w-]+: \d+$/.test(t)) continue;
    if (inFrame && (/^\s/.test(line) || /^\^/.test(t))) continue;
    inFrame = false;
    if (t) tail.push(t);
  }
  if (!rules.size) return null;
  return [...renderByRule(rules), ...tail].join("\n");
}

/** rspec: progress dots and gem backtrace frames go; each failure keeps 3 of its own frames. */
export function rspecFilter(lines) {
  const kept = [];
  let frames = 0;
  for (const l of lines) {
    const t = l.trim();
    if (/^[.F*E]+$/.test(t) || /^Randomized with seed \d+$/.test(t)) continue;
    if (/^\d+\) /.test(t)) frames = 0;
    if (/^# \S/.test(t)) {
      if (/\/(?:gems|vendor\/bundle|rubygems|ruby\/\d)/.test(t) || ++frames > 3) continue;
    }
    kept.push(l);
  }
  return kept.join("\n");
}

const RUBOCOP =
  /^(.+?):(\d+):(\d+): ([CWEFR]): (?:\[(?:Correctable|Corrected|Todo)\] )?([\w/]+): (.*)$/;

/** rubocop: offenses grouped by cop; source excerpts and progress go. */
export function rubocopFilter(lines, ctx) {
  const rules = new Map();
  const record = ruleRecorder(rules);
  const tail = [];
  let inFrame = false;
  for (const line of lines) {
    const m = RUBOCOP.exec(line);
    if (m) {
      const sev = m[4] === "E" || m[4] === "F" ? "error" : "warning";
      record(m[5], sev, `${relTo(m[1], ctx.cwd)}:${m[2]}:${m[3]}`, m[6]);
      inFrame = true;
      continue;
    }
    const t = line.trim();
    if (!t || /^Inspecting \d+ files?$/.test(t) || /^[.CWEFR]+$/.test(t) || t === "Offenses:") {
      inFrame = false;
      continue;
    }
    if (/^\d+ files? inspected\b/.test(t)) {
      tail.push(t);
      continue;
    }
    if (inFrame) continue;
    tail.push(t);
  }
  if (!rules.size) return null;
  return [...renderByRule(rules), ...tail].join("\n");
}

const DOTNET =
  /^\s*(.+?)\((\d+),(\d+)(?:,\d+,\d+)?\): (error|warning) ([A-Z]+\d+): (.*?)(?: \[(.+?)\])?$/;
const DOTNET_NOISE =
  /^\s*(?:Determining projects to restore|All projects are up-to-date|Restored |MSBuild version|Microsoft \(R\)|Copyright \(C\)|Build started|Workload updates are available|Welcome to \.NET)|^\s*\S+ -> \S+$/;

/** dotnet build: each diagnostic once (MSBuild prints them twice), grouped by file. */
export function dotnetFilter(lines, ctx) {
  /** @type {Map<string, {text: string, more: string[]}[]>} */
  const files = new Map();
  const seen = new Set();
  const tail = [];
  for (const line of lines) {
    const m = DOTNET.exec(line);
    if (m) {
      const [, file, l, c, sev, code, msg] = m;
      const key = `${file}|${l}|${c}|${code}|${msg}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const f = relTo(file, ctx.cwd);
      const list = files.get(f) ?? [];
      list.push({ text: `${l}:${c} ${sev} ${code} ${msg}`, more: [] });
      files.set(f, list);
      continue;
    }
    const t = line.trim();
    if (!t || DOTNET_NOISE.test(line)) continue;
    tail.push(t);
  }
  if (!files.size && !tail.some((t) => /^Build (?:succeeded|FAILED)/.test(t))) return null;
  return [...renderByFile(files, "diagnostic"), ...tail].join("\n");
}

/** make: directory enter/leave chatter goes, then the generic rules (compiler lines fold). */
export function makeFilter(lines) {
  const kept = lines.filter(
    (l) =>
      !/^make(?:\[\d+\])?: (?:Entering|Leaving) directory\b|^make(?:\[\d+\])?: Nothing to be done for\b/.test(
        l,
      ),
  );
  return squeeze(kept.join("\n")).text;
}

// ── the decision ────────────────────────────────────────────────────────────────────────

/**
 * Is `out` worth printing instead of `raw`? Never worse: `out` plus the caller's `reserve`
 * bytes must not exceed the raw bytes. Earns its keep: it must cut at least
 * FILTER_RULES.minCut, unless the raw output is over a token budget the caller set.
 * @param {string} out @param {string} raw @param {number} reserve @param {boolean} overBudget
 */
export function acceptable(out, raw, reserve, overBudget) {
  const o = bytes(out);
  const r = bytes(raw);
  if (o + reserve > r) return false;
  return overBudget || o <= r * (1 - FILTER_RULES.minCut);
}

const ERROR_LINE = /\b(?:error|errors|fail(?:ed|ure|ing)?|fatal|panic|exception)\b|\bERR!/i;
const WARN_LINE = /\bwarn(?:ing|ings)?\b|\bdeprecat/i;

/**
 * Squeeze one command's output: its dedicated filter first, the generic pipeline when there
 * is none (or it throws, or does not know the output), the raw output when neither earns its
 * keep. `reserve` is the bytes the caller will add (recall pointer, footer); `filter` and
 * `generic` replace the detected filter and the generic pipeline (test seams).
 * @param {string} raw
 * @param {{argv?: string[]|null, exit?: number|null, cwd?: string, budget?: number,
 *   reserve?: number, filter?: Filter, generic?: typeof squeeze}} [opts]
 * @returns {{text: string, cut: boolean, via: string, key: string, fallback: string|null,
 *   stats: {inTokens: number, outTokens: number, savedPct: number,
 *   lines: {in: number, out: number}, kept: {errors: number, warnings: number}}}}
 */
export function squeezeCommand(raw, opts = {}) {
  const text = String(raw ?? "");
  const argv = opts.argv ?? null;
  const det = argv?.length ? detectCommand(argv) : null;
  const key = argv?.length ? commandKey(argv) : "stdin";
  const filter = opts.filter ?? det?.filter ?? null;
  const generic = opts.generic ?? squeeze;
  const reserve = Math.max(0, opts.reserve ?? 0);
  const budget = opts.budget && opts.budget > 0 ? opts.budget : null;
  const overBudget = budget !== null && estimateTokens(text) > budget;
  /** @type {string|null} */
  let fallback = null;
  /** @type {{errors: number, warnings: number}|null} */
  let genericKept = null;
  const done = (out, via) => {
    const cut = out !== text;
    const inTokens = estimateTokens(text);
    const outTokens = estimateTokens(out);
    const outLines = out ? out.replace(/\n$/, "").split("\n") : [];
    return {
      text: out,
      cut,
      via,
      key,
      fallback,
      stats: {
        inTokens,
        outTokens,
        savedPct: inTokens ? Math.round((1 - outTokens / inTokens) * 1000) / 10 : 0,
        lines: {
          in: text ? text.replace(/\r?\n$/, "").split("\n").length : 0,
          out: outLines.length,
        },
        kept:
          via === "generic" && genericKept
            ? genericKept
            : {
                errors: outLines.filter((l) => ERROR_LINE.test(l)).length,
                warnings: outLines.filter((l) => WARN_LINE.test(l)).length,
              },
      },
    };
  };
  if (!text.trim()) return done(text, "raw");
  if (filter) {
    /** @type {string|null|undefined} */
    let f;
    try {
      /** @type {FilterCtx} */
      const ctx = {
        argv: det?.argv ?? argv ?? [],
        sub: det?.sub ?? "",
        raw: text,
        exit: opts.exit ?? null,
        cwd: opts.cwd ?? process.cwd(),
      };
      f = filter(cleanLines(text), ctx);
      if (f !== null && typeof f !== "string")
        throw new TypeError("a filter must return text or null");
      if (typeof f === "string" && budget && estimateTokens(f) > budget)
        f = generic(f, { budget }).text;
    } catch (e) {
      fallback = `filter failed: ${/** @type {Error} */ (e)?.message ?? e}`;
      f = undefined;
    }
    if (typeof f === "string") {
      if (acceptable(f, text, reserve, overBudget)) return done(f, det?.key ?? "filter");
      if (!overBudget) return done(text, "raw");
    }
  }
  try {
    const g = generic(text, { budget: budget ?? undefined });
    genericKept = g.stats.kept;
    if (acceptable(g.text, text, reserve, overBudget)) return done(g.text, "generic");
  } catch (e) {
    fallback = `${fallback ? `${fallback}; ` : ""}generic failed: ${/** @type {Error} */ (e)?.message ?? e}`;
  }
  return done(text, "raw");
}

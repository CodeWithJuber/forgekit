// forge squeeze — per-command filters for package managers, containers and clusters, files,
// and network tools, plus the small helpers every filter shares (table columns, path grouping,
// caps). src/squeeze_filters.js holds the detection table and the developer-tool filters, and
// decides whether a filter's result is kept. A filter here is pure: clean lines in, the
// squeezed text out, or null when the output is not in a form it knows (the caller then falls
// back to the generic pipeline). No filter reads the disk, the network or the clock.
import { pruneJson } from "./squeeze.js";

/** @param {number} n @param {string} one @param {string} [many] */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** @param {string} s @param {number} max */
export const clipLine = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);
/** Lines that only an error, failure or refusal would print (the evidence a filter keeps). */
export const ERRORISH =
  /\b(?:error|errors|fatal|panic(?:ked)?|exception|traceback|fail(?:ed|ure|ing)?|denied|refused|cannot|could not|unable to|not found|no such)\b|\bERR!|^E\s/i;

/** Join items into one line, at most `max` of them, the rest counted. @param {string[]} list */
export function listLine(list, max = 40, sep = ", ") {
  if (list.length <= max) return list.join(sep);
  return `${list.slice(0, max).join(sep)}${sep}… +${list.length - max} more`;
}

/**
 * A whitespace-aligned table (docker, kubectl, helm, gh): column starts come from the header,
 * whose names are separated by two or more spaces (a name may hold one space: CONTAINER ID).
 * Returns null when the first line is not such a header.
 * @param {string[]} lines
 * @returns {{cols: string[], rows: Record<string, string>[]}|null}
 */
export function columns(lines) {
  const header = lines[0] ?? "";
  // helm (and others) separate columns with a tab, padded with spaces.
  if (header.includes("\t")) {
    const names = header.split("\t").map((c) => c.trim());
    if (!names.every((c) => /^[A-Z][A-Z0-9 ()/_.-]*$/.test(c))) return null;
    const rows = lines
      .slice(1)
      .filter((l) => l.trim())
      .map((l) => {
        const cells = l.split("\t").map((c) => c.trim());
        return Object.fromEntries(names.map((n, i) => [n, cells[i] ?? ""]));
      });
    return { cols: names, rows };
  }
  if (!/^[A-Za-z][A-Za-z0-9 ()/_.-]*[A-Za-z0-9)]$/.test(header.trim()) || !/\S {2,}\S/.test(header))
    return null;
  /** @type {{name: string, at: number}[]} */
  const cols = [];
  for (const m of header.matchAll(/\S+(?: \S+)*/g)) cols.push({ name: m[0], at: m.index ?? 0 });
  const rows = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    /** @type {Record<string, string>} */
    const row = {};
    cols.forEach((c, i) => {
      // A cell starts at its header's column; a wider value in the previous cell can push it
      // right, so the cut moves back to the last gap before the header position.
      const start = cutAt(line, c.at);
      const end = i + 1 < cols.length ? cutAt(line, cols[i + 1].at) : line.length;
      row[c.name] = line.slice(start, Math.max(start, end)).trim();
    });
    rows.push(row);
  }
  return { cols: cols.map((c) => c.name), rows };
}

/** The start of the cell at header position `at`: the position itself, or if it falls inside
 *  a word, the start of that word. @param {string} line @param {number} at */
function cutAt(line, at) {
  if (at <= 0 || at >= line.length) return Math.min(at, line.length);
  let i = at;
  while (i > 0 && line[i - 1] !== " ") i--;
  return i;
}

/**
 * Paths grouped by directory: `dir/ (n): a.js b.js sub/`. Directories in first-seen order;
 * a name list longer than `max` is cut with a count. `dirs` marks entries that are
 * directories themselves (shown with a trailing slash).
 * @param {string[]} paths @param {{dirs?: Set<string>, max?: number}} [o]
 */
export function groupPaths(paths, { dirs = new Set(), max = 40 } = {}) {
  /** @type {Map<string, string[]>} */
  const byDir = new Map();
  for (const raw of paths) {
    const p = raw.replace(/\/+$/, "");
    if (!p) continue;
    const cut = p.lastIndexOf("/");
    const dir = cut < 0 ? "./" : `${p.slice(0, cut + 1)}`;
    const name = (cut < 0 ? p : p.slice(cut + 1)) + (dirs.has(raw) || raw.endsWith("/") ? "/" : "");
    const list = byDir.get(dir) ?? [];
    list.push(name);
    byDir.set(dir, list);
  }
  const out = [];
  for (const [dir, names] of byDir)
    out.push(`${dir} (${names.length}): ${listLine(names, max, " ")}`);
  return out;
}

/** Keep the first `head` and last `tail` lines with a count between. @param {string[]} lines */
export function headTail(lines, head, tail) {
  if (lines.length <= head + tail) return lines;
  return [
    ...lines.slice(0, head),
    `[… ${plural(lines.length - head - tail, "line")} omitted]`,
    ...lines.slice(-tail),
  ];
}

// ── package installs ────────────────────────────────────────────────────────────────────

const INSTALL_ERROR =
  /^npm (?:ERR!|error)\b|\bERR_PNPM_\w+|^error\b|^ERROR:|^\s*error(?:\[\w+\])?:|^E: |^Traceback\b|^\s*×\s|^\s*╰─▶|^\s*➤ YN0001:|^\s*Because\b.*\bunsatisfiable|^ResolutionImpossible|^\s*SolverProblemError|^\s*Unable to find\b|^fatal:/i;
const INSTALL_KEEP = [
  /^(?:added|removed|changed|updated|audited) \d+ packages?\b.*/,
  /^up to date\b.*/,
  /\b\d+ vulnerabilit(?:y|ies)\b.*/,
  /^found 0 vulnerabilities$/,
  /^Packages: [+-]\d+/,
  /^[+-] \S+ \S+(?: \(.*\))?$/,
  /^(?:dependencies|devDependencies|optionalDependencies|peerDependencies):$/,
  /^Already up to date$|^Lockfile is up to date\b/,
  /^success\b.*/,
  /^Successfully installed\b.*/,
  /^Package operations:.*/,
  /^Writing lock file$|^No dependencies to install or update$/,
  /^\s*[+~-] [\w.-]+==\S+$/,
  /^(?:Resolved|Installed|Uninstalled|Audited) \d+ packages?\b.*/,
  /^\s*Adding \S+ v\S+ to\b.*/,
  /^\s*➤ YN0000: · Done\b.*/,
];
const DEPRECATED =
  /^(?:npm warn|npm WARN|warning|\s*WARN)\s+deprecated\s+(\S+?)(?::|\s|$)|^\s*WARN\s+\d+ deprecated subdependencies found: (.*)$/i;
const POETRY_OP = /^\s*- (Installing|Updating|Downgrading|Removing) (\S+) \((.+)\)$/;
const ALREADY = /^Requirement already satisfied: (\S+)/;
const INSTALL_WARN = /^(?:npm warn|npm WARN|WARNING:|warning\b|\s*WARN\b)/i;

/**
 * npm, pnpm, yarn, pip, poetry, uv and cargo add: the packages that changed, the summary and
 * every error with its indented detail; progress, funding notes and resolution chatter go.
 * @param {string[]} lines @param {{exit?: number|null}} ctx
 */
export function installFilter(lines, ctx) {
  const out = [];
  const deprecated = [];
  const warnings = new Map();
  /** @type {Map<string, string[]>} */
  const ops = new Map();
  let already = 0;
  let errors = 0;
  let inError = false;
  let section = "";
  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      inError = false;
      continue;
    }
    if (INSTALL_ERROR.test(line)) {
      out.push(line);
      errors++;
      inError = true;
      continue;
    }
    // An error's indented detail (pip's "note:", uv's "╰─▶", npm's continuation) stays with it.
    if (inError && /^\s/.test(line) && out.length) {
      out.push(line);
      continue;
    }
    inError = false;
    if (/^info (Direct|All) dependencies$/.test(t)) {
      section = t.includes("Direct") ? "direct" : "all";
      continue;
    }
    if (/^[├└]─ /.test(t)) {
      if (section === "direct") out.push(`+ ${t.slice(3)}`);
      continue;
    }
    const dep = DEPRECATED.exec(line);
    if (dep) {
      if (dep[1]) deprecated.push(dep[1]);
      else deprecated.push(...dep[2].split(/,\s*/));
      continue;
    }
    const op = POETRY_OP.exec(line);
    if (op) {
      const list = ops.get(op[1]) ?? [];
      list.push(`${op[2]} ${op[3]}`);
      ops.set(op[1], list);
      continue;
    }
    if (ALREADY.test(t)) {
      already++;
      continue;
    }
    if (INSTALL_KEEP.some((re) => re.test(t))) {
      out.push(t);
      continue;
    }
    if (INSTALL_WARN.test(t)) {
      const key = t.replace(/\d+/g, "#");
      warnings.set(key, warnings.has(key) ? warnings.get(key) : t);
    }
  }
  for (const [verb, list] of ops)
    out.push(`${verb.toLowerCase()} (${list.length}): ${listLine(list)}`);
  if (deprecated.length) out.push(`deprecated (${deprecated.length}): ${listLine(deprecated, 20)}`);
  if (warnings.size) out.push(...[...warnings.values()].slice(0, 10));
  if (already) out.push(`already satisfied: ${plural(already, "requirement")}`);
  // A failed install whose error no pattern names still shows how it ended.
  if (ctx.exit && !errors) out.push(...lines.filter((l) => l.trim()).slice(-10));
  return out.join("\n");
}

/** pnpm list / pnpm outdated: one line per package, no tree glyphs, no box drawing. */
export function pnpmListFilter(lines, ctx) {
  if (ctx.sub === "outdated") return outdatedFilter(lines);
  const out = [];
  /** @type {Map<string, string[]>} */
  const sections = new Map();
  let section = "";
  let nested = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t || /^Legend:/.test(t)) continue;
    const head = /^(dependencies|devDependencies|optionalDependencies|peerDependencies):$/.exec(t);
    if (head) {
      section = head[1];
      sections.set(section, sections.get(section) ?? []);
      continue;
    }
    // A top-level dependency has no glyph; everything drawn with one is nested under it.
    if (/^[│ ]*[├└]─[─┬]\s/.test(line)) {
      nested++;
      continue;
    }
    if (section && sections.has(section)) {
      sections.get(section)?.push(t.replace(/^(\S+) (\d\S*)$/, "$1@$2"));
      continue;
    }
    // The project header: `my-app@1.0.0 /abs/path (PRIVATE)` → `my-app@1.0.0 (PRIVATE)`.
    out.push(t.replace(/\s\/\S+/, ""));
  }
  for (const [name, list] of sections)
    out.push(`${name} (${list.length}): ${listLine(list, 80, " ")}`);
  if (nested) out.push(`(+${plural(nested, "nested dependency", "nested dependencies")})`);
  return out.join("\n");
}

/** pnpm outdated: `pkg current → latest`, from the box table or the plain one. */
function outdatedFilter(lines) {
  const rows = [];
  const boxed = lines.filter((l) => /^│/.test(l.trim()));
  if (boxed.length) {
    const cells = boxed.map((l) =>
      l
        .trim()
        .replace(/^│|│$/g, "")
        .split("│")
        .map((c) => c.trim()),
    );
    const [header, ...body] = cells;
    const at = (name) => header.findIndex((h) => h.toLowerCase().startsWith(name));
    const [p, c, l] = [at("package"), at("current"), at("latest")];
    for (const r of body) if (r[p]) rows.push(`${r[p]} ${r[c] ?? "?"} → ${r[l] ?? "?"}`);
  } else {
    const table = columns(lines.filter((l) => l.trim()));
    if (!table) return null;
    for (const r of table.rows)
      rows.push(`${r.Package ?? ""} ${r.Current ?? "?"} → ${r.Latest ?? "?"}`.trim());
  }
  return rows.length ? [`outdated (${rows.length}):`, ...rows].join("\n") : null;
}

// ── containers and clusters ─────────────────────────────────────────────────────────────

/** Pick columns from an aligned table; null when the header is not there. */
function pickColumns(lines, keep, render) {
  const table = columns(lines.filter((l) => l.trim()));
  if (!table) return null;
  const present = keep.filter((k) => table.cols.includes(k));
  if (!present.length) return null;
  return table.rows.map((r) => render(r, present)).join("\n");
}

/** docker ps: name, image, status, ports. docker images: repository:tag and size. */
export function dockerFilter(lines, ctx) {
  if (ctx.sub === "images") {
    return pickColumns(lines, ["REPOSITORY", "TAG", "SIZE"], (r) =>
      [`${r.REPOSITORY}:${r.TAG}`, r.SIZE].filter(Boolean).join("  "),
    );
  }
  return pickColumns(lines, ["NAMES", "IMAGE", "STATUS", "PORTS"], (r, cols) =>
    cols
      .map((c) => (c === "PORTS" ? compactPorts(r[c]) : r[c]))
      .filter(Boolean)
      .join("  "),
  );
}

/** `0.0.0.0:8080->80/tcp, :::8080->80/tcp` → `8080->80/tcp` (the IPv6 twin adds nothing). */
function compactPorts(ports = "") {
  const seen = new Set();
  for (const p of ports.split(/,\s*/)) {
    const m = /^(?:[\d.]+|\[?::\]?):(\d+(?:-\d+)?->\d+(?:-\d+)?\/\w+)$/.exec(p);
    seen.add(m ? m[1] : p);
  }
  return [...seen].filter(Boolean).join(",");
}

/** kubectl get: name, status, restarts (and ready); a long healthy list keeps a count. */
export function kubectlGetFilter(lines) {
  const blocks = [];
  let cur = [];
  for (const l of lines) {
    if (!l.trim()) {
      if (cur.length) blocks.push(cur);
      cur = [];
    } else cur.push(l);
  }
  if (cur.length) blocks.push(cur);
  const out = [];
  for (const block of blocks) {
    const table = columns(block);
    if (!table) return null;
    const focus = ["STATUS", "READY", "RESTARTS"].filter((c) => table.cols.includes(c));
    const wanted = ["NAMESPACE", "NAME", "READY", "STATUS", "RESTARTS"];
    const keep = focus.length
      ? table.cols.filter((c) => wanted.includes(c))
      : table.cols.filter((c) => c !== "AGE");
    const healthy = [];
    for (const r of table.rows) {
      const restarts = Number.parseInt(r.RESTARTS ?? "0", 10) || 0;
      const fine =
        focus.length &&
        /^(?:Running|Completed|Succeeded|Active|Bound|Ready)?$/.test(r.STATUS ?? "");
      const ready = !r.READY || !/^(\d+)\/(\d+)$/.test(r.READY) || readyOk(r.READY);
      const row = keep
        .map((c) => (c === "RESTARTS" ? r[c].replace(/\s*\(.*\)$/, "") : r[c]))
        .filter((v) => v !== undefined && v !== "")
        .join("  ");
      if (fine && ready && restarts === 0) healthy.push({ name: r.NAME, row });
      else out.push(row);
    }
    if (healthy.length > 20) {
      out.push(
        `healthy (${healthy.length}): ${listLine(
          healthy.map((h) => h.name),
          10,
          " ",
        )}`,
      );
    } else out.push(...healthy.map((h) => h.row));
  }
  return out.join("\n");
}

const readyOk = (ready) => {
  const [a, b] = ready.split("/").map(Number);
  return a === b;
};

/** helm list: name, namespace, revision, status, chart. */
export function helmListFilter(lines) {
  return pickColumns(
    lines,
    ["NAME", "NAMESPACE", "REVISION", "STATUS", "CHART", "APP VERSION"],
    (r, cols) =>
      cols
        .map((c) => r[c])
        .filter(Boolean)
        .join("  "),
  );
}

/** A log line's key for deduplication: timestamps, numbers and hex ids masked. */
const logKey = (l) =>
  l
    .replace(/\b\d{4}-\d{2}-\d{2}[T ][\d:.,]+(?:Z|[+-]\d{2}:?\d{2})?/g, "<ts>")
    .replace(/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, "<t>")
    .replace(/\b(?:0x)?[0-9a-f]{8,}\b/gi, "#")
    .replace(/\d+/g, "#");

/**
 * docker logs, docker compose logs, kubectl logs: repeated lines (equal once timestamps and
 * numbers are masked) become one `line  (×N)`, then the last `tail` lines are kept, with
 * earlier error lines kept too.
 * @param {string[]} lines @param {{tail?: number}} [o]
 */
export function logsFilter(lines, { tail = 80 } = {}) {
  // A repeated line is shown once, as its most recent instance, where that instance was:
  // in a log the latest state is the one that matters.
  /** @type {Map<string, {line: string, n: number, at: number}>} */
  const seen = new Map();
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const key = logKey(line);
    const hit = seen.get(key) ?? { line, n: 0, at: i };
    hit.line = line;
    hit.n++;
    hit.at = i;
    seen.set(key, hit);
  });
  const order = [...seen.values()].sort((a, b) => a.at - b.at);
  const render = (e) => (e.n > 1 ? `${e.line}  (×${e.n})` : e.line);
  if (order.length <= tail) return order.map(render).join("\n");
  const early = order.slice(0, -tail);
  const errors = early.filter((e) => ERRORISH.test(e.line)).slice(-20);
  return [
    `[… ${plural(early.length - errors.length, "earlier line")} omitted${errors.length ? `; ${plural(errors.length, "earlier error")} kept` : ""}]`,
    ...errors.map(render),
    ...order.slice(-tail).map(render),
  ].join("\n");
}

// ── terraform ───────────────────────────────────────────────────────────────────────────

const TF_HEADER =
  /^\s*# (\S+) (?:will be (created|updated in-place|destroyed|replaced|read during apply)|must be (replaced)|has (changed)|is tainted, so must be (replaced)|will be (moved|imported))/;
const TF_NOISE =
  /: Refreshing state\.\.\.|: Reading\.\.\.$|: Read complete after|^Acquiring state lock|^Releasing state lock|^Initializing |^─+$|^Terraform will perform the following actions:|^[+~-] (?:create|update in-place|destroy)$|^-\/\+ destroy and then create replacement$|^\+\/- create replacement and then destroy$|^<= read \(data resources\)$|^Saved the plan to:|^To perform exactly these actions/;
// Paragraphs Terraform prints on every plan, wrapped over several lines: dropped whole.
const TF_PARAGRAPH =
  /^(?:Terraform used the selected providers|Note: You didn't use the -out option)/;
const TF_SYMBOL = {
  created: "+",
  "updated in-place": "~",
  destroyed: "-",
  replaced: "-/+",
  changed: "~",
  "read during apply": "<=",
  moved: "~",
  imported: "+",
};

/**
 * terraform plan: one line per resource change, the changed attributes only (unchanged ones,
 * `(known after apply)` values and hidden-attribute notes go), the plan summary, and every
 * error and warning box.
 * @param {string[]} lines
 */
export function terraformFilter(lines) {
  const out = [];
  let refreshed = 0;
  let i = 0;
  let resources = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (/: Refreshing state\.\.\./.test(line)) {
      refreshed++;
      i++;
      continue;
    }
    if (/^[╷│╵]/.test(t)) {
      // An error or warning box: drop the frame, keep the words.
      const box = [];
      while (i < lines.length && /^[╷│╵]/.test(lines[i].trim())) {
        const inner = lines[i].trim().replace(/^[╷│╵]\s?/, "");
        if (inner) box.push(inner);
        i++;
      }
      out.push(...(box[0]?.startsWith("Warning") ? box.slice(0, 3) : box));
      continue;
    }
    const head = TF_HEADER.exec(line);
    if (head) {
      resources++;
      const action = head.slice(2).find(Boolean) ?? "changed";
      out.push(`${TF_SYMBOL[action] ?? "~"} ${head[1]} (${action})`);
      i++;
      // The resource block follows: `  ~ resource "type" "name" {` … its matching `}`.
      const open = /^\s*(?:[+~-]|-\/\+|\+\/-|<=)?\s*(?:resource|data) "[^"]*" "[^"]*" \{\s*$/;
      if (!open.test(lines[i] ?? "")) continue;
      i++;
      let depth = 1;
      const attrs = [];
      while (i < lines.length) {
        const s = lines[i].trim();
        i++;
        if (/^[}\])]/.test(s)) depth--;
        if (/[{[(]$/.test(s)) depth++;
        if (depth <= 0) break;
        if (/^(?:[+~-]|-\/\+|\+\/-)\s/.test(s) && !/\(known after apply\)$/.test(s))
          attrs.push(`    ${s.replace(/\s{2,}=\s/, " = ")}`);
      }
      const limit = action === "destroyed" ? 0 : 12;
      out.push(...attrs.slice(0, limit));
      if (attrs.length > limit && limit)
        out.push(`    … +${plural(attrs.length - limit, "attribute")}`);
      continue;
    }
    i++;
    if (TF_PARAGRAPH.test(t)) {
      while (i < lines.length && lines[i].trim()) i++;
      continue;
    }
    if (!t || TF_NOISE.test(t)) continue;
    out.push(line);
  }
  if (refreshed) out.unshift(`(refreshed ${plural(refreshed, "resource")})`);
  if (!resources && !out.some((l) => /^Plan:|^No changes\.|^Error/.test(l))) return null;
  return out.join("\n");
}

// ── files ───────────────────────────────────────────────────────────────────────────────

const LS_LONG =
  /^([dlcbps-])[rwxsStT-]{9}[.+@]?\s+\d+\s+\S+\s+\S+\s+(?:[\d,]+|\d+,\s*\d+)\s+(?:\w{3}\s+\d{1,2}|\d{1,2}\s+\w{3}|\d{4}-\d{2}-\d{2})\s+(?:\d{1,2}:\d{2}|\d{4}|\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s+[+-]\d{4})?)\s+(.+)$/;

/** File names of a section, grouped: directories first, then files (by extension when many). */
function renderEntries(entries) {
  const dirs = entries.filter((e) => e.dir).map((e) => `${e.name}/`);
  const files = entries.filter((e) => !e.dir).map((e) => e.name);
  const parts = [];
  if (dirs.length) parts.push(`dirs (${dirs.length}): ${listLine(dirs, 40, "  ")}`);
  if (files.length > 60) {
    /** @type {Map<string, number>} */
    const byExt = new Map();
    for (const f of files) {
      const ext = /\.[\w-]+$/.exec(f)?.[0] ?? "(no ext)";
      byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
    }
    const exts = [...byExt].sort((a, b) => b[1] - a[1]).map(([e, n]) => `*${e} ×${n}`);
    parts.push(
      `files (${files.length}): ${exts.join("  ")}; first: ${files.slice(0, 15).join("  ")}`,
    );
  } else if (files.length) parts.push(`files (${files.length}): ${files.join("  ")}`);
  return parts;
}

/** ls (plain, -l, -R): per directory, its subdirectories and files with counts. */
export function lsFilter(lines) {
  /** @type {{title: string|null, entries: {name: string, dir: boolean}[]}[]} */
  const sections = [{ title: null, entries: [] }];
  const errors = [];
  for (const line of lines) {
    if (!line.trim() || /^total \d+$/.test(line.trim())) continue;
    if (/^ls: /.test(line)) {
      errors.push(line);
      continue;
    }
    const title = /^(\S.*):$/.exec(line);
    if (title && !LS_LONG.test(line)) {
      sections.push({ title: title[1], entries: [] });
      continue;
    }
    const cur = sections[sections.length - 1];
    const long = LS_LONG.exec(line);
    if (long) {
      const name = long[2];
      if (name === "." || name === "..") continue;
      cur.entries.push({ name, dir: long[1] === "d" });
      continue;
    }
    for (const name of line.split(/\s{2,}|\t/).filter(Boolean)) {
      const dir = name.endsWith("/");
      cur.entries.push({ name: dir ? name.slice(0, -1) : name.replace(/[*=|@]$/, ""), dir });
    }
  }
  const out = [...errors];
  for (const s of sections) {
    if (!s.entries.length && !s.title) continue;
    if (s.title !== null) out.push(`${s.title}/`);
    const body = renderEntries(s.entries);
    out.push(...(s.title !== null ? body.map((b) => `  ${b}`) : body));
  }
  return out.join("\n");
}

/** find: the paths grouped by directory; permission errors counted. */
export function findFilter(lines) {
  const paths = [];
  const errors = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^find: /.test(line)) errors.push(line);
    else if (/^[^\s].*$/.test(line) && !/\s{2,}/.test(line)) paths.push(line);
    else return null; // -ls, -printf or anything not one path per line
  }
  const out = groupPaths(paths, { max: 60 });
  if (errors.length)
    out.push(
      ...errors.slice(0, 3),
      ...(errors.length > 3 ? [`(+${errors.length - 3} more find errors)`] : []),
    );
  return out.join("\n");
}

const TREE_LINE = /^((?:│ {3}| {4}|\| {3})*)(?:├── |└── |\|-- |`-- )(.*)$/u;

/** tree: two spaces a level instead of box glyphs; a directory with many files keeps 8. */
export function treeFilter(lines) {
  /** @typedef {{name: string, children: TNode[]}} TNode */
  /** @type {TNode} */
  const root = { name: "", children: [] };
  /** @type {TNode[]} */
  const stack = [root];
  const out = [];
  let summary = "";
  let any = false;
  for (const line of lines) {
    const m = TREE_LINE.exec(line);
    if (m) {
      const depth = [...m[1]].length / 4 + 1;
      while (stack.length > depth) stack.pop();
      /** @type {TNode} */
      const node = { name: m[2], children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
      any = true;
      continue;
    }
    if (/^\d+ director(?:y|ies)(?:, \d+ files?)?$/.test(line.trim())) summary = line.trim();
    else if (line.trim() && !any) out.push(line.trim());
  }
  if (!any) return null;
  /** @param {TNode} node @param {number} level */
  const walk = (node, level) => {
    const pad = "  ".repeat(level);
    let leaves = 0;
    let hidden = 0;
    for (const c of node.children) {
      if (c.children.length || c.name.endsWith("/")) {
        out.push(`${pad}${c.name.replace(/\/$/, "")}/`);
        walk(c, level + 1);
      } else if (++leaves <= 8) out.push(`${pad}${c.name}`);
      else hidden++;
    }
    if (hidden) out.push(`${pad}… +${plural(hidden, "file")}`);
  };
  walk(root, 0);
  if (summary) out.push(summary);
  return out.join("\n");
}

const GREP_NUMBERED = /^((?:[A-Za-z]:)?[^:\n]+?):(\d+)[:-](.*)$/;
const GREP_PATHED = /^((?:[A-Za-z]:)?[\w./@+~-][^:\s]*):(.*)$/;

/**
 * grep / rg: matches grouped by file with a count each, long lines cut, at most 15 lines a
 * file and 200 in all. Handles `path:line:text`, `path:text`, rg's heading layout, `-l` and
 * `-c`; output of one file with no path prefix keeps its lines, cut.
 * @param {string[]} lines @param {{argv: string[]}} ctx
 */
export function grepFilter(lines, ctx) {
  const max = 200;
  const perFile = 10;
  const body = lines.filter((l) => l.trim() && l !== "--");
  if (!body.length) return "";
  const flags = ctx.argv.slice(1).filter((a) => a.startsWith("-"));
  if (flags.some((f) => /^-[a-zA-Z]*l|^--files-with-matches$|^--files$/.test(f)))
    return groupPaths(body, { max: 60 }).join("\n");
  /** @type {Map<string, string[]>} */
  const files = new Map();
  let heading = null;
  let matched = 0;
  for (const line of body) {
    const n = GREP_NUMBERED.exec(line);
    const p = n ? null : GREP_PATHED.exec(line);
    if (n && looksLikePath(n[1])) {
      add(files, n[1], `${n[2]}: ${n[3].trim()}`);
      matched++;
    } else if (heading && /^\d+[:-]/.test(line)) {
      add(files, heading, line.replace(/^(\d+)[:-]/, "$1: ").trim());
      matched++;
    } else if (p && looksLikePath(p[1]) && !/^\d+$/.test(p[1])) {
      add(files, p[1], p[2].trim());
      matched++;
    } else if (looksLikePath(line) && !line.includes(" ")) {
      heading = line;
    } else {
      add(files, "", line);
      matched++;
    }
  }
  const out = [];
  let shown = 0;
  for (const [file, hits] of files) {
    const counts = hits.every((h) => /^\d+$/.test(h)); // -c: path:count
    if (counts) {
      out.push(`${file}: ${hits[0]}`);
      continue;
    }
    if (file) out.push(`${file} (${hits.length})`);
    const room = Math.max(0, Math.min(perFile, max - shown));
    for (const h of hits.slice(0, room)) out.push(`${file ? "  " : ""}${clipLine(h, 120)}`);
    shown += Math.min(hits.length, room);
    if (hits.length > room)
      out.push(`${file ? "  " : ""}… +${plural(hits.length - room, "more match", "more matches")}`);
  }
  const named = [...files.keys()].filter(Boolean).length;
  if (named > 1 || matched > perFile)
    out.push(
      `${plural(matched, "match", "matches")}${named ? ` in ${plural(named, "file")}` : ""}`,
    );
  return out.join("\n");
}

const looksLikePath = (s) =>
  /^(?:[A-Za-z]:)?[\w./@+~-]+$/.test(s) && (/[/\\]/.test(s) || /\.[A-Za-z]\w{0,6}$/.test(s));

/** @param {Map<string, string[]>} m @param {string} k @param {string} v */
function add(m, k, v) {
  const list = m.get(k) ?? [];
  list.push(v);
  m.set(k, list);
}

/** wc: padding gone; a long list keeps the 25 largest and the total. */
export function wcFilter(lines) {
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = /^\s*(\d+)(?:\s+(\d+))?(?:\s+(\d+))?(?:\s+(.*))?$/.exec(line);
    if (!m) return null;
    rows.push({ nums: [m[1], m[2], m[3]].filter(Boolean), name: m[4] ?? "" });
  }
  const total = rows.find((r) => r.name === "total");
  let list = rows.filter((r) => r !== total);
  let cut = 0;
  if (list.length > 40) {
    cut = list.length - 25;
    list = [...list].sort((a, b) => Number(b.nums[0]) - Number(a.nums[0])).slice(0, 25);
  }
  const fmt = (r) => `${r.nums.join(" ")}${r.name ? ` ${r.name}` : ""}`;
  return [
    ...list.map(fmt),
    ...(cut ? [`… +${plural(cut, "smaller file")}`] : []),
    ...(total ? [fmt(total)] : []),
  ].join("\n");
}

/**
 * cat / head / tail: the text as printed while it fits `maxLines`; past that the first and
 * last lines, so a log's ending is never lost. Works on the raw text, not cleaned lines:
 * file contents are passed through byte for byte.
 * @param {string} raw @param {{maxLines?: number}} [o]
 */
export function catFilter(raw, { maxLines = 400 } = {}) {
  const lines = raw.split("\n");
  if (lines.length <= maxLines) return raw;
  return headTail(lines, Math.floor(maxLines * 0.6), Math.floor(maxLines * 0.25)).join("\n");
}

// ── network and data ────────────────────────────────────────────────────────────────────

/** Drop null, empty strings, empty arrays and empty objects, recursively. */
export function dropEmpty(v) {
  if (Array.isArray(v)) return v.map(dropEmpty).filter((x) => !isEmpty(x));
  if (v && typeof v === "object") {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const y = dropEmpty(x);
      if (!isEmpty(y)) out[k] = y;
    }
    return out;
  }
  return v;
}

const isEmpty = (x) =>
  x === null ||
  x === "" ||
  (Array.isArray(x) && !x.length) ||
  (x && typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length);

/** The parsed value when the text is one JSON document, else undefined. */
export function wholeJson(text) {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/**
 * curl: the body only. The progress meter, `-v` connection chatter and response headers go;
 * the status line stays, and a JSON body is pruned structurally.
 * @param {string[]} lines
 */
export function curlFilter(lines) {
  const out = [];
  let status = "";
  let inHeaders = false;
  const body = [];
  for (const line of lines) {
    if (/^\s*% Total\s+% Received/.test(line) || /^\s+Dload\s+Upload/.test(line)) continue;
    if (/^\s*\d{1,3}\s+[\d.]+[kMG]?\s+\d{1,3}\s+[\d.]+[kMG]?\s+\d+\s+\d+\s/.test(line)) continue;
    if (/^[*{}] /.test(line) || /^> /.test(line) || line === ">" || line === "<") continue;
    const v = /^< (HTTP\/[\d.]+ \d{3}.*)$/.exec(line);
    if (v) {
      status = v[1];
      continue;
    }
    if (/^< /.test(line)) continue;
    if (/^HTTP\/[\d.]+ \d{3}/.test(line) && !body.length) {
      status = line;
      inHeaders = true;
      continue;
    }
    if (inHeaders) {
      if (!line.trim()) inHeaders = false;
      continue;
    }
    if (/^curl: \(\d+\)/.test(line)) {
      out.push(line);
      continue;
    }
    body.push(line);
  }
  if (status) out.unshift(status);
  const text = body.join("\n");
  const json = wholeJson(text);
  out.push(json === undefined ? text : JSON.stringify(pruneJson(json)));
  return out.join("\n").trim();
}

/**
 * psql: rows without the table decoration — the header, `|`-separated trimmed cells, the
 * row count; `\x` expanded records become `col: value` lines.
 * @param {string[]} lines
 */
export function psqlFilter(lines) {
  const out = [];
  let tabular = false;
  for (const line of lines) {
    if (/^-+(?:\+-+)+$|^-+$/.test(line.trim())) {
      tabular = true;
      continue;
    }
    const record = /^-\[ RECORD (\d+) \]-*(?:\+-*)?$/.exec(line.trim());
    if (record) {
      out.push(`-- record ${record[1]}`);
      continue;
    }
    if (/^\(\d+ rows?\)$/.test(line.trim())) {
      out.push(line.trim());
      continue;
    }
    if (line.includes("|")) {
      const cells = line.split("|").map((c) => c.trim());
      // Expanded display: `name | value` with the name padded.
      if (!tabular && cells.length === 2 && out.some((l) => l.startsWith("-- record")))
        out.push(`${cells[0]}: ${cells[1]}`);
      else out.push(cells.join("|"));
      continue;
    }
    if (line.trim()) out.push(line.trim());
  }
  return out.join("\n");
}

/** aws: a JSON reply with its empty values dropped and the rest pruned structurally. */
export function awsFilter(_lines, ctx) {
  const json = wholeJson(ctx.raw);
  if (json === undefined) return null;
  return JSON.stringify(pruneJson(dropEmpty(json)));
}

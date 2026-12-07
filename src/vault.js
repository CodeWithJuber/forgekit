// The vault — the mechanical side of a self-organising second brain: a folder of markdown notes
// (inbox/, notes/, people/, projects/, sources/, daily/ and an index.md) that a model files and
// links, and that code checks, searches and resurfaces. Everything here is local and offline: no
// note leaves the machine. The model's side (filing, writing, linking with reasons, answering
// only from notes) is the second-brain skill. The snapshot `diff` compares against lives in the
// vault's state folder (BRAND.dir), and the folder layout is named after the command line that
// ships this module (BRAND.cli).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { BRAND, commandLine } from "./brand.js";

export const FOLDERS = ["inbox", "notes", "people", "projects", "sources", "daily"];
export const INDEX_MAX_LINES = 200;
export const ORPHAN_DAYS = 180;
const DAY = 86400000;

/** What each kind of note must hold: any one of the names in each group. */
export const REQUIRED = {
  notes: [["title"], ["summary"], ["source", "link", "url"], ["date"]],
  sources: [["title"], ["author"], ["date"], ["link", "url", "source"], ["points", "key points"]],
  people: [
    ["title", "name"],
    ["how we met", "met"],
    ["promises", "promised", "commitments"],
  ],
  projects: [["title"], ["goal"], ["status"], ["decisions"], ["next step", "next"]],
};

const STOP = new Set(
  "the and for with that this from have has had are was were will would should could about into over under than then them they their there what when where which while who whom why how not but all any can our your you his her its out use used using also just very more most some such only own same too one two get got make made".split(
    " ",
  ),
);

// The field labels every note repeats (summary, source, status…) say nothing about its topic.
const LABELS = new Set(
  "summary source sources link links title date author status goal decisions decision next step points key promises promised met note notes".split(
    " ",
  ),
);

/** Lowercase topic words of three or more letters: no URLs, stop words or field labels. */
export function terms(text) {
  return (
    String(text)
      .replace(/https?:\/\/\S+/g, " ")
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g) ?? []
  ).filter((w) => !STOP.has(w) && !LABELS.has(w));
}

/** Markdown notes and every other file (attachments) under `root`; no symlinks, no dot paths. */
function walk(root) {
  const out = [];
  const all = [];
  const stack = [root];
  while (stack.length) {
    const dir = /** @type {string} */ (stack.pop());
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        all.push(p);
        if (e.name.endsWith(".md")) out.push(p);
      }
    }
  }
  return { md: out.sort(), all };
}

/**
 * Blank HTML comments and fenced code (keeping line breaks) in one linear pass, so their
 * contents are not read as links and line numbers stay true. An unterminated block runs to the end.
 */
export function blankExamples(text) {
  const blank = (x) => x.replace(/[^\n]/g, " ");
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text.indexOf("<!--", i);
    const f = text.slice(i).search(/^```/m);
    const fence = f < 0 ? -1 : i + f;
    if (c < 0 && fence < 0) {
      out += text.slice(i);
      break;
    }
    if (fence < 0 || (c >= 0 && c < fence)) {
      const end = text.indexOf("-->", c + 4);
      const stop = end < 0 ? text.length : end + 3;
      out += text.slice(i, c) + blank(text.slice(c, stop));
      i = stop;
    } else {
      const close = text.slice(fence + 3).search(/^```/m);
      const stop =
        close < 0 ? text.length : text.indexOf("\n", fence + 3 + close) + 1 || text.length;
      out += text.slice(i, fence) + blank(text.slice(fence, stop));
      i = stop;
    }
  }
  return out;
}

const unquote = (v) =>
  String(v)
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2");

/**
 * Front matter between --- fences and the body after it. Reads the YAML that notes use:
 * `key: value`, an inline list `key: [a, b]`, and a block list (`key:` then `- item` lines), as
 * Obsidian writes `tags` and `aliases`. Lists come back as arrays; everything else as a string.
 * @returns {{fm: Record<string, any>, body: string}}
 */
export function frontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  /** @type {Record<string, any>} */
  const fm = {};
  let list = null;
  if (m)
    for (const line of m[1].split(/\r?\n/)) {
      const item = line.match(/^\s+-\s+(.*)$|^-\s+(.*)$/);
      if (item && list) {
        fm[list].push(unquote(item[1] ?? item[2]));
        continue;
      }
      const kv = line.match(/^([A-Za-z][\w -]*):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].trim().toLowerCase();
      const v = kv[2].trim();
      if (v === "") {
        fm[key] = [];
        list = key;
      } else if (/^\[.*\]$/.test(v)) {
        fm[key] = v.slice(1, -1).split(",").map(unquote).filter(Boolean);
        list = null;
      } else {
        fm[key] = unquote(v);
        list = null;
      }
    }
  // An empty list key with no items is an empty value, not a list.
  for (const [k, v] of Object.entries(fm)) if (Array.isArray(v) && !v.length) fm[k] = "";
  return { fm, body: m ? text.slice(m[0].length) : text };
}

/** Front matter values as a list: a YAML list, or a comma-separated string. */
const listOf = (v) =>
  Array.isArray(v)
    ? v.map(String)
    : String(v ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);

/**
 * Whether a folder is an Obsidian vault, and the template folder its settings name (links in
 * templates are placeholders, not links).
 * @param {string} root
 */
export function obsidian(root) {
  const conf = join(root, ".obsidian");
  if (!existsSync(conf)) return null;
  let templates = null;
  for (const f of ["templates.json", "core-plugins-migration.json"]) {
    try {
      const j = JSON.parse(readFileSync(join(conf, f), "utf8"));
      if (typeof j.folder === "string" && j.folder.trim()) templates = j.folder.trim();
    } catch {}
  }
  return { templates };
}

/** Does the note state `name`, as front matter, a heading with content, or a `Name:` line? */
function has(note, name) {
  if (name === "title") return Boolean(note.title);
  if (note.fm[name]) return true;
  const n = name.replace(/ /g, "[ _-]");
  const label = new RegExp(
    `^\\s*(?:[-*]\\s+)?(?:\\*\\*)?${n}s?\\b[^\\n:]*:(?:\\*\\*)?\\s*\\S`,
    "im",
  );
  if (label.test(note.body)) return true;
  const heading = new RegExp(`^#{2,6}\\s+${n}s?\\b[^\\n]*\\n+(?!#)\\s*\\S`, "im");
  return heading.test(note.body);
}

// Bounded so a long line full of brackets stays linear: link text up to 300 characters, targets
// up to 500.
const LINK =
  /\[\[([^\]|#\n]{1,300})(?:#[^\]|\n]{0,300})?(?:\|[^\]\n]{0,300})?\]\]|\[[^\]\n]{0,300}\]\(([^)\s]{1,500})\)/g;

/**
 * Load every note: kind (its top folder), title, date, links, terms.
 * @param {string} dir
 */
export function load(dir) {
  // Absolute, so links resolved from a note compare equal to the walked file paths.
  const root = resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`not a folder: ${root}`);
  const { md: files, all } = walk(root);
  const allFiles = new Set(all);
  const baseNames = new Set(all.map((f) => basename(f).toLowerCase()));
  const notes = files.map((file) => {
    const text = readFileSync(file, "utf8");
    const { fm, body } = frontMatter(text);
    const rel = relative(root, file).split(sep).join("/");
    const kind = rel.includes("/") ? rel.split("/")[0] : "root";
    const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const date = /^\d{4}-\d{2}-\d{2}/.test(String(fm.date ?? ""))
      ? Date.parse(fm.date.slice(0, 10))
      : statSync(file).mtimeMs;
    /** @type {{target: string, wiki: boolean, line: number, to?: string|null, file?: boolean, outside?: boolean}[]} */
    const links = [];
    // Line numbers count from the top of the file, front matter included.
    const head = text.slice(0, text.length - body.length).split("\n").length - 1;
    // Links in HTML comments and fenced code are examples, not links: blank them, keep lines.
    const live = blankExamples(body);
    for (const m of live.matchAll(LINK)) {
      const target = (m[1] ?? m[2] ?? "").trim();
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
      links.push({
        target,
        wiki: Boolean(m[1]),
        line: head + live.slice(0, m.index).split("\n").length,
      });
    }
    return {
      file,
      rel,
      kind,
      name: basename(file, ".md"),
      title: (typeof fm.title === "string" && fm.title) || heading || "",
      aliases: listOf(fm.aliases ?? fm.alias),
      tags: listOf(fm.tags ?? fm.tag).map((t) => t.replace(/^#/, "")),
      fm,
      body,
      text,
      date,
      links,
      terms: terms(`${typeof fm.title === "string" ? fm.title : ""} ${body}`),
      termSet: new Set(),
    };
  });
  for (const n of notes) n.termSet = new Set(n.terms);
  const byName = new Map();
  for (const n of notes) {
    const k = n.name.toLowerCase();
    if (!byName.has(k)) byName.set(k, n);
  }
  for (const n of notes)
    for (const a of n.aliases) {
      const k = a.toLowerCase();
      if (!byName.has(k)) byName.set(k, n);
    }
  const byPath = new Map(
    notes.map((n) => [n.rel.split(sep).join("/").toLowerCase().replace(/\.md$/, ""), n]),
  );
  const byFile = new Map(notes.map((n) => [n.file, n]));
  const inside = (p) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
  // Resolve each link: wiki links by vault path, then by file name; markdown links by path from
  // the note. A link to an attachment (an image, a PDF, a folder) that exists is fine; one that
  // leaves the vault is not followed.
  for (const n of notes)
    for (const l of n.links) {
      let hit;
      if (l.wiki) {
        const key = l.target.replace(/\\/g, "/").toLowerCase().replace(/\.md$/, "");
        hit = byPath.get(key) ?? byName.get(key.split("/").pop());
        if (!hit && /\.[a-z0-9]{1,8}$/i.test(key)) l.file = baseNames.has(basename(key));
      } else {
        let target = null;
        try {
          target = decodeURIComponent(l.target.split("#")[0]);
        } catch {
          target = null;
        }
        if (target) {
          const p = resolve(dirname(n.file), target);
          if (!inside(p)) l.outside = true;
          else {
            hit = byFile.get(p);
            if (!hit) l.file = allFiles.has(p) || (existsSync(p) && statSync(p).isDirectory());
          }
        }
      }
      l.to = hit?.rel ?? null;
    }
  return notes;
}

const titleKey = (t) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Create the folders and index.md. Nothing that exists is touched.
 * @param {string} root
 */
export function init(root) {
  const made = [];
  for (const f of FOLDERS) {
    const p = join(root, f);
    if (!existsSync(p)) {
      mkdirSync(p, { recursive: true });
      made.push(`${f}/`);
    }
  }
  const index = join(root, "index.md");
  if (!existsSync(index)) {
    writeFileSync(
      index,
      "# Index\n\nOne line per topic, linked to its notes. Keep this under 200 lines.\n\n" +
        "<!-- - Topic: [[first note]], [[second note]] -->\n",
      { flag: "wx" },
    );
    made.push("index.md");
  }
  return { root, made };
}

/**
 * The monthly clean-up as checks. Errors: broken links, notes missing their parts. Warnings:
 * fewer than two links, orphans older than six months, duplicate titles, an index over 200
 * lines. Notes: inbox items waiting, UNVERIFIED claims, notes the index cannot reach.
 * @param {string} root
 * @param {{now?: number}} [o]
 */
export function check(root, o = {}) {
  const now = o.now ?? Date.now();
  const obs = obsidian(resolve(root));
  // A free-form Obsidian vault is not held to the inbox/notes/… layout: only a vault that has
  // this layout's folders gets the parts, link-count, orphan and index rules.
  const layout = FOLDERS.every((f) => existsSync(join(resolve(root), f)));
  const strict = !obs || layout;
  // Note paths use "/" on every OS, and the folder setting may be written either way.
  const templatesDir = obs?.templates
    ? `${obs.templates.replace(/\\/g, "/").replace(/\/+$/, "")}/`
    : null;
  const notes = load(root).filter((n) => !(templatesDir && n.rel.startsWith(templatesDir)));
  const out = [];
  const add = (level, rule, message, where = {}) => out.push({ level, rule, message, ...where });
  const inbound = new Map();
  for (const n of notes)
    for (const l of n.links) if (l.to) inbound.set(l.to, (inbound.get(l.to) ?? 0) + 1);
  for (const n of notes) {
    for (const l of n.links)
      if (!l.to && !l.file)
        add(
          "error",
          "broken-link",
          `links to ${l.wiki ? `[[${l.target}]]` : l.target}, ${l.outside ? "which is outside the vault" : "which does not exist"}`,
          { file: n.rel, line: l.line },
        );
    const need = strict ? REQUIRED[n.kind] : null;
    if (need) {
      const missing = need.filter((group) => !group.some((g) => has(n, g))).map((g) => g[0]);
      if (missing.length)
        add("error", "missing-parts", `missing: ${missing.join(", ")}`, { file: n.rel });
    }
    if (
      strict &&
      (n.kind === "notes" || n.kind === "sources") &&
      new Set(n.links.filter((l) => l.to).map((l) => l.to)).size < 2
    )
      add("warn", "few-links", "fewer than 2 links to other notes: it will be hard to find again", {
        file: n.rel,
      });
    if (
      strict &&
      ["notes", "sources", "people", "projects"].includes(n.kind) &&
      !inbound.get(n.rel) &&
      now - n.date > ORPHAN_DAYS * DAY
    )
      add("warn", "orphan", `nothing links here and it is over ${ORPHAN_DAYS} days old`, {
        file: n.rel,
      });
  }
  const seen = new Map();
  for (const n of notes.filter((x) => x.title && x.kind !== "daily")) {
    const k = titleKey(n.title);
    if (seen.has(k))
      add("warn", "duplicate", `same title as ${seen.get(k)}: merge them`, { file: n.rel });
    else seen.set(k, n.rel);
  }
  if (!strict) {
    const lonely = notes.filter((n) => !inbound.get(n.rel) && !n.links.some((l) => l.to)).length;
    if (lonely) add("info", "unlinked", `${lonely} note(s) with no links in or out`);
  }
  const index = notes.find((n) => n.rel === "index.md");
  if (!index) {
    if (strict) add("warn", "index", "no index.md at the root");
  } else {
    const lines = index.text.split("\n").length;
    if (lines > INDEX_MAX_LINES)
      add("warn", "index", `index.md has ${lines} lines; keep it under ${INDEX_MAX_LINES}`, {
        file: "index.md",
      });
    // What the index reaches by following links.
    const byRel = new Map(notes.map((n) => [n.rel, n]));
    const reached = new Set(["index.md"]);
    const queue = ["index.md"];
    while (queue.length) {
      const n = byRel.get(/** @type {string} */ (queue.shift()));
      for (const l of n?.links ?? [])
        if (l.to && !reached.has(l.to)) {
          reached.add(l.to);
          queue.push(l.to);
        }
    }
    const unreached = notes.filter(
      (n) => ["notes", "sources", "projects"].includes(n.kind) && !reached.has(n.rel),
    );
    if (unreached.length)
      add("info", "unindexed", `${unreached.length} note(s) the index cannot reach by links`);
  }
  const inbox = notes.filter((n) => n.kind === "inbox").length;
  if (inbox) add("info", "inbox", `${inbox} item(s) waiting in inbox/`);
  const unverified = notes.reduce((a, n) => a + (n.text.match(/\bUNVERIFIED\b/g)?.length ?? 0), 0);
  if (unverified) add("info", "unverified", `${unverified} claim(s) marked UNVERIFIED`);
  const order = { error: 0, warn: 1, info: 2 };
  out.sort(
    (a, b) =>
      order[a.level] - order[b.level] || String(a.file ?? "").localeCompare(String(b.file ?? "")),
  );
  const count = (l) => out.filter((f) => f.level === l).length;
  return {
    root,
    mode: obs ? (layout ? `obsidian+${BRAND.cli}` : "obsidian") : BRAND.cli,
    notes: notes.length,
    findings: out,
    summary: { error: count("error"), warn: count("warn"), info: count("info") },
    ok: count("error") === 0,
  };
}

/** Inverse document frequency of each term across the notes. */
function idf(notes) {
  const df = new Map();
  for (const n of notes) for (const t of new Set(n.terms)) df.set(t, (df.get(t) ?? 0) + 1);
  return (t) => Math.log((notes.length + 1) / ((df.get(t) ?? 0) + 0.5));
}

/**
 * The notes that answer a question, best first, each with the lines that match. Nothing is
 * summarised or invented: the caller answers from these quotes or says the notes do not cover it.
 * @param {string} question
 * @param {string} root
 * @param {{limit?: number}} [o]
 */
export function ask(question, root, o = {}) {
  const notes = load(root).filter((n) => n.kind !== "daily" && n.rel !== "index.md");
  const q = [...new Set(terms(question))];
  if (!q.length) throw new Error("the question has no words to search for");
  const w = idf(notes);
  return notes
    .map((n) => {
      const tf = new Map();
      for (const t of n.terms) tf.set(t, (tf.get(t) ?? 0) + 1);
      const score = q.reduce(
        (a, t) => a + (tf.has(t) ? (1 + Math.log(/** @type {number} */ (tf.get(t)))) * w(t) : 0),
        0,
      );
      const quotes = n.text
        .split("\n")
        .map((text, i) => ({
          line: i + 1,
          text: text.trim(),
          hits: q.filter((t) => text.toLowerCase().includes(t)).length,
        }))
        .filter((l) => l.hits && l.text)
        .sort((a, b) => b.hits - a.hits || a.line - b.line)
        .slice(0, 3)
        .map(({ line, text }) => ({ line, text: text.slice(0, 240) }));
      return {
        file: n.rel,
        title: n.title || n.name,
        score: Math.round(score * 100) / 100,
        quotes,
      };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, o.limit ?? 5);
}

/** Two notes linked either way. */
const linked = (a, b) => a.links.some((l) => l.to === b.rel) || b.links.some((l) => l.to === a.rel);

/** The strongest pair of notes that share rare terms but do not link each other. */
function connection(from, all, w) {
  let best = null;
  for (const a of from)
    for (const b of all) {
      if (
        a === b ||
        linked(a, b) ||
        a.kind === "daily" ||
        b.kind === "daily" ||
        b.rel === "index.md"
      )
        continue;
      const shared = [...a.termSet].filter((t) => b.termSet.has(t));
      const score = shared.reduce((s, t) => s + w(t), 0);
      if (score > 0 && (!best || score > best.score))
        best = {
          a: a.rel,
          b: b.rel,
          score: Math.round(score * 100) / 100,
          shared: shared.sort((x, y) => w(y) - w(x)).slice(0, 5),
        };
    }
  return best;
}

/**
 * One old note that connects to what you are working on now: notes from the last week (or a
 * topic) against notes older than `minAgeDays`, scored by shared rare terms, skipping notes
 * already linked to the recent ones.
 * @param {string} root
 * @param {{topic?: string, now?: number, minAgeDays?: number}} [o]
 */
export function resurface(root, o = {}) {
  const now = o.now ?? Date.now();
  const notes = load(root).filter((n) =>
    ["notes", "sources", "people", "projects"].includes(n.kind),
  );
  const w = idf(notes);
  const recent = notes.filter((n) => now - n.date <= 7 * DAY);
  const focus = o.topic
    ? [...new Set(terms(o.topic))]
    : [...new Set(recent.flatMap((n) => n.terms))];
  const old = notes.filter(
    (n) => now - n.date > (o.minAgeDays ?? 30) * DAY && !recent.some((r) => linked(r, n)),
  );
  let best = null;
  for (const n of old) {
    const shared = focus.filter((t) => n.termSet.has(t));
    const score = shared.reduce((s, t) => s + w(t), 0);
    if (score > 0 && (!best || score > best.score))
      best = {
        file: n.rel,
        title: n.title || n.name,
        date: new Date(n.date).toISOString().slice(0, 10),
        score: Math.round(score * 100) / 100,
        shared: shared.sort((x, y) => w(y) - w(x)).slice(0, 5),
      };
  }
  return best;
}

/**
 * The facts for a daily or weekly digest: what was filed, open promises, one connection you did
 * not make; the week adds recurring terms and UNVERIFIED lines to check. `write` saves it to
 * daily/<date>.md or daily/<date>-weekly.md, never over an existing file.
 * @param {"daily"|"weekly"} kind
 * @param {string} root
 * @param {{date?: string, write?: boolean}} [o]
 */
export function digest(kind, root, o = {}) {
  if (kind !== "daily" && kind !== "weekly") throw new Error("digest is daily or weekly");
  const day = o.date ?? new Date().toISOString().slice(0, 10);
  const t = Date.parse(day);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    Number.isNaN(t) ||
    new Date(t).toISOString().slice(0, 10) !== day
  )
    throw new Error(`not a date: ${day} (use YYYY-MM-DD)`);
  const end = Date.parse(day) + DAY;
  const start = kind === "daily" ? end - DAY : end - 7 * DAY;
  const all = load(root);
  const w = idf(all);
  const filed = all.filter(
    (n) =>
      ["notes", "sources", "people", "projects"].includes(n.kind) &&
      n.date >= start &&
      n.date < end,
  );
  const promises = all
    .filter((n) => n.kind === "people" || n.kind === "projects")
    .flatMap((n) =>
      n.text
        .split("\n")
        .map((text, i) => ({ file: n.rel, line: i + 1, text: text.trim() }))
        .filter(
          (l) => /^[-*]\s+\[ \]/.test(l.text) || /\bI(?:'ll| will| promised)\b/i.test(l.text),
        ),
    );
  const out = {
    kind,
    date: day,
    filed: filed.map((n) => ({ file: n.rel, title: n.title || n.name })),
    promises,
    // Nothing filed: look for a connection among the 20 newest notes, not every pair.
    connection: connection(
      filed.length ? filed : [...all].sort((a, b) => b.date - a.date).slice(0, 20),
      all,
      w,
    ),
  };
  if (kind === "weekly") {
    const counts = new Map();
    for (const n of filed)
      for (const t of new Set(n.terms)) counts.set(t, (counts.get(t) ?? 0) + 1);
    out.recurring = [...counts]
      .filter(([, c]) => c >= 3)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([t]) => t);
    out.toCheck = filed.flatMap((n) =>
      n.text
        .split("\n")
        .map((text, i) => ({ file: n.rel, line: i + 1, text: text.trim() }))
        .filter((l) => /\bUNVERIFIED\b/.test(l.text)),
    );
  }
  if (o.write) {
    const file = join(root, "daily", `${day}${kind === "weekly" ? "-weekly" : ""}.md`);
    const lines = [
      `# ${kind === "weekly" ? "Week to" : "Day"} ${day}`,
      "",
      "## Filed",
      ...(out.filed.length
        ? out.filed.map((f) => `- [[${basename(f.file, ".md")}]]`)
        : ["- nothing new"]),
      "",
      "## Open promises",
      ...(promises.length
        ? promises.map((p) => `- ${p.text.replace(/^[-*]\s+(\[ \]\s*)?/, "")} (${p.file})`)
        : ["- none"]),
      "",
      "## A connection",
      out.connection
        ? `- [[${basename(out.connection.a, ".md")}]] and [[${basename(out.connection.b, ".md")}]] share: ${out.connection.shared.join(", ")}`
        : "- none found",
      "",
    ];
    if (kind === "weekly")
      lines.push(
        "## Kept coming back",
        `- ${out.recurring?.join(", ") || "nothing yet"}`,
        "",
        "## To check (UNVERIFIED)",
        ...(out.toCheck?.length ? out.toCheck.map((l) => `- ${l.text} (${l.file})`) : ["- none"]),
        "",
      );
    mkdirSync(dirname(file), { recursive: true });
    out.file = relative(root, file).split(sep).join("/");
    out.written = !existsSync(file);
    if (out.written) writeFileSync(file, lines.join("\n"), { flag: "wx" });
  }
  return out;
}

// ── What changed in the notes: a word-level diff ────────────────────────────

const SNAPSHOT = join(BRAND.dir, "vault-snapshot.json");
const MAX_SNAPSHOT = 50_000_000;

/** Longest common subsequence pairs of two token lists (bounded, so a huge pair is refused). */
function lcs(a, b) {
  if (a.length * b.length > 4_000_000) return null;
  const w = b.length + 1;
  const dp = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i * w + j] =
        a[i] === b[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * A word-level diff in git's `--word-diff=plain` form: `[-removed-]` and `{+added+}` around the
 * words that changed, the rest as it was. Texts too large to compare word by word are shown
 * whole as removed and added.
 */
export function wordDiff(before, after) {
  const a = String(before).split(/(\s+)/);
  const b = String(after).split(/(\s+)/);
  const pairs = lcs(a, b);
  if (!pairs) return `[-${before}-]{+${after}+}`;
  let out = "";
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length]]) {
    const del = a.slice(i, pi).join("");
    const ins = b.slice(j, pj).join("");
    if (del.trim()) out += `[-${del}-]`;
    else out += del;
    if (ins.trim()) out += `{+${ins}+}`;
    else if (!del) out += ins;
    if (pi < a.length) out += a[pi];
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}

/** The changed stretches of two texts, line by line, each with its word-level diff. */
export function hunks(before, after) {
  const a = String(before).split("\n");
  const b = String(after).split("\n");
  const pairs = lcs(a, b);
  if (!pairs) return [{ line: 1, words: wordDiff(before, after) }];
  const out = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length]]) {
    if (pi > i || pj > j)
      out.push({
        line: j + 1,
        words: wordDiff(a.slice(i, pi).join("\n"), b.slice(j, pj).join("\n")),
      });
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}

const markdownFiles = (root) => walk(root).md.map((f) => relative(root, f).split(sep).join("/"));

/**
 * Save the notes as they are now, so `diff` can show what an agent changes next. The snapshot
 * lives in the vault's state folder (BRAND.dir), which the vault's own checks skip.
 * @param {string} dir
 */
export function snapshot(dir) {
  const root = resolve(dir);
  const notes = {};
  let size = 0;
  for (const rel of markdownFiles(root)) {
    const text = readFileSync(join(root, rel), "utf8");
    size += text.length;
    if (size > MAX_SNAPSHOT)
      throw new Error("the vault is over 50 MB of notes; use git and --since instead");
    notes[rel] = text;
  }
  mkdirSync(join(root, BRAND.dir), { recursive: true });
  writeFileSync(join(root, SNAPSHOT), JSON.stringify({ at: new Date().toISOString(), notes }));
  return { root, notes: Object.keys(notes).length, file: join(root, SNAPSHOT) };
}

/**
 * What changed in the notes since the snapshot, or (with `since`, or when there is no snapshot and
 * the vault is in a git repository) since a git revision.
 * @param {string} dir
 * @param {{since?: string}} [o]
 * @returns {{root: string, mode: string, since: string, changed: {file: string, status: string, words?: string, hunks?: {line: number, words: string}[]}[]}}
 */
export function diff(dir, { since } = {}) {
  const root = resolve(dir);
  const snap = join(root, SNAPSHOT);
  const git = (args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64e6,
    });
  let inRepo = false;
  try {
    git(["rev-parse", "--show-toplevel"]);
    inRepo = true;
  } catch {}
  if (since !== undefined || (!existsSync(snap) && inRepo)) {
    const ref = since ?? "HEAD";
    if (!inRepo) throw new Error("--since needs the vault to be in a git repository");
    if (!/^[\w./~^@{}-]+$/.test(ref) || ref.startsWith("-"))
      throw new Error(`not a git revision: ${ref}`);
    /** @type {{file: string, status: string, words?: string, hunks?: {line: number, words: string}[]}[]} */
    const changed = [];
    // --relative: git names each path from the vault folder itself, so no absolute path is
    // compared (macOS reports /private/var for /var, Windows a short 8.3 name for a long one).
    // -z: names come NUL-separated and unquoted, so a note named in Arabic or with an accent
    // is not C-quoted ("\330\…") and still ends in .md.
    const status = git([
      "diff",
      "--name-status",
      "--no-renames",
      "--relative",
      "-z",
      ref,
      "--",
      ".",
    ]).split("\0");
    for (let i = 0; i + 1 < status.length; i += 2) {
      const code = status[i];
      const path = status[i + 1];
      if (!path?.endsWith(".md")) continue;
      const rel = path.split(sep).join("/");
      if (rel.startsWith("..") || rel.split("/").some((p) => p.startsWith("."))) continue;
      const words = git(["diff", "--word-diff=plain", "--no-color", "--unified=1", ref, "--", rel])
        .split("\n")
        .filter((l) => !/^(?:diff --git|index |--- |\+\+\+ |new file|deleted file)/.test(l))
        .join("\n")
        .trim();
      changed.push({
        file: rel,
        status: code === "A" ? "added" : code === "D" ? "removed" : "changed",
        words,
      });
    }
    for (const rel of git(["ls-files", "-z", "--others", "--exclude-standard", "--", "."]).split(
      "\0",
    ))
      if (rel.endsWith(".md") && !rel.split("/").some((p) => p.startsWith(".")))
        changed.push({
          file: rel,
          status: "added",
          words: `{+${readFileSync(join(root, rel), "utf8")}+}`,
        });
    return { root, mode: "git", since: ref, changed };
  }
  if (!existsSync(snap))
    throw new Error(
      `no snapshot yet: run ${commandLine("vault")} diff --snapshot before the agent works`,
    );
  const before = JSON.parse(readFileSync(snap, "utf8"));
  const now = new Set(markdownFiles(root));
  /** @type {{file: string, status: string, words?: string, hunks?: {line: number, words: string}[]}[]} */
  const changed = [];
  for (const rel of [...new Set([...Object.keys(before.notes), ...now])].sort()) {
    const old = before.notes[rel];
    const cur = now.has(rel) ? readFileSync(join(root, rel), "utf8") : undefined;
    if (old === cur) continue;
    if (old === undefined)
      changed.push({ file: rel, status: "added", hunks: [{ line: 1, words: `{+${cur}+}` }] });
    else if (cur === undefined) changed.push({ file: rel, status: "removed", hunks: [] });
    else changed.push({ file: rel, status: "changed", hunks: hunks(old, cur) });
  }
  return { root, mode: "snapshot", since: before.at, changed };
}

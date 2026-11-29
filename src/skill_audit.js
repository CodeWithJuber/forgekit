// forge skill-audit — what each skill costs to carry, and where that cost can come down. A host
// keeps every skill's name + description in context on every turn (the always-on routing
// cost), reads a skill's body when it triggers, and opens the other files in the folder only
// on demand. After "SkillReducer: Optimizing LLM Agent Skills for Token Efficiency" (2026), with
// rules of its own, each deterministic:
//   1. Measure: tokens ≈ ceil(UTF-8 bytes / 4) for the routing line (always on), the body (per
//      trigger) and each other file in the folder (on demand); the body split into sections.
//   2. Route well: a description over 1,024 characters (hosts cut or refuse it), under 40 (too
//      vague to route on), or with no "Use when / for / to" cue.
//   3. Say it once: a paragraph (≥ 40 words) repeated inside one skill keeps one copy; one that
//      several skills share (MinHash Jaccard ≥ 0.8) moves to one shared reference behind a
//      pointer; a sentence found word for word in ≥ 3 skills is boilerplate.
//   4. Disclose progressively: a body over the budget (2,500 tokens) moves its largest sections
//      to references/<slug>.md behind one-line pointers, largest first, until it fits.
//   5. Keep routes apart: two descriptions at MinHash Jaccard ≥ 0.6 make the host guess.
// Savings never overlap: removals apply in the order above, and the split sizes each section
// after them. Advisory only: this module reads skill folders and writes nothing.
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { jaccard, SKETCH_K, sketch } from "./ledger.js";

/**
 * @typedef {{bodyBudget: number, descriptionMax: number, descriptionMin: number,
 *   duplicate: number, minWords: number, boilerplateSkills: number,
 *   boilerplateMinWords: number, ambiguous: number, minMoveTokens: number}} AuditOptions
 */

/** @type {Readonly<AuditOptions>} */
export const SKILL_AUDIT_DEFAULTS = Object.freeze({
  bodyBudget: 2500, // tokens a body may cost per trigger before a split is proposed
  descriptionMax: 1024, // characters; hosts cut or refuse a longer description
  descriptionMin: 40, // characters; a shorter one is too vague to route on
  duplicate: 0.8, // MinHash Jaccard at or above which two paragraphs are the same text
  minWords: 40, // a shorter paragraph is never called a duplicate
  boilerplateSkills: 3, // a sentence found in this many skills is boilerplate
  boilerplateMinWords: 6, // shorter sentences ("Run the tests.") are not counted
  ambiguous: 0.6, // MinHash Jaccard at or above which two descriptions route alike
  minMoveTokens: 100, // a smaller section is not worth its own reference file
});

/** Tokens a text costs in context: ceil(UTF-8 bytes / 4). */
export const estimateTokens = (text) =>
  Math.ceil(Buffer.byteLength(String(text ?? ""), "utf8") / 4);

/** The one line that replaces moved text: what it held and where it went. */
export const pointerLine = (label, file) => `${label ? `${label}: ` : ""}see ${file}`;

/** What a host lists for a skill on every turn. */
const routingLine = (name, description) => `${name}: ${description}`;

// A "when to use it" cue the host can match a request against.
const CUE =
  /\b(?:use|used|invoke|trigger(?:s|ed)?|apply|call|load)\b(?:\s+(?:it|this skill|this|the skill|only)){0,2}\s+(?:when|whenever|for|to|before|after|during|if|on)\b|\bwhen(?:ever)?\s+(?:the\s+|a\s+)?(?:user|you)\b/i;

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const wordsOf = (s) => String(s).match(WORD) ?? [];
const sum = (xs) => xs.reduce((a, x) => a + x, 0);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const round2 = (x) => Math.round(x * 100) / 100;
/** A file-name slug, cut at a word boundary. */
const slugify = (s, max = 32) => {
  const full = String(s)
    .normalize("NFKD")
    .replace(/[\p{M}'’]+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  if (full.length <= max) return full;
  const at = full.slice(0, max + 1).lastIndexOf("-");
  return at > 0 ? full.slice(0, at) : full.slice(0, max);
};
const excerpt = (text, max = 72) => {
  const flat = String(text)
    .replace(/^[\s#>*+-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};
const uniqueFile = (base, used) => {
  let file = `${base}.md`;
  for (let n = 2; used.has(file); n++) file = `${base}-${n}.md`;
  used.add(file);
  return file;
};

// ── SKILL.md ─────────────────────────────────────────────────────────────────────────

const FRONT = /^---[ \t]*\n(?:([\s\S]*?)\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const KEY = /^([A-Za-z_][\w.-]*)[ \t]*:(?:[ \t]+(.*))?$/;
const BLOCK = /^([>|])[+-]?\d*$/;
const NESTED = /^\s+(?:-\s|[\w.-]+\s*:(?:\s|$))/;

/** One frontmatter value from its first line and its indented continuation lines. */
function scalar(raw, cont) {
  const block = BLOCK.exec(raw);
  if (block) {
    const indent = Math.min(
      ...cont.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length),
    );
    const lines = cont.map((l) => (Number.isFinite(indent) ? l.slice(indent) : l));
    if (block[1] === "|") return lines.join("\n").trim();
    // Folded: lines join with a space, a blank line is a line break.
    let text = "";
    for (const l of lines)
      text = !l.trim()
        ? `${text}\n`
        : text && !text.endsWith("\n")
          ? `${text} ${l.trim()}`
          : text + l.trim();
    return text.trim();
  }
  if (!raw && cont.length && NESTED.test(cont[0])) return cont.join("\n");
  const text = [raw, ...cont.map((l) => l.trim())].filter(Boolean).join(" ");
  const q = text[0];
  if ((q === '"' || q === "'") && text.length > 1 && text.endsWith(q)) {
    const inner = text.slice(1, -1);
    return q === "'"
      ? inner.replaceAll("''", "'")
      : inner.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
  }
  return text;
}

/**
 * Split a SKILL.md into its frontmatter fields and its body. Reads the YAML a skill header
 * uses: `key: value`, quoted values, folded and literal block scalars (`>-`, `|`) and plain
 * values continued on indented lines; a nested map is kept as its raw text.
 * @param {string} text
 * @returns {{meta: Record<string, string>, body: string}}
 */
export function parseSkillFile(text) {
  const raw = String(text ?? "");
  // A leading byte-order mark (U+FEFF) is not part of the frontmatter fence.
  const src = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n?/g, "\n");
  const m = FRONT.exec(src);
  if (!m) return { meta: {}, body: src };
  /** @type {Record<string, string>} */
  const meta = {};
  const lines = (m[1] ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const kv = KEY.exec(lines[i]);
    if (!kv) continue;
    const cont = [];
    while (i + 1 < lines.length && (!lines[i + 1].trim() || /^[ \t]/.test(lines[i + 1])))
      cont.push(lines[++i]);
    while (cont.length && !cont[cont.length - 1].trim()) cont.pop();
    meta[kv[1]] = scalar((kv[2] ?? "").trim(), cont);
  }
  return { meta, body: src.slice(m[0].length) };
}

// ── discovery ────────────────────────────────────────────────────────────────────────

/**
 * @typedef {{path: string, bytes: number, tokens: number}} SkillFile
 * @typedef {{name: string, dir: string, description: string, body: string, files: SkillFile[],
 *   copies?: string[]}} Skill
 */

const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);
const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|tgz|xz|7z|jar|woff2?|ttf|otf|eot|mp[34]|wav|ogg|mov|webm|wasm|so|dylib|dll|exe|bin|pyc)$/i;
const MAX_FILES = 500;
const MAX_DEPTH = 6;

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** A binary file is not read as text, so it costs no context tokens. */
function looksBinary(path) {
  if (BINARY_EXT.test(path)) return true;
  let fd;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(4096);
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).includes(0);
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Every file in a skill folder but SKILL.md: what the host opens only on demand. */
function folderFiles(dir) {
  /** @type {SkillFile[]} */
  const out = [];
  const walk = (d, depth) => {
    let names;
    try {
      names = readdirSync(d).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (out.length >= MAX_FILES) return;
      const p = join(d, name);
      let st;
      try {
        st = lstatSync(p);
        // A linked file counts; a linked folder is not followed (no cycles).
        if (st.isSymbolicLink()) st = statSync(p);
        if (st.isDirectory() && lstatSync(p).isSymbolicLink()) continue;
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name) && depth < MAX_DEPTH) walk(p, depth + 1);
        continue;
      }
      if (!st.isFile() || (d === dir && name === "SKILL.md")) continue;
      out.push({
        path: relative(dir, p).split(sep).join("/"),
        bytes: st.size,
        tokens: looksBinary(p) ? 0 : Math.ceil(st.size / 4),
      });
    }
  };
  walk(dir, 0);
  return out;
}

/** Skill folders under one root, by name; a root that holds a SKILL.md is one skill itself. */
function skillFolders(root) {
  if (!isDir(root)) return [];
  if (isFile(join(root, "SKILL.md"))) return [root];
  let names = [];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  return names.map((n) => join(root, n)).filter((p) => isDir(p) && isFile(join(p, "SKILL.md")));
}

/**
 * Every `<dir>/<name>/SKILL.md` under the given directories, in order. A skill reached twice
 * (the same real folder through a symlink, or the same name with an identical SKILL.md, as an
 * install leaves) is listed once, with the other places in `copies`: the audit measures the
 * skill, not each install of it.
 * @param {string[]} dirs
 * @returns {Skill[]}
 */
export function discoverSkills(dirs) {
  /** @type {Skill[]} */
  const skills = [];
  const byReal = new Map();
  const byText = new Map();
  for (const d of dirs ?? []) {
    for (const dir of skillFolders(resolve(String(d)))) {
      let real;
      let text;
      try {
        real = realpathSync(dir);
        text = readFileSync(join(dir, "SKILL.md"), "utf8");
      } catch {
        continue;
      }
      const seen = byReal.get(real);
      if (seen) {
        if (seen.dir !== dir && !seen.copies.includes(dir)) seen.copies.push(dir);
        continue;
      }
      const { meta, body } = parseSkillFile(text);
      const name = String(meta.name || basename(dir)).trim();
      const key = `${name}\0${text}`;
      const copy = byText.get(key);
      if (copy) {
        copy.copies.push(dir);
        byReal.set(real, copy);
        continue;
      }
      const skill = {
        name,
        dir,
        description: String(meta.description ?? "").trim(),
        body,
        files: folderFiles(dir),
        copies: [],
      };
      byReal.set(real, skill);
      byText.set(key, skill);
      skills.push(skill);
    }
  }
  return skills;
}

// ── measuring one skill ──────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** Each body line with what it is: inside a code fence, a heading, or text. */
function scanLines(body) {
  let fence = "";
  return body.split("\n").map((line) => {
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = "";
      return { line, code: true, heading: null };
    }
    if (f) {
      fence = f[1];
      return { line, code: true, heading: null };
    }
    const h = HEADING.exec(line);
    return { line, code: false, heading: h?.[2] ? { level: h[1].length, text: h[2] } : null };
  });
}

/**
 * The body's movable units. It splits at the shallowest heading level; a lone top heading is
 * the title, so the split goes one level down and the title stays with the intro. Everything
 * before the first split heading is the intro, which holds the core steps and never moves.
 */
function sectionsOf(scanned) {
  const levels = scanned.flatMap((l) => (l.heading ? [l.heading.level] : []));
  const top = Math.min(...levels);
  const below = levels.filter((v) => v > top);
  const at =
    levels.filter((v) => v === top).length === 1 && below.length ? Math.min(...below) : top;
  const titleAt = at === top ? -1 : scanned.findIndex((l) => l.heading?.level === top);
  const starts = scanned.flatMap((l, i) =>
    l.heading && l.heading.level <= at && i !== titleAt ? [i] : [],
  );
  const cuts = starts[0] === 0 ? starts : [0, ...starts];
  return cuts
    .map((start, k) => {
      const end = cuts[k + 1] ?? scanned.length;
      const intro = start !== starts[0] && k === 0;
      const text = scanned
        .slice(start, end)
        .map((l) => l.line)
        .join("\n");
      const h = scanned[start].heading;
      return {
        heading: intro
          ? titleAt >= 0 && titleAt < end
            ? scanned[titleAt].heading.text
            : "(intro)"
          : h.text,
        level: intro ? 0 : h.level,
        intro,
        start,
        end,
        text,
        tokens: estimateTokens(text),
      };
    })
    .filter((s) => s.text.trim());
}

/** Runs of text lines between blank lines and headings; a fenced block stays one paragraph. */
function paragraphsOf(scanned, sections) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const text = cur.lines.join("\n");
    out.push({
      text,
      code: cur.code,
      section: Math.max(
        0,
        sections.findIndex((s) => cur.start >= s.start && cur.start < s.end),
      ),
      tokens: estimateTokens(text),
      words: wordsOf(text).length,
    });
    cur = null;
  };
  for (const [i, l] of scanned.entries()) {
    if (l.heading || (!l.code && !l.line.trim())) {
      flush();
      continue;
    }
    if (!cur) cur = { start: i, lines: [], code: false };
    cur.lines.push(l.line);
    cur.code ||= l.code;
  }
  flush();
  return out;
}

/** Sentences of a prose paragraph; each list item starts a new one. */
function sentencesOf(text) {
  const items = [];
  for (const line of text.split("\n")) {
    if (LIST.test(line) || !items.length) items.push(line.replace(LIST, "").trim());
    else items[items.length - 1] += ` ${line.trim()}`;
  }
  return items
    .flatMap((it) => it.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter(Boolean);
}

function measure(skill) {
  const name = String(skill?.name ?? "");
  const description = String(skill?.description ?? "").trim();
  const body = String(skill?.body ?? "").replace(/\r\n?/g, "\n");
  const scanned = scanLines(body);
  const sections = sectionsOf(scanned);
  const files = (skill?.files ?? []).map((f) => ({ path: f.path, tokens: f.tokens ?? 0 }));
  return {
    name,
    dir: String(skill?.dir ?? ""),
    copies: [...(skill?.copies ?? [])],
    description,
    descriptionChars: [...description].length,
    descriptionTokens: estimateTokens(description),
    alwaysOnTokens: estimateTokens(routingLine(name, description)),
    bodyTokens: estimateTokens(body),
    referenceTokens: sum(files.map((f) => f.tokens)),
    sections,
    paragraphs: paragraphsOf(scanned, sections),
    files,
  };
}

// ── near-duplicates ──────────────────────────────────────────────────────────────────

/**
 * Every pair (i < j) whose MinHash Jaccard is at or above the threshold. Banding keeps this
 * fast and stays exact: two sketches at ≥ t disagree on at most m = ⌊k(1−t)⌋ of their k
 * lanes; with r lanes per band and ⌊k/r⌋ > m bands, at least one band agrees whole, so the
 * pair is always a candidate. Candidates are then checked against the full sketch.
 */
function similarPairs(sketches, threshold) {
  const k = SKETCH_K;
  const misses = Math.floor(k * (1 - threshold) + 1e-9);
  const out = [];
  const check = (i, j) => {
    const similarity = jaccard(sketches[i], sketches[j]);
    if (similarity >= threshold) out.push({ i, j, similarity });
  };
  if (misses >= k) {
    for (let i = 0; i < sketches.length; i++)
      for (let j = i + 1; j < sketches.length; j++) check(i, j);
    return out;
  }
  let rows = k;
  while (Math.floor(k / rows) <= misses) rows--;
  const buckets = new Map();
  sketches.forEach((s, i) => {
    for (let b = 0; b + rows <= k; b += rows) {
      const key = `${b}:${s.slice(b, b + rows).join(",")}`;
      const list = buckets.get(key);
      if (list) list.push(i);
      else buckets.set(key, [i]);
    }
  });
  const seen = new Set();
  for (const list of buckets.values())
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++) {
        const id = `${list[x]},${list[y]}`;
        if (seen.has(id)) continue;
        seen.add(id);
        check(list[x], list[y]);
      }
  return out.sort((p, q) => p.i - q.i || p.j - q.j);
}

/** Connected groups (size ≥ 2) of the pair graph, members in index order. */
function groupsOf(n, pairs) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (const { i, j } of pairs) {
    const a = find(i);
    const b = find(j);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  }
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

// ── proposals ────────────────────────────────────────────────────────────────────────

const fmt = (x) => Math.round(x).toLocaleString("en-US");
const andList = (xs) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

// What a section's heading says it is. Reference material (examples, background, API) is what
// progressive disclosure defers; core steps are what the body is for, so they move last.
const REFERENCE_HEADING =
  /\b(?:examples?|samples?|references?|appendix|background|philosophy|rationale|relationship|history|faq|troubleshoot\w*|cheat ?sheets?|templates?|glossary|notes?|details?|api|schema|methodology|deep dive|advanced|internals|why)\b/i;
const CORE_HEADING =
  /^\s*(?:step|phase|stage)\b|^\s*\d+[.):]|\b(?:workflow|procedure|protocol|process|checklist|quick ?start|usage|how to|when to use|rules?|instructions?|guardrails?)\b/i;
const INDEX_HEADING = /\b(?:references?|files|resources|assets|scripts)\b/i;

/** 0 reference material, 1 neutral, 2 core steps or the index of the folder's own files. */
function tierOf(sec, text, files) {
  const indexes = INDEX_HEADING.test(sec.heading) && files.some((f) => text.includes(f.path));
  if (indexes || CORE_HEADING.test(sec.heading)) return 2;
  return REFERENCE_HEADING.test(sec.heading) ? 0 : 1;
}

/**
 * Move sections (sized after the removals) to references/ until the body fits: reference
 * material first, core steps last, the largest first within each.
 */
function planSplit(m, removals, body, o) {
  const less = new Map();
  for (const r of removals) less.set(r.section, (less.get(r.section) ?? 0) + r.saving);
  const used = new Set(m.files.map((f) => f.path));
  const candidates = m.sections
    .map((sec, i) => ({
      sec,
      i,
      size: sec.tokens - (less.get(i) ?? 0),
      tier: tierOf(sec, sec.text, m.files),
    }))
    .filter((c) => !c.sec.intro)
    .sort((a, b) => a.tier - b.tier || b.size - a.size || a.i - b.i);
  const moves = [];
  for (const c of candidates) {
    if (body <= o.bodyBudget) break;
    if (c.size < o.minMoveTokens) continue;
    const file = uniqueFile(`references/${slugify(c.sec.heading) || `section-${c.i}`}`, used);
    const pointerTokens = estimateTokens(pointerLine(c.sec.heading, file));
    moves.push({ heading: c.sec.heading, file, tokens: c.size, pointerTokens });
    body -= c.size - pointerTokens;
  }
  return { moves, body };
}

function planSkill(m, removals, extra, o) {
  const flags = [];
  const flag = (kind, saves, savingTokens, detail, more = {}) =>
    flags.push({ kind, saves, savingTokens, detail, ...more });

  // 2. route well
  if (!m.description)
    flag("description-too-short", "routing", 0, "no description: the host has nothing to route on");
  else {
    if (m.descriptionChars > o.descriptionMax) {
      const cut = [...m.description].slice(0, o.descriptionMax).join("");
      const saving = m.alwaysOnTokens - estimateTokens(routingLine(m.name, cut));
      flag(
        "description-too-long",
        "always-on",
        saving,
        `description is ${fmt(m.descriptionChars)} characters, over the ${fmt(o.descriptionMax)} hosts accept: keep what it does and when to use it (~${fmt(saving)} tokens a turn)`,
      );
    }
    if (m.descriptionChars < o.descriptionMin)
      flag(
        "description-too-short",
        "routing",
        0,
        `description is ${m.descriptionChars} characters, too vague to route on: say what it does and when to use it`,
      );
    if (!CUE.test(m.description))
      flag(
        "description-no-cue",
        "routing",
        0,
        'description never says when to use it: add a "Use when …" clause the host can match',
      );
  }
  flags.push(...extra);

  // 3. say it once
  const repeats = removals.filter((r) => r.kind === "repeat");
  if (repeats.length)
    flag(
      "repeated-paragraph",
      "per-trigger",
      sum(repeats.map((r) => r.saving)),
      `${repeats.length} paragraph${repeats.length > 1 ? "s" : ""} repeated in this skill ("${repeats[0].excerpt}"): keep one copy`,
    );
  for (const r of removals.filter((x) => x.kind === "duplicate"))
    flag(
      "duplicate-across-skills",
      "per-trigger",
      r.saving,
      `shares a paragraph (~${fmt(r.tokens)} tokens) with ${andList(r.with)} ("${r.excerpt}"): move it to one shared reference, ${r.file}, behind a one-line pointer`,
      { with: r.with, file: r.file, tokens: r.tokens, pointerTokens: r.pointerTokens },
    );
  const boiler = removals.filter((r) => r.kind === "boilerplate");
  if (boiler.length)
    flag(
      "boilerplate",
      "per-trigger",
      sum(boiler.map((r) => r.saving)),
      `${boiler.length} sentence${boiler.length > 1 ? "s" : ""} found word for word in ${o.boilerplateSkills} or more skills ("${excerpt(boiler[0].sentence, 60)}"): drop ${boiler.length > 1 ? "them" : "it"} or state ${boiler.length > 1 ? "them" : "it"} once in shared guidance`,
      { sentences: boiler.map((r) => r.sentence) },
    );

  // 4. disclose progressively
  let projected = m.bodyTokens - sum(removals.map((r) => r.saving));
  if (m.bodyTokens > o.bodyBudget) {
    const over = `body is ~${fmt(m.bodyTokens)} tokens, over the ${fmt(o.bodyBudget)} budget`;
    const { moves, body } = planSplit(m, removals, projected, o);
    const saving = sum(moves.map((x) => x.tokens - x.pointerTokens));
    const named = moves.slice(0, 3).map((x) => `"${excerpt(x.heading, 48)}" (~${fmt(x.tokens)})`);
    const what =
      moves.length > 3
        ? `${named.join(", ")} and ${moves.length - 3} more sections to references/`
        : `${andList(named)} to ${andList(moves.map((x) => x.file))}`;
    const detail =
      projected <= o.bodyBudget
        ? `${over}: the removals above bring it to ~${fmt(projected)}, no split needed`
        : !moves.length
          ? `${over} with no section worth moving: put the core steps first and the reference material under its own headings`
          : `${over}: move ${what} behind one-line pointers (~${fmt(saving)} tokens a trigger)${body > o.bodyBudget ? `; still ~${fmt(body - o.bodyBudget)} over` : ""}`;
    flag("body-over-budget", "per-trigger", saving, detail, { moves });
    projected -= saving;
  }

  return {
    name: m.name,
    dir: m.dir,
    copies: m.copies,
    descriptionChars: m.descriptionChars,
    descriptionTokens: m.descriptionTokens,
    alwaysOnTokens: m.alwaysOnTokens,
    bodyTokens: m.bodyTokens,
    projectedBodyTokens: projected,
    referenceTokens: m.referenceTokens,
    sections: m.sections.map((s) => ({ heading: s.heading, level: s.level, tokens: s.tokens })),
    files: m.files,
    flags,
  };
}

function options(opts = {}) {
  const o = { ...SKILL_AUDIT_DEFAULTS };
  for (const [k, v] of Object.entries(opts ?? {})) {
    if (v === undefined || !(k in o)) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`skill audit: ${k} must be a number ≥ 0`);
    o[k] = n;
  }
  return o;
}

/**
 * Audit a set of skills: per-skill cost and flags, the cross-skill duplicates, the routing
 * ambiguities, the boilerplate, every proposal ranked by saving, and the totals. Pure.
 * @param {Skill[]} skills
 * @param {Partial<AuditOptions>} [opts]
 */
export function auditSkills(skills, opts = {}) {
  const o = options(opts);
  const ms = (skills ?? []).map(measure);
  const removals = ms.map(() => []);
  const removed = ms.map(() => new Set());
  const extra = ms.map(() => []);

  // 3a. paragraphs: repeats inside a skill, near-duplicates across skills
  const items = [];
  ms.forEach((m, s) => {
    m.paragraphs.forEach((p, idx) => {
      if (p.words >= o.minWords) items.push({ s, idx, sk: sketch(p.text) });
    });
  });
  const pairs = similarPairs(
    items.map((x) => x.sk),
    o.duplicate,
  );
  const duplicates = [];
  const shared = new Set();
  for (const group of groupsOf(items.length, pairs)) {
    const bySkill = new Map();
    for (const g of group) {
      const it = items[g];
      if (bySkill.has(it.s)) bySkill.get(it.s).push(it);
      else bySkill.set(it.s, [it]);
    }
    for (const [s, list] of bySkill)
      for (const it of list.slice(1)) {
        const p = ms[s].paragraphs[it.idx];
        removals[s].push({
          kind: "repeat",
          section: p.section,
          saving: p.tokens,
          excerpt: excerpt(p.text, 60),
        });
        removed[s].add(it.idx);
      }
    if (bySkill.size < 2) continue;
    const firsts = [...bySkill.values()].map((l) => l[0]);
    const lead = ms[firsts[0].s].paragraphs[firsts[0].idx];
    const label = wordsOf(lead.text).slice(0, 6).join(" ");
    const file = uniqueFile(`../shared/${slugify(label) || "shared"}`, shared);
    const pointerTokens = estimateTokens(pointerLine(label, file));
    for (let x = 0; x < firsts.length; x++)
      for (let y = x + 1; y < firsts.length; y++) {
        const [pa, pb] = [firsts[x], firsts[y]].map((it) => ms[it.s].paragraphs[it.idx]);
        duplicates.push({
          a: ms[firsts[x].s].name,
          b: ms[firsts[y].s].name,
          tokens: Math.min(pa.tokens, pb.tokens),
          similarity: round2(jaccard(firsts[x].sk, firsts[y].sk)),
          excerpt: excerpt(pa.text),
          file,
        });
      }
    for (const it of firsts) {
      const p = ms[it.s].paragraphs[it.idx];
      removals[it.s].push({
        kind: "duplicate",
        section: p.section,
        saving: Math.max(0, p.tokens - pointerTokens),
        tokens: p.tokens,
        pointerTokens,
        file,
        with: firsts.filter((f) => f.s !== it.s).map((f) => ms[f.s].name),
        excerpt: excerpt(p.text, 60),
      });
      removed[it.s].add(it.idx);
    }
  }

  // 3b. boilerplate: the same sentence in many skills, outside what already moved
  const sentences = new Map();
  ms.forEach((m, s) => {
    m.paragraphs.forEach((p, idx) => {
      if (p.code || removed[s].has(idx)) return;
      for (const text of sentencesOf(p.text)) {
        if (wordsOf(text).length < o.boilerplateMinWords) continue;
        const key = text.toLowerCase().replace(/\s+/g, " ");
        let e = sentences.get(key);
        if (!e) sentences.set(key, (e = { text, tokens: estimateTokens(text), hits: new Map() }));
        if (!e.hits.has(s)) e.hits.set(s, p.section);
      }
    });
  });
  const boilerplate = [];
  for (const e of sentences.values()) {
    if (e.hits.size < o.boilerplateSkills) continue;
    boilerplate.push({
      sentence: e.text,
      tokens: e.tokens,
      skills: [...e.hits.keys()].map((s) => ms[s].name),
    });
    for (const [s, section] of e.hits)
      removals[s].push({ kind: "boilerplate", section, saving: e.tokens, sentence: e.text });
  }

  // 5. keep routes apart
  const ambiguous = similarPairs(
    ms.map((m) => sketch(m.description)),
    o.ambiguous,
  ).map(({ i, j, similarity }) => {
    const sim = round2(similarity);
    const merged = Math.min(ms[i].alwaysOnTokens, ms[j].alwaysOnTokens);
    for (const [self, other] of [
      [i, j],
      [j, i],
    ])
      extra[self].push({
        kind: "ambiguous-description",
        saves: "routing",
        savingTokens: 0,
        detail: `description routes like ${ms[other].name}'s (similarity ${sim}): say what sets each apart, or merge them (saves ~${fmt(merged)} tokens a turn)`,
        with: ms[other].name,
        similarity: sim,
      });
    return { a: ms[i].name, b: ms[j].name, similarity: sim };
  });

  const reports = ms.map((m, s) => planSkill(m, removals[s], extra[s], o));
  const n = reports.length;
  const alwaysOn = sum(reports.map((r) => r.alwaysOnTokens));
  const alwaysOnSaving = sum(
    reports.flatMap((r) =>
      r.flags.filter((f) => f.saves === "always-on").map((f) => f.savingTokens),
    ),
  );
  const bodyTokens = sum(reports.map((r) => r.bodyTokens));
  const perTriggerSaving = sum(reports.map((r) => r.bodyTokens - r.projectedBodyTokens));
  const proposals = reports
    .flatMap((r) =>
      r.flags
        .filter((f) => f.savingTokens > 0)
        .map((f) => ({
          skill: r.name,
          kind: f.kind,
          saves: f.saves,
          savingTokens: f.savingTokens,
          detail: f.detail,
        })),
    )
    .sort(
      (a, b) => b.savingTokens - a.savingTokens || cmp(a.skill, b.skill) || cmp(a.kind, b.kind),
    );

  return {
    options: { bodyBudget: o.bodyBudget },
    skills: reports,
    duplicates,
    ambiguous,
    boilerplate,
    proposals,
    totals: {
      skills: n,
      alwaysOn,
      projectedAlwaysOn: alwaysOn - alwaysOnSaving,
      alwaysOnSaving,
      bodyTokens,
      avgBodyTokens: n ? Math.round(bodyTokens / n) : 0,
      projectedAvgBodyTokens: n ? Math.round((bodyTokens - perTriggerSaving) / n) : 0,
      perTriggerSaving,
      referenceTokens: sum(reports.map((r) => r.referenceTokens)),
      overBudget: reports.filter((r) => r.bodyTokens > o.bodyBudget).length,
    },
  };
}

/**
 * Measure one skill on its own: its cost, its sections and the flags it earns without other
 * skills to compare against (no cross-skill duplicates, ambiguity or boilerplate).
 * @param {Skill} skill
 * @param {Partial<AuditOptions>} [opts]
 */
export function measureSkill(skill, opts = {}) {
  return auditSkills([skill], opts).skills[0];
}

// Instruction files a host puts in context at the start of every session, beside the skills'
// routing lines: the rest of the standing cost of a turn. Project paths are relative to the
// repo, home paths to the user's home. Claude Code follows `@path` imports (up to 5 deep) and
// loads every `.claude/rules/**/*.md` without a `paths:` scope; Cursor loads `.cursor/rules`
// files marked `alwaysApply: true`.
const STANDING_HOSTS = [
  {
    host: "Claude Code",
    project: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"],
    home: [".claude/CLAUDE.md"],
    rules: ".claude/rules",
    imports: true,
  },
  { host: "Codex", project: ["AGENTS.md"], home: [".codex/AGENTS.md"] },
  { host: "Gemini CLI", project: ["GEMINI.md"], home: [".gemini/GEMINI.md"] },
  { host: "Copilot", project: [".github/copilot-instructions.md"] },
  { host: "Cursor", cursorRules: ".cursor/rules" },
];

const readText = (path) => {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
};

/** `@path` imports in a Claude Code memory file, outside code blocks and code spans. */
function importsOf(text, dir, home) {
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return [...prose.matchAll(/(?:^|\s)@((?:~\/|\.{1,2}\/|\/)?[\w.\-/]+\.\w+)/g)].map(([, p]) =>
    p.startsWith("~/") ? join(home, p.slice(2)) : resolve(dir, p),
  );
}

/** Markdown files under `dir`, recursively, sorted. */
function markdownUnder(dir, ext) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .flatMap((e) =>
      e.isDirectory()
        ? markdownUnder(join(dir, e.name), ext)
        : e.name.endsWith(ext)
          ? [join(dir, e.name)]
          : [],
    )
    .sort();
}

/**
 * The instruction files each host loads into every session, with their token cost. Reads only.
 * @param {{root: string, home: string}} where
 * @returns {{host: string, tokens: number, files: {path: string, tokens: number, via?: string}[]}[]}
 */
export function standingContext({ root, home }) {
  const hosts = [];
  for (const h of STANDING_HOSTS) {
    /** @type {{path: string, tokens: number, via?: string}[]} */
    const files = [];
    const seen = new Set();
    const add = (path, via, depth = 0) => {
      let key = path;
      try {
        key = realpathSync(path);
      } catch {}
      if (seen.has(key)) return;
      const text = readText(path);
      if (text === null) return;
      seen.add(key);
      files.push({ path, tokens: estimateTokens(text), ...(via ? { via } : {}) });
      if (h.imports && depth < 5)
        for (const p of importsOf(text, resolve(path, ".."), home)) add(p, path, depth + 1);
    };
    for (const p of h.project ?? []) add(join(root, p));
    for (const p of h.home ?? []) add(join(home, p));
    if (h.rules)
      for (const p of markdownUnder(join(root, h.rules), ".md")) {
        const fm = /^---\n([\s\S]*?)\n---/.exec(readText(p) ?? "")?.[1] ?? "";
        if (!/^paths\s*:/m.test(fm)) add(p);
      }
    if (h.cursorRules)
      for (const p of markdownUnder(join(root, h.cursorRules), ".mdc")) {
        const fm = /^---\n([\s\S]*?)\n---/.exec(readText(p) ?? "")?.[1] ?? "";
        if (/^alwaysApply\s*:\s*true\b/m.test(fm)) add(p);
      }
    if (files.length) hosts.push({ host: h.host, tokens: sum(files.map((f) => f.tokens)), files });
  }
  return hosts;
}

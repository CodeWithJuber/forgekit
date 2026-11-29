// forge cache prefix — is the text forge writes into instruction files a stable cache prefix?
//
// Every session sends AGENTS.md (and CLAUDE.md, and Continue's rules copy) near the front of
// its prompt. A provider cache reuses a prefix only while it is byte-identical, so a timestamp,
// a running count or a reordered list inside these files re-bills the whole prefix on every
// change. This check plans the files exactly as `forge sync` would write them, splits them into
// sections, and marks each one volatile when:
//   - forge renders it differently twice in a row (nondeterministic: a bug);
//   - it changes when only the date moves (rendered for today, tomorrow and in a week);
//   - it is learned text (earned guides, project memory, lessons), which the repo rewrites as it
//     works, and the Stop hook mid-session;
//   - its text looks volatile: a timestamp, a date, relative time, "recent commits", a count.
// The stable prefix is every byte before the first volatile section. Its hash is kept in
// .forge/cache/prefix.json, so the next run says whether it changed (and which sections did).
// A section that turns volatile, such as the first learned fact, shortens the prefix: that
// counts as a change too.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "./brand.js";
import {
  BLOCK_BEGIN,
  BLOCK_END,
  escapeMarkerLines,
  hashContent,
  isManaged,
  MARKER,
  managedContent,
  mdHeader,
  readIfExists,
} from "./emit/_shared.js";
import { planClaudeMd } from "./emit/claude.js";
import { readForgeConfig, recordedTools } from "./repo_config.js";
import { agentsMdStatus, canonicalParts, planAgentsBlock } from "./sync.js";
import { epochDay } from "./util.js";

/** Where the last run's prefix hashes are kept (.forge/cache/ is git-ignored runtime state). */
export const PREFIX_STATE = join(".forge", "cache", "prefix.json");

/** Text that changes between runs. A hit marks a section volatile ("looks volatile"): it is a
 *  pattern, not a proof, and the report says which pattern matched. */
export const VOLATILE_PATTERNS = Object.freeze([
  { kind: "timestamp", re: /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/ },
  { kind: "date", re: /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/ },
  {
    kind: "relative time",
    re: /\b(?:\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?)\s+ago|today|yesterday)\b/i,
  },
  {
    kind: "generated stamp",
    re: /\b(?:last (?:updated|modified|synced|run|generated)|generated (?:on|at))\b/i,
  },
  {
    kind: "recent history",
    re: /\b(?:recent|latest|last \d+) (?:commits?|changes|activity|history|sessions?|runs?)\b/i,
  },
  { kind: "commit hash", re: /\b(?:commit|HEAD|sha)\b\W{0,3}[0-9a-f]{7,40}\b/i },
  {
    kind: "running count",
    re: /\(\+\d+ more\b|\b\d+ (?:more|remaining|pending|withheld|open) (?:items?|lessons?|facts?|tasks?|issues?)\b/i,
  },
]);

/** What the learned parts are, for the report. */
const LEARNED_WHY = {
  guides: "earned guides change when a GUARD round admits a rule",
  brain: "project memory changes with every `remember`",
  lessons: "lessons change when a correction is learned or confirmed",
};

/** Tokens are estimated as ceil(utf8 bytes / 4), the rule src/squeeze.js and harness_memory use. */
const tokensOf = (bytes) => Math.ceil(bytes / 4);
const bytesOf = (text) => Buffer.byteLength(text, "utf8");

/**
 * Split text at Markdown heading lines. The text before the first heading is its own piece.
 * Labels repeat-proofed ("Notes", "Notes (2)") so they can key a section across runs.
 * @param {string} text
 * @returns {{label: string, text: string}[]}
 */
export function splitSections(text) {
  if (!text) return [];
  const starts = [];
  for (const m of text.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*$/gm))
    starts.push({ at: m.index ?? 0, label: m[0].trim() });
  const out = [];
  if (!starts.length || starts[0].at > 0)
    out.push({
      label: "(before the first heading)",
      text: text.slice(0, starts[0]?.at ?? text.length),
    });
  for (const [i, s] of starts.entries())
    out.push({ label: s.label, text: text.slice(s.at, starts[i + 1]?.at) });
  const seen = new Map();
  for (const s of out) {
    const n = (seen.get(s.label) ?? 0) + 1;
    seen.set(s.label, n);
    if (n > 1) s.label = `${s.label} (${n})`;
  }
  return out;
}

/**
 * @typedef {{label: string, source: "hand-written"|"generated-header"|"rules"|"learned"|"generated-footer",
 *   text: string, key?: string, learned?: string}} Segment
 */

/**
 * The canonical body as sections in file order, each keyed so two renders can be compared:
 * `rules:<label>` for the stable rule sections, `learned:<id>` for the learned tail.
 * @param {ReturnType<typeof canonicalParts>} canon
 * @param {(s: string) => string} placed how the body sits in the file (escaped in the block)
 * @returns {Segment[]}
 */
function bodySegments(canon, placed) {
  /** @type {Segment[]} */
  const segs = splitSections(canon.stable).map((s) => ({
    label: s.label,
    source: "rules",
    key: `rules:${s.label}`,
    text: placed(s.text),
  }));
  for (const p of canon.learned)
    segs.push({
      label: splitSections(p.text).find((s) => s.label.startsWith("#"))?.label ?? p.id,
      source: "learned",
      key: `learned:${p.id}`,
      learned: p.id,
      text: placed(`\n${p.text}`),
    });
  return segs;
}

/** Keyed section texts of one render, for comparing renders. */
function keyed(canon) {
  /** @type {Map<string, string>} */
  const m = new Map([["header", canon.hash]]);
  for (const s of bodySegments(canon, (x) => x)) m.set(/** @type {string} */ (s.key), s.text);
  return m;
}

/** Keys whose text differs between two renders (present in one only counts). */
function differing(a, b) {
  const out = new Set();
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) out.add(k);
  return out;
}

const handWritten = (text) =>
  splitSections(text).map((s) => /** @type {Segment} */ ({ ...s, source: "hand-written" }));

/** Segments whose concatenation must equal `expected`; when it does not (it should not happen),
 *  the file is taken as one hand-written piece rather than misplacing a boundary. */
const checked = (segs, expected) =>
  segs.map((s) => s.text).join("") === expected ? segs : handWritten(expected);

/**
 * The instruction files as `forge sync` would leave them, cut into segments:
 * AGENTS.md (forge's block in the person's text), CLAUDE.md (what Claude Code loads), and
 * Continue's rules copy when forge already manages one.
 * @param {string} root
 * @param {ReturnType<typeof canonicalParts>} canon
 * @returns {{path: string, state: string, segments: Segment[]}[]}
 */
export function plannedFiles(root, canon) {
  const header = mdHeader(canon.hash);
  const files = [];
  // AGENTS.md: the person's text around forge's block, as planAgentsBlock lays it out.
  const status = agentsMdStatus(root, canon);
  const plan = planAgentsBlock(status, { allowBackup: true });
  if (plan.action === "skipped" || plan.before === undefined || plan.after === undefined) {
    files.push({
      path: "AGENTS.md",
      state: status.state,
      segments: handWritten(status.text ?? ""),
    });
  } else {
    const body = bodySegments(canon, escapeMarkerLines);
    // managedBlock ends the body with exactly one newline.
    if (body.length) body[body.length - 1].text = body[body.length - 1].text.replace(/\n*$/, "\n");
    const segs = [
      ...handWritten(plan.before),
      {
        label: `${BRAND.brand} block header`,
        source: "generated-header",
        text: `${BLOCK_BEGIN}\n${header}\n`,
      },
      ...body,
      { label: `${BRAND.brand} block end`, source: "generated-footer", text: `${BLOCK_END}\n` },
      ...handWritten(plan.after),
    ];
    files.push({
      path: "AGENTS.md",
      state:
        status.state === "in-sync"
          ? "in sync"
          : status.state === "missing"
            ? "missing (planned: sync writes it)"
            : `${status.state} (planned: sync rewrites it)`,
      segments: checked(segs, `${plan.before}${status.block}${plan.after}`),
    });
  }
  // CLAUDE.md: Claude Code reads it, not AGENTS.md (the emitter adds the @AGENTS.md import).
  // A repo whose recorded tools leave Claude Code out keeps whatever CLAUDE.md it has.
  const claudeText = readIfExists(join(root, "CLAUDE.md"));
  const tools = recordedTools(readForgeConfig(root));
  const emitsClaude = tools === null || tools.includes("claude");
  if (claudeText !== null || emitsClaude) {
    const claude = emitsClaude
      ? planClaudeMd(claudeText, header)
      : { kind: "keep", text: claudeText ?? "" };
    const claudeSegs = handWritten(claude.text);
    if (
      (claude.kind === "new" || claude.kind === "refresh") &&
      claudeSegs[0]?.text.includes(header)
    )
      claudeSegs[0].source = "generated-header";
    files.push({
      path: "CLAUDE.md",
      state:
        claudeText === null
          ? "missing (planned: sync writes it)"
          : claude.text === claudeText
            ? "on disk"
            : `${claude.kind} (planned: sync rewrites it)`,
      segments: claudeSegs,
    });
  }
  // Continue's copy of the canonical body, only where forge already owns it.
  const contPath = join(".continue", "rules", "00-forge.md");
  const cont = readIfExists(join(root, contPath));
  if (isManaged(cont)) {
    const body = bodySegments(canon, (x) => x);
    if (body.length) body[body.length - 1].text += "\n"; // managedContent's closing newline
    const segs = [
      { label: `${BRAND.brand} header`, source: "generated-header", text: `${header}\n` },
      ...body,
    ];
    files.push({
      path: contPath.split("\\").join("/"),
      state: cont === managedContent(header, canon.body) ? "in sync" : "planned: sync rewrites it",
      segments: checked(/** @type {Segment[]} */ (segs), managedContent(header, canon.body)),
    });
  }
  return files;
}

/**
 * Classify every segment and measure each file's stable prefix.
 * @param {{path: string, state: string, segments: Segment[]}[]} files
 * @param {{nondeterministic: Set<string>, clock: Set<string>}} proven keys two renders disagreed on
 */
function classify(files, proven) {
  return files.map((f) => {
    let stable = "";
    let open = true;
    /** @type {{label: string, reasons: string[]}|null} */
    let firstVolatile = null;
    const segments = f.segments.map((s) => {
      const reasons = [];
      const key = s.source === "generated-header" ? "header" : s.key;
      if (key && proven.nondeterministic.has(key))
        reasons.push("nondeterministic: two renders on the same day differ");
      if (key && proven.clock.has(key)) reasons.push("changes with the date alone");
      if (s.learned)
        reasons.push(`learned: ${LEARNED_WHY[s.learned] ?? "changes as the repo learns"}`);
      for (const p of VOLATILE_PATTERNS)
        if (p.re.test(s.text)) reasons.push(`looks volatile: ${p.kind}`);
      const volatile = reasons.length > 0;
      if (volatile && open) {
        open = false;
        firstVolatile = { label: s.label, reasons };
      }
      if (open) stable += s.text;
      return {
        label: s.label,
        source: s.source,
        bytes: bytesOf(s.text),
        hash: hashContent(s.text),
        volatile,
        reasons,
      };
    });
    const bytes = segments.reduce((n, s) => n + s.bytes, 0);
    const stableBytes = bytesOf(stable);
    return {
      path: f.path,
      state: f.state,
      bytes,
      stable: { bytes: stableBytes, tokens: tokensOf(stableBytes), hash: hashContent(stable) },
      stableText: stable,
      firstVolatile,
      segments,
    };
  });
}

/** The last run's saved state, or null (missing or unreadable). */
function readState(root) {
  try {
    const s = JSON.parse(readFileSync(join(root, PREFIX_STATE), "utf8"));
    return s && typeof s === "object" && typeof s.hash === "string" ? s : null;
  } catch {
    return null;
  }
}

/**
 * The stable-prefix check. Plans the instruction files from the canonical body rendered for
 * `nowDay`, renders that body three more times (same day, the next day, a week on) to prove what
 * is nondeterministic or date-bound, classifies each section, and compares the prefix with the
 * last run. `save` (default true) records this run in .forge/cache/prefix.json.
 * @param {{root?: string, nowDay?: number, save?: boolean, now?: number,
 *   render?: (nowDay: number) => ReturnType<typeof canonicalParts>}} [opts] `render` is the test
 *   seam for the canonical builder (default canonicalParts of `root`); `now` stamps the state.
 */
export function prefixCheck({
  root = process.cwd(),
  nowDay = epochDay(),
  save = true,
  now = Date.now(),
  render = (day) => canonicalParts(root, { nowDay: day }),
} = {}) {
  const canon = render(nowDay);
  const today = keyed(canon);
  const proven = {
    nondeterministic: differing(today, keyed(render(nowDay))),
    clock: new Set([
      ...differing(today, keyed(render(nowDay + 1))),
      ...differing(today, keyed(render(nowDay + 7))),
    ]),
  };
  for (const k of proven.nondeterministic) proven.clock.delete(k);
  const files = classify(plannedFiles(root, canon), proven);
  const stableText = files.map((f) => `${f.path}\0${f.stableText}`).join("\0");
  const prefix = {
    bytes: files.reduce((n, f) => n + f.stable.bytes, 0),
    tokens: files.reduce((n, f) => n + f.stable.tokens, 0),
    hash: hashContent(stableText),
  };
  const previous = readState(root);
  /** @type {{path: string, label: string}[]} */
  const changedSegments = [];
  if (previous) {
    for (const f of files) {
      const before = previous.files?.[f.path]?.segments ?? {};
      const labels = new Set([...Object.keys(before), ...f.segments.map((s) => s.label)]);
      const current = Object.fromEntries(f.segments.map((s) => [s.label, s.hash]));
      for (const label of labels)
        if (before[label] !== current[label]) changedSegments.push({ path: f.path, label });
    }
  }
  const result = {
    nowDay,
    files: files.map(({ stableText: _drop, ...f }) => f),
    prefix,
    previous: previous ? { at: previous.at ?? null, hash: previous.hash } : null,
    changed: previous ? previous.hash !== prefix.hash : null,
    changedFiles: previous
      ? files.filter((f) => previous.files?.[f.path]?.hash !== f.stable.hash).map((f) => f.path)
      : [],
    changedSegments,
    advice: advise(files),
    statePath: PREFIX_STATE.split("\\").join("/"),
    saved: false,
  };
  if (save) {
    try {
      const path = join(root, PREFIX_STATE);
      mkdirSync(dirname(path), { recursive: true });
      const state = {
        version: 1,
        at: new Date(now).toISOString(),
        hash: prefix.hash,
        bytes: prefix.bytes,
        files: Object.fromEntries(
          files.map((f) => [
            f.path,
            {
              hash: f.stable.hash,
              bytes: f.stable.bytes,
              segments: Object.fromEntries(f.segments.map((s) => [s.label, s.hash])),
            },
          ]),
        ),
      };
      writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
      result.saved = true;
    } catch {}
  }
  return result;
}

/** One line of advice per kind of finding, most actionable first. */
function advise(files) {
  const out = [];
  for (const f of files)
    for (const s of f.segments) {
      if (s.reasons.some((r) => r.startsWith("nondeterministic")))
        out.push(
          `${f.path} › ${s.label}: ${BRAND.cli} wrote it differently twice on the same day — a bug in ${BRAND.brand}; please report it`,
        );
      else if (s.source === "hand-written" && s.volatile)
        out.push(
          `${f.path} › ${s.label}: ${s.reasons.join("; ")} — move it below the stable text or drop it; every change re-bills the prefix after it`,
        );
      else if (s.source === "rules" && s.volatile)
        out.push(
          `${f.path} › ${s.label}: ${s.reasons.join("; ")} — rules are part of the stable prefix; keep run-to-run values out of them`,
        );
    }
  if (files.some((f) => f.segments.some((s) => s.source === "learned")))
    out.push(
      `learned text (guides, project memory, lessons) is kept after the rules, and the ${MARKER} hash covers the rules only, so learning rewrites the tail, not the prefix`,
    );
  out.push(
    "Anthropic caches whole prompt blocks: a change anywhere in a file re-writes that file and all that follows it; token-prefix caches (OpenAI, DeepSeek) still reuse the bytes before the first change",
  );
  return out;
}

const num = (n) => Math.round(n).toLocaleString("en-US");

/**
 * Plain-text rendering of prefixCheck.
 * @param {ReturnType<typeof prefixCheck>} r
 */
export function renderPrefixCheck(r) {
  const lines = [
    `Stable prefix — the instruction text ${BRAND.cli} emits, as \`${BRAND.cli} sync\` would write it`,
    "",
  ];
  for (const f of r.files) {
    lines.push(
      `  ${f.path} (${f.state}): ${num(f.bytes)} B, stable prefix ${num(f.stable.bytes)} B (≈${num(f.stable.tokens)} tokens) · ${f.stable.hash}`,
    );
    for (const s of f.segments)
      lines.push(
        `    ${(s.volatile ? "volatile" : "stable").padEnd(8)}  ${s.label.slice(0, 56).padEnd(56)}  ${num(s.bytes).padStart(7)} B${s.reasons.length ? `  ${s.reasons.join("; ")}` : ""}`,
      );
    lines.push("");
  }
  const since = r.previous?.at ? ` since ${r.previous.at.slice(0, 16).replace("T", " ")} UTC` : "";
  lines.push(
    `  prefix: ${num(r.prefix.bytes)} B stable (≈${num(r.prefix.tokens)} tokens) · hash ${r.prefix.hash} · ${
      r.changed === null ? "first run" : r.changed ? `CHANGED${since}` : `unchanged${since}`
    }`,
  );
  if (r.changed && r.changedFiles.length)
    lines.push(`  changed files: ${r.changedFiles.join(", ")}`);
  if (r.changedSegments.length)
    lines.push(
      `  changed sections: ${r.changedSegments
        .slice(0, 12)
        .map((c) => `${c.path} › ${c.label}`)
        .join(
          "; ",
        )}${r.changedSegments.length > 12 ? ` (+${r.changedSegments.length - 12} more)` : ""}`,
    );
  if (r.advice.length) {
    lines.push("", "  advice:");
    for (const a of r.advice) lines.push(`    - ${a}`);
  }
  if (r.saved) lines.push("", `  recorded in ${r.statePath}`);
  return lines.join("\n");
}

// forge squeeze — command-output compression for agents, by pure algorithms. Most of what a
// build, a test run or a log prints is noise to an agent: redraws, repeats, the same line with a
// new number, two hundred passing tests. This keeps the evidence and folds the rest, with no
// model and no randomness: the same input always squeezes to the same output. The rules, in the
// order they run:
//   1. Terminal residue — ANSI escapes are stripped, a \r-rewritten line keeps only its final
//      state, and spinner / progress-bar-only lines are dropped.
//   2. Evidence — error, failure, panic, exception, traceback and assertion lines are anchors.
//      Each keeps its indented continuation (a rustc diagnostic, a TAP YAML block, a jest diff),
//      ±2 context lines, and at most 6 frames of a stack trace: the first 6, or for Python's
//      most-recent-call-last traceback the 6 nearest the raise. The first warning of each kind
//      is kept the same way; a warning repeated with new numbers or paths adds no evidence.
//   3. Test runners — node:test/TAP, jest, vitest, pytest, go test, cargo test and mocha: a
//      failing test keeps its whole report (name, assertion, diff), summary lines are kept, and
//      runs of passing tests fold to a count.
//   4. Repeats — identical consecutive lines become `line  (×N)`.
//   5. Templates — lines equal once numbers, hashes, durations, timestamps, URLs and paths are
//      masked keep their first and last instance and `(… N similar)`; a run of build-tool verb
//      lines (`Compiling …`, `Downloaded …`) folds the same way.
//   6. JSON — output that parses as JSON is pruned structurally and printed compact and valid.
//   7. Paths — a long directory prefix shared by many lines becomes `…/`, with one legend line.
//   8. Budget — with a token budget, segments are kept by priority (errors > summary > warnings >
//      head and tail > the rest) and printed in their original order with `[… N lines omitted]`
//      in each gap. The last non-empty line and the exit-status line are never dropped.
// Tokens are estimated as ceil(utf8 bytes / 4), the rule src/harness_memory.js uses.

export const SQUEEZE_DEFAULTS = Object.freeze({
  keepContext: 2, // lines kept either side of an evidence anchor
  frames: 6, // stack frames kept per trace
  maxBody: 40, // continuation lines an error anchor keeps
  maxWarnBody: 10, // continuation lines a warning anchor keeps
  nearBody: 8, // continuation lines that rank with the anchor's evidence under a budget
  nearFrames: 2, // frames nearest the raise that rank with the evidence
  maxEvidenceLine: 2000, // characters an evidence line keeps
  maxLine: 1000, // characters any other line keeps
  headTail: 10, // first and last lines that outrank "other" under a budget
  familyMin: 5, // consecutive build-verb lines before they fold
  foldMinLines: 4, // lines that must share a directory prefix before it folds
  foldMinLength: 12, // shortest directory prefix worth folding
  json: Object.freeze({ maxArray: 5, keepArray: 3, maxString: 200, maxDepth: 6 }),
});

/**
 * Budget priorities: a higher number is kept first; MUST is kept even over the budget.
 * "evidence" is the near part of a report: its first lines, the assertion block under a
 * nested error line, ±context and the frames nearest the raise. The far tail of a long
 * report ranks just under the run's summary.
 */
const P = Object.freeze({
  must: 100,
  error: 50,
  evidence: 45,
  summary: 40,
  evidenceTail: 38,
  passCount: 35,
  warning: 30,
  warnContext: 25,
  edge: 20,
  other: 10,
  blank: 1,
});

/** @param {string} s */
export const estimateTokens = (s) => Math.ceil(Buffer.byteLength(s, "utf8") / 4);
/** @param {string} s */
const bytes = (s) => Buffer.byteLength(s, "utf8");
/** @param {string} s */
const indentOf = (s) => s.length - s.trimStart().length;
/** @param {number} n @param {string} one */
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** @param {string} text @param {number} max */
const clip = (text, max) =>
  text.length > max ? `${text.slice(0, max)}…(+${text.length - max} chars)` : text;
const SCAN_MAX = 4096; // characters of a line the classifiers ever look at

// ── 1. terminal residue ───────────────────────────────────────────────────────────────

const ANSI =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes is the point
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x1b\x9b]\[[0-?]*[ -/]*[@-~]|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters other than tab never carry text
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

const SPIN = "\\u2800-\\u28ff◐◓◑◒◴◷◶◵";
const SPINNER = new RegExp(`[${SPIN}]`, "g");
const LEAD_SPINNER = new RegExp(`^\\s*[${SPIN}]`);
// A bar: a run of block glyphs, an ASCII `[=====>    ]` (at least one = # >), or npm's ⸨…⸩.
const BAR_SRC = "[█▓▒░■□▉▊▋▌▍▎▏━]{3,}|\\[(?=[^\\]]{0,200}[=#>])[=#>\\-. ]{6,200}\\]|⸨[^⸩]{0,200}⸩";
const BAR = new RegExp(BAR_SRC, "g");
const HAS_BAR = new RegExp(BAR_SRC);
const LEAD_BAR = new RegExp(`^\\s*\\|?\\s*(?:${BAR_SRC})`);
const PROGRESS_REST =
  /\d+(?:[.,]\d+)?\s*(?:%|[kKMGT]i?B(?:\/s)?|B\/s|it\/s|s\/it|ms|s|m|h)?|\b(?:eta|ETA|elapsed|remaining|left)\b|[\s|/\\[\]()<>:,.~+=#*-]+/g;

/** Remove ANSI escape sequences (colour, cursor movement, OSC hyperlinks and titles). */
export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI, "");
}

/** Spinner frames, and bars that carry nothing but numbers, are redraws, not output. */
function isProgress(line) {
  const t = line.trim();
  if (!t) return false;
  const words = scrubbed(t);
  if (ERROR.test(words) || CAMEL_ERROR.test(words) || WARNING.test(words)) return false;
  if (LEAD_SPINNER.test(t) || LEAD_BAR.test(t)) return true;
  if (!HAS_BAR.test(t) && !/\d%/.test(t)) return false;
  const rest = t.replace(BAR, "").replace(SPINNER, "").replace(PROGRESS_REST, "");
  return !/[A-Za-z]/.test(rest);
}

/**
 * Split raw output into clean lines: ANSI stripped, CRLF and \r redraws resolved to the final
 * state, backspace overstrikes applied, other control characters and trailing blanks removed,
 * spinner and progress-bar-only lines dropped.
 * @param {string} text
 * @returns {string[]}
 */
export function cleanLines(text) {
  const out = [];
  for (let line of stripAnsi(text).split("\n")) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.includes("\r")) {
      const segs = line.split("\r");
      let last = "";
      for (let k = segs.length - 1; k >= 0; k--)
        if (segs[k].trim()) {
          last = segs[k];
          break;
        }
      line = last;
    }
    if (line.includes("\b")) {
      // A backspace erases the character before it (man-page bold, overstrike redraws).
      const kept = [];
      for (const ch of line)
        if (ch === "\b") kept.pop();
        else kept.push(ch);
      line = kept.join("");
    }
    // Every pattern below runs on at most SCAN_MAX characters a line, so no input, however
    // long its lines, can make the classification slow.
    line = clip(line.replace(CONTROL, "").trimEnd(), SCAN_MAX);
    if (!isProgress(line)) out.push(line);
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

// ── 2. classification ─────────────────────────────────────────────────────────────────

const ERROR =
  /\b(?:errors?|fatal|panic(?:ked|s)?|exceptions?|traceback|assert(?:ion)?|fail(?:s|ed|ure|ures|ing)?|segmentation fault|core dumped|undefined reference)\b|\bERR!|\berror\[|^\s*not ok\b|^E {2,}\S/i;
const CAMEL_ERROR = /[a-z0-9](?:Error|Exception)\b|^\s*[A-Z]\w*(?:Error|Exception|Interrupt)\b/;
const WARNING = /\bwarn(?:ing|ings|s)?\b|\bdeprecat(?:ed|ion)\b|⚠/i;
// "0 errors", "no failures", "warnings: 0" say nothing went wrong; they are removed before the
// error and warning patterns look at a line.
const ZERO =
  /\b(?:0|no|zero)\s+(?:errors?|failures?|failed|failing|fails|warnings?|problems?|vulnerabilities|issues)\b|\b(?:errors?|failures?|failed|fail|failing|warnings?|warn)\s*[:=]\s*0(?=\s*(?:[,;)\]}|]|$))/gi;
// The lookbehinds start each match at the beginning of a token only, which keeps these
// linear on long lines (an unanchored `[\w.]*` retried at every position is quadratic).
const URLS = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/\S+/gi;
// A file path (with an extension) or an absolute directory: `src/errors.ts`, `/x/failure.js`.
const FILEISH =
  /(?<![\w.@~+:\\/-])(?:[A-Za-z]:)?[\w.@~+-]*(?:[\\/][\w.@~+-]+)+\.[A-Za-z]\w{0,5}\b|(?<![\w.])\/(?:[\w.@~+-]+\/)+/g;
/** The words of a line, without the URLs, file names and zero counts that only look alarming. */
const scrubbed = (t) => t.replace(URLS, " ").replace(FILEISH, " ").replace(ZERO, " ");

// The exit-status line of a run (the last one is never dropped).
const EXIT =
  /\bexit(?:ed)?(?: with)? (?:status|code)\b:?\s*-?\d+|\bexit status \d+\b|\breturned non-zero exit status\b|\bProcess (?:finished|completed|exited) with (?:exit )?code\b|\bCommand failed with exit code\b|^make(?:\[\d+\])?: \*\*\* .*\bError \d+$|^npm (?:ERR!|error) code\b|\bELIFECYCLE\b/i;
// A failing test, in any of the supported runners' words.
const FAIL_LINE =
  /^\s*not ok \d+\b(?!.*# TODO)|^\s*[✖✗✘×]\s|^\s*--- FAIL:|^FAIL\b|^\s*test \S+ \.\.\. FAILED$|^FAILED\s|^\S+::\S+ FAILED\b|^_{3,} .+ _{3,}$|^\s*● |^---- \S+ stdout ----$|^\S+\.py [.sxFE]*[FE][.sxFE]*\s*(?:\[\s*\d+%\])?$/;
const MOCHA_FAIL = /^\s+\d+\) \S/;
// A passing test (counted when a run of them folds).
const PASS_LINE =
  /^\s*ok \d+\b|^\s*[✔✓√]\s|^\s*PASS\s+\S|^\s*--- (?:PASS|SKIP):|^ok\s+\S+\s+(?:[\d.]+s|\(cached\))|^test \S+ \.\.\. (?:ok|ignored)$|^\S+::\S+ (?:PASSED|SKIPPED|XFAIL)\b|^\S+\.py [.sx]+\s*(?:\[\s*\d+%\])?$/;
// Test-runner chatter that folds with the passing tests around it.
const TEST_NOISE =
  /^\s*# Subtest: |^=== (?:RUN|PAUSE|CONT|NAME)\s|^\s+1\.\.\d+$|^running \d+ tests?$|^TAP version \d+$/;
const SUMMARY =
  /^\s*[#ℹ]\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+[\d.]+$|^1\.\.\d+$|^\s*(?:Tests|Test Suites|Test Files|Snapshots|Suites)\s*:?\s+\d.*\b(?:passed|failed|total|skipped|todo)\b|^\s*(?:Time|Duration)\s*:?\s+[\d.]+\s*m?s\b|^=+ .*\b(?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)\b.* in [\d.]+s(?: \([^)]*\))? =+$|^=+ (?:short test summary info|FAILURES|ERRORS|warnings summary) =+$|^test result: |^\s*\d+ (?:passing|failing|pending)\b|^(?:PASS|ok)$|^Ran \d+ tests? in |^(?:OK|FAILED) \(|^\s*(?:added|removed|changed|audited|up to date)\b.*\bpackages?\b|\b\d+ vulnerabilit(?:y|ies)\b|^\s*Finished\b.*\bin [\d.]+m?s|^(?:BUILD (?:SUCCESSFUL|FAILED)|Done in [\d.]+s)/;
const FRAME =
  /^\s+at\s+(?:async\s+)?\S|^\s*File "[^"]+", line \d+|^\s+\d+: (?:0x[0-9a-f]+ - )?\S*::|^\t\S.*\.go:\d+|^\s+[\w.$<>[\] ]+ \((?:file:\/\/|node:|\/|[A-Za-z]:\\).*:\d+(?::\d+)?\)$/;
const PY_FRAME = /^\s*File "[^"]+", line \d+/;
const RUST_FRAME = /^\s+\d+: (?:0x[0-9a-f]+ - )?\S*::/;
const GO_FUNC = /^(?:[\w.-]+\/)*[\w-]+\.[\w.()*]+\(.*\)$/;
const GO_LOC = /^\t\S.*\.go:\d+/;
// `Compiling failure v0.1.8`: a build verb, a package and a version are never an error.
const VERB_LINE = /^\s*[A-Z][a-z]+(?:ing|ed)\s+[\w@./-]+\s+v?\d+\.\d+/;
// rustc's pointer to the docs mentions an error without being one.
const HINT = /^For more information about (?:this|these) errors?\b/;
const FAMILY = /^\s*([A-Z][a-z]+(?:ing|ed)|Fresh|Requirement)\s/;
const PYTEST_HEADER = /^_{3,} .+ _{3,}$/;
const CARGO_HEADER = /^---- \S+ stdout ----$/;
const GO_FAIL = /^\s*--- FAIL: (\S+)/;
// rustc / clippy / tsc continue an indented diagnostic with `help:` and `note:` lines.
const DIAG_TAIL = /^\s*(?:help|note|hint|suggestion):\s/;
// A code frame's gutter line (`48 |     let x = 1;`, `   |  ^^^`, babel's `> 12 | foo()`) sits
// at column 0 once line numbers are wide, but still belongs to the diagnostic above it.
const CODE_FRAME = /^\s*>?\s*\d*\s*\|(?:\s|$)/;

/** @type {[string, RegExp][]} */
const RUNNER_SIGNS = [
  ["tap", /^TAP version \d+$|^\s*# Subtest: |^\s*(?:not )?ok \d+ - /],
  ["node", /^ℹ (?:tests|pass|fail) \d+$/],
  ["vitest", /^\s*Test Files\s+\d|^\s*(?:RUN|DEV)\s+v\d+\.\d+/],
  ["jest", /^(?:PASS|FAIL)\s+\S+\.[cm]?[jt]sx?\b|^Test Suites:\s/],
  [
    "pytest",
    /^=+ test session starts =+$|^\S+\.py::\S+ (?:PASSED|FAILED)|^=+ .*\b(?:passed|failed)\b.* in [\d.]+s/,
  ],
  ["go", /^=== RUN\s|^--- (?:PASS|FAIL):|^(?:ok|FAIL)\s+\S+\s+(?:[\d.]+s|\(cached\))/],
  ["cargo", /^running \d+ tests?$|^test result: |^test \S+ \.\.\. (?:ok|FAILED|ignored)$/],
  ["mocha", /^\s+\d+ passing \(\d/],
];

/**
 * The test runner whose output this is, or null: tap, node, vitest, jest, pytest, go, cargo,
 * mocha. Passing-test folding only runs when a runner is recognised.
 * @param {string[]} lines
 */
export function detectRunner(lines) {
  for (const line of lines) for (const [name, re] of RUNNER_SIGNS) if (re.test(line)) return name;
  return null;
}

/**
 * One line's class: blank, exit, error, pass, testnoise, summary, frame, warning or other.
 * @param {string} t
 * @param {string|null} runner
 */
function classify(t, runner) {
  if (!t.trim()) return "blank";
  if (EXIT.test(t)) return "exit";
  if (FAIL_LINE.test(t) || (runner === "mocha" && MOCHA_FAIL.test(t))) return "error";
  if (runner && PASS_LINE.test(t)) return "pass";
  if (runner && TEST_NOISE.test(t)) return "testnoise";
  if (SUMMARY.test(t)) return "summary";
  if (FRAME.test(t)) return "frame";
  if (VERB_LINE.test(t) || HINT.test(t)) return "other";
  const words = scrubbed(t);
  if (ERROR.test(words) || CAMEL_ERROR.test(words)) return "error";
  if (WARNING.test(words)) return "warning";
  return "other";
}

// ── masking (the template key) ────────────────────────────────────────────────────────

const MASKS = /** @type {[RegExp, string][]} */ ([
  [URLS, "<url>"],
  [
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/g,
    "<ts>",
  ],
  [/\b\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\b/g, "<time>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>"],
  [
    /(?<![\w.@+~:\\/-])(?:[A-Za-z]:)?(?:[\\/][\w.@+~-]+){2,}[\\/]?|(?<![\w.@+~\\/-])[\w.@+~-]+(?:\/[\w.@+~-]+)+/g,
    "<path>",
  ],
  // A hex id and a decimal one are the same field: both mask to "#".
  [/\b(?:0x)?(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/gi, "#"],
  [/\b\d+(?:\.\d+)?\s?(?:ns|µs|us|ms|s|sec|secs|m|min|h)\b/g, "<dur>"],
  [/\d+(?:[.,]\d+)*/g, "#"],
  [SPINNER, "*"],
  [BAR, "<bar>"],
  [/\s+/g, " "],
]);

/**
 * A line's template: numbers, hashes, UUIDs, durations, timestamps, URLs and paths masked,
 * internal whitespace collapsed, indentation kept.
 * @param {string} line
 */
export function maskLine(line) {
  let s = line.trimStart();
  for (const [re, to] of MASKS) s = s.replace(re, to);
  return `${indentOf(line)}|${s}`;
}

// ── 3. evidence ───────────────────────────────────────────────────────────────────────

/**
 * @typedef {{text: string, cls: string, prio: number, lock: boolean, drop: boolean,
 *   unit: boolean, role: string|null}} Rec
 */

const ROLE_RANK = { context: 1, body: 2, frame: 2, summary: 3, exit: 3, warning: 4, error: 5 };

/** @param {Rec} r @param {number} prio @param {string} role */
function keep(r, prio, role) {
  r.prio = Math.max(r.prio, prio);
  r.lock = true;
  if ((ROLE_RANK[role] ?? 0) > (ROLE_RANK[r.role] ?? 0)) r.role = role;
}

function isFrameStart(lines, i) {
  return FRAME.test(lines[i]) || (GO_FUNC.test(lines[i]) && GO_LOC.test(lines[i + 1] ?? ""));
}

/** The last line of the frame that starts at i (Python's code lines, Go's location line). */
function frameEnd(lines, i) {
  const t = lines[i];
  if (PY_FRAME.test(t)) {
    const base = indentOf(t);
    let j = i + 1;
    while (
      j < lines.length &&
      lines[j].trim() &&
      indentOf(lines[j]) > base &&
      !isFrameStart(lines, j)
    )
      j++;
    return j - 1;
  }
  if (RUST_FRAME.test(t) && /^\s+at\s/.test(lines[i + 1] ?? "")) return i + 1;
  if (!FRAME.test(t)) return i + 1; // a Go function line and its location line
  return i;
}

/** Keep at most `limit` frames of every stack trace; mark the rest dropped. */
function trimFrames(lines, recs, limit) {
  let i = 0;
  while (i < lines.length) {
    if (!isFrameStart(lines, i)) {
      i++;
      continue;
    }
    const units = [];
    let j = i;
    while (j < lines.length && isFrameStart(lines, j)) {
      const end = frameEnd(lines, j);
      units.push([j, end]);
      j = end + 1;
    }
    const python = PY_FRAME.test(lines[i]);
    units.forEach(([a, b], u) => {
      const fromRaise = python ? units.length - 1 - u : u;
      const prio = fromRaise < SQUEEZE_DEFAULTS.nearFrames ? P.evidence : P.evidenceTail;
      for (let k = a; k <= b; k++) {
        if (fromRaise >= limit) {
          recs[k].drop = true;
          recs[k].unit = k === a;
        } else keep(recs[k], prio, "frame");
      }
    });
    i = j;
  }
}

/** The last line of the report that belongs to the anchor at i. */
function bodyEnd(lines, recs, i, maxBody) {
  const t = lines[i];
  const header = PYTEST_HEADER.test(t) ? "pytest" : CARGO_HEADER.test(t) ? "cargo" : null;
  let end = i;
  let kept = 0;
  for (let j = i + 1; j < lines.length && kept < maxBody; j++) {
    const s = lines[j];
    if (header === "pytest" && (PYTEST_HEADER.test(s) || /^={3,}/.test(s))) break;
    if (header === "cargo" && (CARGO_HEADER.test(s) || /^failures:$|^test result: /.test(s))) break;
    if (!header) {
      if (!s.trim()) continue; // a blank line belongs only if the report goes on after it
      if (indentOf(s) <= indentOf(t) && !(end > i && (DIAG_TAIL.test(s) || CODE_FRAME.test(s))))
        break;
    }
    end = j;
    if (!recs[j].drop) kept++;
  }
  return end;
}

/**
 * Mark what the evidence rules keep. Returns one record per line with its class, budget
 * priority, whether it is locked against folding, and whether it was dropped (excess frames).
 * @param {string[]} lines
 * @param {{keepContext?: number}} [opts]
 * @returns {{recs: Rec[], runner: string|null}}
 */
function markEvidence(lines, opts = {}) {
  const k = opts.keepContext ?? SQUEEZE_DEFAULTS.keepContext;
  const runner = detectRunner(lines);
  /** @type {Rec[]} */
  const recs = lines.map((text) => ({
    text,
    cls: classify(text, runner),
    prio: P.other,
    lock: false,
    drop: false,
    unit: false,
    role: null,
  }));
  // A passing test's own indented block (TAP's YAML) folds with it.
  for (let i = 0; i < recs.length; i++) {
    if (recs[i].cls !== "pass") continue;
    const base = indentOf(lines[i]);
    for (let j = i + 1; j < recs.length; j++) {
      const r = recs[j];
      if (!lines[j].trim() || indentOf(lines[j]) <= base || !/^(?:other|frame)$/.test(r.cls)) break;
      r.cls = "testnoise";
    }
  }
  trimFrames(lines, recs, SQUEEZE_DEFAULTS.frames);

  const around = (from, to, prio) => {
    for (let j = Math.max(0, from - k); j < from; j++)
      if (!recs[j].drop) keep(recs[j], prio, "context");
    for (let j = to + 1; j <= Math.min(recs.length - 1, to + k); j++)
      if (!recs[j].drop) keep(recs[j], prio, "context");
  };
  const seenWarnings = new Set();
  let lastExit = -1;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.drop) continue;
    // A line inside a report already kept (TAP's `error: |-`, rustc's `= note: #[warn…]`) is
    // part of that report, not a new one: it ranks higher, and so does the block under it
    // (the assertion message under `error: |-`).
    if ((r.cls === "error" || r.cls === "warning") && r.role === "body") {
      keep(r, r.cls === "error" ? P.error : P.warning, "body");
      if (r.cls === "error") {
        const end = bodyEnd(lines, recs, i, SQUEEZE_DEFAULTS.maxBody);
        for (let j = i + 1; j <= end; j++) if (!recs[j].drop) keep(recs[j], P.evidence, "body");
      }
      continue;
    }
    if (r.cls === "error") {
      keep(r, P.error, "error");
      let start = i;
      const go = GO_FAIL.exec(lines[i]);
      if (go) {
        // go test prints a failing test's log between `=== RUN   Name` and `--- FAIL: Name`.
        const run = `=== RUN   ${go[1]}`;
        for (let j = i - 1; j >= Math.max(0, i - 200); j--)
          if (lines[j].trimEnd() === run) {
            start = j;
            break;
          }
        for (let j = start; j < i; j++) if (!recs[j].drop) keep(recs[j], P.evidence, "body");
      }
      const end = bodyEnd(lines, recs, i, SQUEEZE_DEFAULTS.maxBody);
      for (let j = i + 1; j <= end; j++)
        if (!recs[j].drop)
          keep(recs[j], j - i <= SQUEEZE_DEFAULTS.nearBody ? P.evidence : P.evidenceTail, "body");
      around(start, end, P.evidence);
    } else if (r.cls === "warning") {
      const key = maskLine(lines[i].trim());
      if (seenWarnings.has(key)) {
        r.prio = Math.max(r.prio, P.warning); // a repeat: ranked, but free to fold
        continue;
      }
      seenWarnings.add(key);
      keep(r, P.warning, "warning");
      const end = bodyEnd(lines, recs, i, SQUEEZE_DEFAULTS.maxWarnBody);
      for (let j = i + 1; j <= end; j++) if (!recs[j].drop) keep(recs[j], P.warnContext, "body");
      around(i, end, P.warnContext);
    } else if (r.cls === "summary") keep(r, P.summary, "summary");
    else if (r.cls === "exit") {
      keep(r, P.summary, "exit");
      lastExit = i;
    }
  }
  if (lastExit >= 0) recs[lastExit].prio = P.must;
  // The last non-empty line is never dropped or folded.
  for (let i = recs.length - 1; i >= 0; i--)
    if (lines[i].trim()) {
      recs[i].drop = false;
      keep(recs[i], P.must, recs[i].role ?? "context");
      break;
    }
  return { recs, runner };
}

/**
 * The lines the evidence rules keep, in order, each with its role: error, warning, summary,
 * exit, body (an anchor's continuation), frame, or context.
 * @param {string[]} lines clean lines (see cleanLines)
 * @param {{keepContext?: number}} [opts]
 * @returns {{index: number, text: string, role: string}[]}
 */
export function extractEvidence(lines, opts = {}) {
  const { recs } = markEvidence(lines, opts);
  const out = [];
  recs.forEach((r, index) => {
    if (r.lock && !r.drop && r.role) out.push({ index, text: r.text, role: r.role });
  });
  return out;
}

// ── 4-5. folding ──────────────────────────────────────────────────────────────────────

/**
 * @typedef {{base: string, prio: number, n: number, lock: boolean, cls: string,
 *   kind: "line"|"note"|"blank", reps: number, similar: number}} Item
 */

/** @param {Item} it */
const render = (it) =>
  it.kind !== "line"
    ? it.base
    : `${it.base}${it.reps > 1 ? `  (×${it.reps})` : ""}${it.similar ? `  (… ${it.similar} similar)` : ""}`;

/** @param {string} base @param {Partial<Item>} [extra] @returns {Item} */
const item = (base, extra = {}) => ({
  base,
  prio: P.other,
  n: 1,
  lock: false,
  cls: "other",
  kind: "line",
  reps: 1,
  similar: 0,
  ...extra,
});

/** Records → items: dropped frames and runs of passing tests become one note each. */
function buildItems(recs, runner) {
  /** @type {Item[]} */
  const items = [];
  const foldable = (r) => runner && !r.lock && !r.drop && /^(?:pass|testnoise|blank)$/.test(r.cls);
  let i = 0;
  while (i < recs.length) {
    const r = recs[i];
    if (r.drop) {
      let j = i;
      let frames = 0;
      while (j < recs.length && recs[j].drop) frames += recs[j++].unit ? 1 : 0;
      const pad = " ".repeat(indentOf(r.text));
      items.push(
        item(`${pad}[… ${frames ? plural(frames, "more frame") : plural(j - i, "more line")}]`, {
          kind: "note",
          n: j - i,
          prio: P.evidenceTail,
          lock: true,
        }),
      );
      i = j;
      continue;
    }
    if (foldable(r) && r.cls !== "blank") {
      let j = i;
      let passes = 0;
      while (j < recs.length && foldable(recs[j])) passes += recs[j++].cls === "pass" ? 1 : 0;
      while (j > i + 1 && recs[j - 1].cls === "blank") j--; // trailing blanks stay blanks
      if (j - i >= 2) {
        const what = passes ? plural(passes, "passing test") : plural(j - i, "test-runner line");
        let pad = indentOf(r.text);
        for (let m = i; m < j; m++)
          if (recs[m].text.trim()) pad = Math.min(pad, indentOf(recs[m].text));
        items.push(
          item(`${" ".repeat(pad)}[… ${what}]`, {
            kind: "note",
            n: j - i,
            prio: P.passCount,
            lock: true,
          }),
        );
        i = j;
        continue;
      }
    }
    if (r.cls === "blank") {
      let j = i;
      while (j < recs.length && !recs[j].drop && recs[j].cls === "blank") j++;
      items.push(item("", { kind: "blank", n: j - i, prio: P.blank }));
      i = j;
      continue;
    }
    const max = r.lock ? SQUEEZE_DEFAULTS.maxEvidenceLine : SQUEEZE_DEFAULTS.maxLine;
    items.push(item(clip(r.text, max), { prio: r.prio, lock: r.lock, cls: r.role ?? r.cls }));
    i++;
  }
  return items;
}

/** Identical consecutive lines → one `line  (×N)`, when that is shorter (`a` twice is not). */
function runsOf(items) {
  /** @type {Item[]} */
  const out = [];
  const same = (a, b) => a.kind === "line" && b.kind === "line" && a.base === b.base;
  let i = 0;
  while (i < items.length) {
    let j = i + 1;
    while (j < items.length && same(items[i], items[j])) j++;
    const run = items.slice(i, j);
    const reps = run.reduce((n, x) => n + x.reps, 0);
    if (run.length > 1 && (run.length - 1) * (bytes(items[i].base) + 1) > bytes(`  (×${reps})`))
      out.push({
        ...items[i],
        reps,
        n: run.reduce((n, x) => n + x.n, 0),
        prio: Math.max(...run.map((x) => x.prio)),
        lock: run.some((x) => x.lock),
        cls: run.find((x) => x.cls === "error")?.cls ?? items[i].cls,
      });
    else out.push(...run.map((x) => ({ ...x })));
    i = j;
  }
  return out;
}

/**
 * Lines that share a template keep their first and last instance; the unlocked ones between
 * fold into the first. Locked lines (evidence) are never folded, but they do count as the
 * first instance, so a warning repeated later folds into the copy already kept.
 */
function templatesOf(items) {
  const groups = new Map();
  items.forEach((it, i) => {
    if (it.kind !== "line" || !it.base.trim()) return;
    const key = maskLine(it.base);
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  });
  const gone = new Set();
  for (const g of groups.values()) {
    if (g.length < 3) continue;
    const middle = g.slice(1, -1).filter((i) => !items[i].lock);
    if (!middle.length) continue;
    const lines = middle.reduce((n, i) => n + items[i].n, 0);
    const saved = middle.reduce((n, i) => n + bytes(render(items[i])) + 1, 0);
    if (saved <= bytes(`  (… ${lines} similar)`)) continue;
    const first = items[g[0]];
    first.similar += lines;
    first.n += lines;
    for (const i of middle) {
      first.prio = Math.max(first.prio, items[i].prio);
      gone.add(i);
    }
  }
  return items.filter((_, i) => !gone.has(i));
}

/** A run of build-tool verb lines (`Compiling a`, `Compiling b`, …) keeps its first and last. */
function familiesOf(items, min) {
  /** @type {Item[]} */
  const out = [];
  let i = 0;
  const verb = (it) => {
    const m = it.kind === "line" && !it.lock ? FAMILY.exec(it.base) : null;
    return m ? `${indentOf(it.base)}:${m[1]}` : "";
  };
  while (i < items.length) {
    const v = verb(items[i]);
    let j = i + 1;
    if (v) while (j < items.length && verb(items[j]) === v) j++;
    if (j - i >= min) {
      const first = { ...items[i] };
      for (let m = i + 1; m < j - 1; m++) {
        first.similar += items[m].n;
        first.n += items[m].n;
        first.prio = Math.max(first.prio, items[m].prio);
      }
      out.push(first, items[j - 1]);
    } else out.push(...items.slice(i, j));
    i = j;
  }
  return out;
}

/** Adjacent blanks merge into one; leading and trailing blanks go. */
function tidyBlanks(items) {
  /** @type {Item[]} */
  const out = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    if (it.kind === "blank" && (!prev || prev.kind === "blank")) {
      if (prev) prev.n += it.n;
      continue;
    }
    out.push(it);
  }
  while (out.length && out[out.length - 1].kind === "blank") out.pop();
  return out;
}

const asItems = (lines) => lines.map((l) => (l.trim() ? item(l) : item("", { kind: "blank" })));

/**
 * Run-length collapse: identical consecutive lines become `line  (×N)`.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function collapseRuns(lines) {
  return runsOf(asItems(lines)).map(render);
}

/**
 * Template collapse: lines identical once numbers, hashes, durations, timestamps, URLs and
 * paths are masked keep the first and last instance; the first carries `(… N similar)`.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function templateCollapse(lines) {
  return templatesOf(runsOf(asItems(lines))).map(render);
}

// ── 7. paths ──────────────────────────────────────────────────────────────────────────

// The directory part of an absolute path (POSIX, Windows, or inside a file:// URL); never the
// path of an http(s) URL.
const PATH_DIR = /(?:(?<=file:\/\/)|(?<![\w:/.~-]))(?:[A-Za-z]:[\\/]|\/)(?:[\w.@+~-]+[\\/])+/g;
// A legend is worth a line only when the fold saves at least this many characters (~16 tokens).
const FOLD_MIN_SAVING = 64;

/**
 * Path folding: the directory prefix that saves the most characters across at least
 * `minLines` lines becomes `…/` (`…\` on Windows paths).
 * @param {string[]} lines
 * @param {{minLines?: number, minLength?: number}} [opts]
 * @returns {{lines: string[], prefix: string|null, legend: string|null}}
 */
export function foldPaths(lines, opts = {}) {
  const minLines = opts.minLines ?? SQUEEZE_DEFAULTS.foldMinLines;
  const minLength = opts.minLength ?? SQUEEZE_DEFAULTS.foldMinLength;
  /** @type {Map<string, Set<number>>} */
  const seen = new Map();
  lines.forEach((line, i) => {
    for (const m of line.matchAll(PATH_DIR)) {
      const p = m[0];
      const sep = /^[A-Za-z]:\\/.test(p) ? "\\" : "/";
      let parts = 0;
      for (let k = 0; k < p.length; k++) {
        if (p[k] !== sep) continue;
        if (++parts < 3 || k + 1 < minLength) continue; // root + at least two directories
        const pre = p.slice(0, k + 1);
        const set = seen.get(pre) ?? new Set();
        set.add(i);
        seen.set(pre, set);
      }
    }
  });
  let best = null;
  let bestScore = FOLD_MIN_SAVING - 1;
  for (const [pre, set] of seen) {
    if (set.size < minLines) continue;
    // Characters saved: each line loses the prefix but gains `…/`; the legend costs its length.
    const score = set.size * (pre.length - 2) - (pre.length + 12);
    if (score > bestScore || (score === bestScore && best && pre.length > best.length)) {
      best = pre;
      bestScore = score;
    }
  }
  if (!best) return { lines, prefix: null, legend: null };
  const sep = best.endsWith("\\") ? "\\" : "/";
  const folded = lines.map((line) =>
    line.replace(PATH_DIR, (m) => (m.startsWith(best) ? `…${sep}${m.slice(best.length)}` : m)),
  );
  return { lines: folded, prefix: best, legend: `[…${sep} = ${best}]` };
}

// ── 6. JSON ───────────────────────────────────────────────────────────────────────────

/**
 * Structural JSON pruning: every key kept; arrays longer than `maxArray` keep the first
 * `keepArray` items and `"… N more"`; strings longer than `maxString` keep that many characters
 * and `…(+N chars)`; values nested `maxDepth` deep become `"{… N keys}"` / `"[… N items]"`.
 * @param {unknown} value
 * @param {{maxArray?: number, keepArray?: number, maxString?: number, maxDepth?: number}} [opts]
 * @returns {unknown}
 */
export function pruneJson(value, opts = {}) {
  const o = { ...SQUEEZE_DEFAULTS.json, ...opts };
  const walk = (v, depth) => {
    if (typeof v === "string")
      return v.length > o.maxString
        ? `${v.slice(0, o.maxString)}…(+${v.length - o.maxString} chars)`
        : v;
    if (v === null || typeof v !== "object") return v;
    if (depth >= o.maxDepth)
      return Array.isArray(v) ? `[… ${v.length} items]` : `{… ${Object.keys(v).length} keys}`;
    if (Array.isArray(v)) {
      const long = v.length > o.maxArray;
      const kept = (long ? v.slice(0, o.keepArray) : v).map((x) => walk(x, depth + 1));
      if (long) kept.push(`… ${v.length - o.keepArray} more`);
      return kept;
    }
    // fromEntries defines own properties, so a "__proto__" key survives as data.
    return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, walk(x, depth + 1)]));
  };
  return walk(value, 0);
}

// Tighter settings tried in turn when pruned JSON is still over the budget.
const JSON_LADDER = [
  SQUEEZE_DEFAULTS.json,
  { maxArray: 3, keepArray: 2, maxString: 100, maxDepth: 5 },
  { maxArray: 2, keepArray: 1, maxString: 60, maxDepth: 4 },
  { maxArray: 1, keepArray: 1, maxString: 40, maxDepth: 3 },
  { maxArray: 1, keepArray: 0, maxString: 20, maxDepth: 2 },
];

/** The parsed value when the whole text is one JSON object or array, else undefined. */
function parseWholeJson(text) {
  const t = text.trim();
  if (!((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))))
    return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

// ── 8. budget ─────────────────────────────────────────────────────────────────────────

const omitted = (n) => `[… ${plural(n, "line")} omitted]`;

/**
 * Keep items by priority (ties: earlier first) while the joined output stays within
 * `budget` tokens, in original order, with an omission marker in every gap. Items at MUST are
 * kept even when they alone exceed the budget.
 * @param {Item[]} items
 * @param {number} budget
 * @returns {{lines: string[], kept: Set<number>}}
 */
function fitBudget(items, budget) {
  const size = items.map((it) => bytes(render(it)) + 1);
  const pre = [0];
  for (const it of items) pre.push(pre[pre.length - 1] + it.n);
  const gapCost = (a, b) => {
    const n = pre[b] - pre[a + 1];
    return n > 0 ? bytes(omitted(n)) + 1 : 0;
  };
  const limit = budget * 4 + 1; // bytes, counting the newline after the last line
  const kept = [];
  let total = gapCost(-1, items.length);
  const tryAdd = (i, force) => {
    let lo = 0;
    let hi = kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (kept[mid] < i) lo = mid + 1;
      else hi = mid;
    }
    const a = lo > 0 ? kept[lo - 1] : -1;
    const b = lo < kept.length ? kept[lo] : items.length;
    const delta = gapCost(a, i) + size[i] + gapCost(i, b) - gapCost(a, b);
    if (!force && total + delta > limit) return;
    kept.splice(lo, 0, i);
    total += delta;
  };
  const order = items.map((_, i) => i).sort((x, y) => items[y].prio - items[x].prio || x - y);
  for (const i of order) if (items[i].prio >= P.must) tryAdd(i, true);
  for (const i of order) if (items[i].prio < P.must) tryAdd(i, false);
  // A blank line beside a gap only pads the marker; folding it into the gap never costs bytes.
  const set = new Set(kept);
  const shown = kept.filter((i) => items[i].kind !== "blank" || (set.has(i - 1) && set.has(i + 1)));
  const out = [];
  let prev = -1;
  for (const i of [...shown, items.length]) {
    const n = pre[i] - pre[prev + 1];
    if (n > 0) out.push(omitted(n));
    if (i < items.length) out.push(render(items[i]));
    prev = i;
  }
  return { lines: out, kept: new Set(shown) };
}

// ── the pipeline ──────────────────────────────────────────────────────────────────────

/**
 * Squeeze command output for an agent: evidence kept, noise folded, optionally fitted to a
 * token budget.
 * @param {string} text
 * @param {{budget?: number, keepContext?: number}} [opts]
 * @returns {{text: string, stats: {inTokens: number, outTokens: number, savedPct: number,
 *   lines: {in: number, out: number}, kept: {errors: number, warnings: number}}}}
 */
export function squeeze(text, opts = {}) {
  const raw = String(text ?? "");
  const budget = opts.budget && opts.budget > 0 ? opts.budget : null;
  const inLines = raw ? raw.replace(/\r?\n$/, "").split("\n").length : 0;
  const finish = (out, errors = 0, warnings = 0) => {
    const inTokens = estimateTokens(raw);
    const outTokens = estimateTokens(out);
    return {
      text: out,
      stats: {
        inTokens,
        outTokens,
        savedPct: inTokens ? Math.round((1 - outTokens / inTokens) * 1000) / 10 : 0,
        lines: { in: inLines, out: out ? out.split("\n").length : 0 },
        kept: { errors, warnings },
      },
    };
  };

  const json = parseWholeJson(stripAnsi(raw));
  if (json !== undefined) {
    let out = "";
    for (const settings of JSON_LADDER) {
      out = JSON.stringify(pruneJson(json, settings));
      if (!budget || estimateTokens(out) <= budget) break;
    }
    return finish(out);
  }

  const lines = cleanLines(raw);
  const { recs, runner } = markEvidence(lines, opts);
  let items = buildItems(recs, runner);
  items = runsOf(items);
  items = templatesOf(items);
  items = familiesOf(items, SQUEEZE_DEFAULTS.familyMin);
  items = tidyBlanks(items);
  const edge = SQUEEZE_DEFAULTS.headTail;
  items.forEach((it, i) => {
    if (i < edge || i >= items.length - edge) it.prio = Math.max(it.prio, P.edge);
  });
  const folded = foldPaths(items.map((it) => it.base));
  if (folded.legend) {
    items.forEach((it, i) => {
      it.base = folded.lines[i];
    });
    items.unshift(item(folded.legend, { kind: "note", prio: P.must, lock: true }));
  }

  let outLines = items.map(render);
  /** @type {Set<number>|null} */
  let keptIdx = null;
  if (budget && estimateTokens(outLines.join("\n")) > budget)
    ({ lines: outLines, kept: keptIdx } = fitBudget(items, budget));
  const count = (list, cls) => list.filter((x) => x.cls === cls).length;
  // Squeezing must never cost tokens: a tiny output comes back clean but otherwise as it was.
  const plain = lines.join("\n");
  const out = outLines.join("\n");
  if (bytes(out) >= bytes(plain) && (!budget || estimateTokens(plain) <= budget))
    return finish(plain, count(recs, "error"), count(recs, "warning"));
  const shown = keptIdx ? items.filter((_, i) => keptIdx.has(i)) : items;
  return finish(out, count(shown, "error"), count(shown, "warning"));
}

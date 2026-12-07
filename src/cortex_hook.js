// forge cortex hooks — the AMBIENT layer. Turns raw Claude Code hook events (edits, bash
// runs, user prompts) into the correction episodes the orchestrator consumes, with zero
// commands from the developer. Signal detection is PURE (over a normalized event log) so
// it's unit-testable; the shell hooks just append events and call processSession on Stop.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { BRAND } from "./brand.js";
import { recordContradiction, recordMistake } from "./cortex.js";
import { redactSecrets } from "./secrets.js";
import { contentHash, slug } from "./util.js";

// One naming rule for every per-session artifact (event log, git baseline, gate marker,
// last-intent) — the sanitized sid plus an extension, all under .forge/sessions/ so one
// prune sweep ages them together.
export const sessionPath = (root, sid, ext = "jsonl") =>
  join(root, ".forge", "sessions", `${String(sid).replace(/[^A-Za-z0-9_-]/g, "_")}.${ext}`);

const sessionFile = (root, sid) => sessionPath(root, sid);

/** Every string leaf of an event, secret-redacted; structure and non-strings untouched. An
 *  edited file's path keeps the key-format rules but not the entropy one: a random temp or
 *  cache folder name is not a credential, and a masked path can no longer be shown relative
 *  to the repository. */
const redactEvent = (v, key) =>
  typeof v === "string"
    ? redactSecrets(v, { entropy: key !== "file" })
    : Array.isArray(v)
      ? v.map((x) => redactEvent(x))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactEvent(x, k)]))
        : v;

/** Append one normalized event to a session's log (called by capture hooks). Prompts and
 *  shell commands are the user's raw text — a pasted `GITHUB_TOKEN=…` or an
 *  `Authorization: Bearer …` curl used to land verbatim on disk — so every string is
 *  redacted BEFORE it is written (the signals read verbs like `npm test`/`git revert`,
 *  which redaction never touches). */
export function appendSessionEvent(root, sid, event) {
  if (!event) return;
  const path = sessionFile(root, sid);
  mkdirSync(join(root, ".forge", "sessions"), { recursive: true });
  appendFileSync(path, `${JSON.stringify(redactEvent(event))}\n`);
}

export function readSession(root, sid) {
  const path = sessionFile(root, sid);
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line)); // a single corrupt line must not lose the whole session log
    } catch {}
  }
  return out;
}

export function clearSession(root, sid) {
  const path = sessionFile(root, sid);
  if (existsSync(path)) rmSync(path);
}

const REVERT_RE = /\bgit\s+(revert|reset\s+--hard|checkout\s+--|restore)\b/;
// One grammar with deja.js: the command must BE a test run (start of the command or after a
// shell separator — `echo "run npm test later"` is not one) and keep its exit code (`npm test
// || true` proves nothing).
const TEST_RE =
  /(^|[\n;&|]\s*)(npx\s+|pnpm\s+|yarn\s+)?(npm\s+(run\s+)?test|node\s+--test|jest|vitest|pytest|go\s+test|cargo\s+test)\b/;
const MASKED_RE = /\|\|\s*(true|:)\b|;\s*(true|exit\s+0)\b/;
/** Is this shell command a test run that keeps its own exit status? @param {string} command */
export const isTestRun = (command) =>
  TEST_RE.test(String(command ?? "")) && !MASKED_RE.test(command);
// An end-to-end suite run (`npm run e2e`, `pnpm test:e2e`, `npx playwright test`, `cypress
// run`), same position rule as TEST_RE, env assignments allowed in front. The completion
// gate takes a passing one as test evidence, and all it sees is the WHOLE command's exit
// status. So the run counts only when that status IS the suite's: the e2e invocation is the
// last thing the command runs, followed by nothing but its own arguments and redirections.
// `npm run e2e; echo "exit=$?"`, `npm run e2e || echo failed`, `npm run e2e > log; cat log`
// and `npm run e2e &` all exit 0 on a failing suite; `npm run e2e | tail` hands the status
// to `tail`; `x || npm run e2e` may never run it; `--list`/`--help` run no test at all.
const E2E_RE =
  /(^|[\n;&|]\s*)(\w+=\S*\s+)*((npx|bunx|pnpm\s+exec|pnpm\s+dlx|yarn)\s+)?((npm|pnpm|yarn|bun)\s+(run\s+)?(test:)?e2e\b|playwright\s+test\b|cypress\s+run\b)/g;
const PIPED_RE = /(^|[^|])\|(?!\|)/;
// `>f`, `2>&1`, `&>f`, `>>f`, `<f`: redirections leave the exit status alone.
const REDIRECT_RE = /(?:\d*|&)>>?\s*(?:&\s*(?:\d+|-)|[^\s;&|<>()`]+)|\d*<\s*[^\s;&|<>()`]+/g;
// Quoted arguments (`--grep "a|b"`) are data. A double-quoted string holding `$` or a
// backtick could run a substitution, so it is left in and judged like the rest.
const QUOTED_RE = /'[^']*'|"(?:[^"\\$`]|\\.)*"/g;
const NO_RUN_FLAG_RE = /(^|\s)(--list|--help|-h|--version|-V|--pass-with-no-tests)(?=[\s=]|$)/;

/** Is this shell command a real end-to-end test run whose exit status is the command's own?
 *  (The completion gate accepts a passing one as test evidence.) @param {string} command */
export const isE2eRun = (command) => {
  const c = String(command ?? "")
    .trim()
    .replace(QUOTED_RE, '""');
  if (MASKED_RE.test(c) || PIPED_RE.test(c) || c.includes("||")) return false;
  const last = [...c.matchAll(E2E_RE)].pop();
  if (!last) return false;
  const tail = c.slice((last.index ?? 0) + last[0].length).replace(REDIRECT_RE, " ");
  return !/[;&|\n()`]/.test(tail) && !NO_RUN_FLAG_RE.test(tail);
};
// Negation must be corrective, not incidental ("no problem"); require a corrective verb.
const NEG_RE = /\b(undo|revert|that'?s\s+wrong|not\s+what|you\s+broke|regression|wrong\s+again)\b/i;

/** The corrective phrase a person's message uses ("undo", "thats wrong", …), folded to one
 *  spelling, or "" when the message corrects nothing. @param {string} text */
export function correctionPhrase(text) {
  const m = NEG_RE.exec(String(text ?? ""));
  return m ? m[1].toLowerCase().replace(/'/g, "").replace(/\s+/g, " ") : "";
}

// A cheap signature of a failing run's output. Line numbers, hex addresses, timings, and
// temp paths are normalized out so "the same failure" hashes the same across runs even as
// surrounding noise shifts — this is what lets us catch a same-error doom loop.
//
// It hashes the WHOLE normalized output (head + tail for very long runs), not the first 800
// characters: a test runner prints a long, identical passing header before the failure, so a
// head-only signature made three DIFFERENT failures one loop (review C10). Numbers are still
// collapsed, which is what keeps a re-run of the same failure stable across timings and
// counts — the documented cost is that two failures differing only in digits share a
// signature.
const SIG_HEAD = 8000;
const SIG_TAIL = 56000;

function outputSignature(text) {
  const raw = String(text);
  const bounded =
    raw.length > SIG_HEAD + SIG_TAIL
      ? `${raw.slice(0, SIG_HEAD)}\n…\n${raw.slice(-SIG_TAIL)}`
      : raw;
  const norm = bounded
    .toLowerCase()
    .replace(/0x[0-9a-f]+/g, "0xADDR")
    .replace(/\b\d+(\.\d+)?(ms|s)\b/g, "T")
    .replace(/:\d+:\d+/g, ":L:C")
    .replace(/\b\d+\b/g, "N")
    .replace(/\/tmp\/\S+/g, "/tmp/X")
    .replace(/\s+/g, " ")
    .trim();
  return norm ? contentHash(norm).slice(0, 12) : "";
}

/** The tools that change one file: they count together for the edit-loop nudge. */
export const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * A failed shell call (Claude Code's PostToolUseFailure, which is the ONLY place a non-zero
 * Bash exit arrives there) as the same `bash` event a capture logs, or null. Without it the
 * session log never held a Claude Code failure, so the identical-failure check and the
 * fail → edit → pass lesson signal were blind on that host. An interrupt or a refused
 * permission says nothing about the command, so it is not logged.
 * @param {any} hook
 */
export function failureEvent(hook) {
  if (hook?.tool_name !== "Bash" || hook.is_interrupt === true) return null;
  if (hook.failure_type === "permission_denied") return null;
  const res = hook.tool_response;
  const text = [
    typeof hook.error === "string" ? hook.error : hook.error?.message,
    typeof res === "string" ? res : res?.stderr,
    typeof res === "object" ? res?.stdout : "",
  ]
    .filter((x) => typeof x === "string" && x)
    .join("\n");
  const code = [hook.exitCode, res?.exitCode, res?.exit_code].find((x) => typeof x === "number");
  const parsed = /\b(?:exit code|exited with code)\s+(\d+)/i.exec(text);
  const exitCode = code ?? (parsed ? Number(parsed[1]) : 1);
  return {
    type: "bash",
    command: String(hook.tool_input?.command ?? ""),
    exitCode: exitCode === 0 ? 1 : exitCode,
    ...(text ? { outputSig: outputSignature(text) } : {}),
  };
}

// One spelling per file, so `src/a.js`, `./src/a.js` and `/repo/src/a.js` are one file.
const fileKey = (root, file) => (root ? resolve(root, String(file)) : String(file));
const shownPath = (root, file) => {
  if (!root) return String(file);
  const rel = relative(root, resolve(root, String(file)));
  return rel && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel)
    ? rel.split(sep).join("/")
    : String(file);
};

/**
 * The edit-loop nudge (LangChain's LoopDetectionMiddleware): how often THIS session has
 * edited `file`, counted from the session events, where Edit, MultiEdit, Write and
 * NotebookEdit of one path count together and shell calls never dilute the count. It speaks
 * on every `threshold`-th edit (4, 8, …) and is silent in between, so each crossing is said
 * once with no state beyond the log itself. Pure; `threshold` 0 turns it off.
 * @param {{type?: string, file?: string}[]} events the session log, this edit included
 * @param {string} file the file just edited
 * @param {{threshold?: number, root?: string}} [opts]
 */
export function editLoopAdvisory(events, file, { threshold = 4, root = "" } = {}) {
  const t = Number.isFinite(threshold) && threshold >= 0 ? Math.floor(threshold) : 4;
  if (!t || !file) return "";
  const key = fileKey(root, file);
  const n = events.filter(
    (e) => e?.type === "edit" && e.file && fileKey(root, e.file) === key,
  ).length;
  if (n < t || n % t !== 0) return "";
  return `${BRAND.brand} loop check — You have edited ${shownPath(root, file)} ${n} times in this session. Consider reconsidering your approach: re-read the error and the task, and change approach rather than make another small variation.`;
}

/** The edit-loop threshold from FORGE_LOOP_THRESHOLD: default 4, `0` off, junk → 4. */
export function loopThreshold(env = process.env) {
  const raw = String(env.FORGE_LOOP_THRESHOLD ?? "").trim();
  return /^\d+$/.test(raw) ? Number(raw) : 4;
}

/** Normalize a raw hook payload into a compact event, or null if it carries no signal. */
export function classifyEvent(hook) {
  const tool = hook.tool_name;
  const inp = hook.tool_input ?? {};
  if (EDIT_TOOLS.has(tool)) {
    return { type: "edit", file: inp.file_path ?? inp.notebook_path ?? "" };
  }
  if (tool === "Bash") {
    const exitCode = hook.exitCode;
    const failed = typeof exitCode === "number" && exitCode !== 0;
    // BOTH streams: jest, mocha and tsc print their failures on stderr, so a stdout-only
    // signature never saw them and those loops were invisible (review C10).
    const res = hook.tool_response;
    const out = [typeof res === "string" ? res : "", res?.stdout, res?.stderr, hook.output]
      .filter((x) => typeof x === "string" && x)
      .join("\n");
    return {
      type: "bash",
      command: inp.command ?? "",
      exitCode,
      // Only carry a signature for FAILED runs — that's all the doom-loop check needs.
      ...(failed && out ? { outputSig: outputSignature(out) } : {}),
    };
  }
  if (hook.hook_event_name === "UserPromptSubmit" || typeof hook.prompt === "string") {
    return { type: "prompt", text: hook.prompt ?? "" };
  }
  return null;
}

/**
 * Scan a session's normalized events and emit correction episodes. Signals are grouped
 * PER FILE so the cross-family gate works (a lone thrash never fires; test-fail-then-pass
 * on a file that was also edited does). Reverts become contradiction episodes.
 * @returns {{kind:string, context:object, signals?:{signal:string}[], episodeId:string, nowDay:number}[]}
 */
export function detectEpisodes(events, { nowDay = 0 } = {}) {
  const sig = new Map(); // file -> Set(signal)
  const editCount = new Map();
  const recentEdits = [];
  const contradictions = [];
  let sawTestFail = false;
  let failFiles = new Set();
  const add = (file, s) => {
    if (!file) return;
    if (!sig.has(file)) sig.set(file, new Set());
    sig.get(file).add(s);
  };

  for (const e of events) {
    if (e.type === "edit" && e.file) {
      const n = (editCount.get(e.file) ?? 0) + 1;
      editCount.set(e.file, n);
      if (n >= 2) add(e.file, "S2"); // edited again this session = self-correction
      if (n >= 3) add(e.file, "S3"); // thrash
      recentEdits.push(e.file);
      if (sawTestFail) failFiles.add(e.file);
    } else if (e.type === "bash") {
      if (isTestRun(e.command)) {
        if (typeof e.exitCode === "number" && e.exitCode !== 0) sawTestFail = true;
        else if (e.exitCode === 0 && sawTestFail) {
          for (const f of failFiles) add(f, "S1"); // fail → edit → pass, same files
          sawTestFail = false;
          failFiles = new Set();
        }
      }
      if (REVERT_RE.test(e.command)) contradictions.push({ files: recentEdits.slice(-3) });
    } else if (e.type === "prompt" && NEG_RE.test(e.text)) {
      const f = recentEdits.at(-1);
      if (f) add(f, "S5"); // weak; never fires alone (gate), needs a co-occurring signal
    }
  }

  let seq = 0;
  const episodes = [];
  for (const [file, signals] of sig) {
    episodes.push({
      kind: "mistake",
      context: { files: [file], symbols: [] },
      signals: [...signals].map((s) => ({ signal: s })),
      episodeId: `ep_m${seq++}_${slug(file)}`,
      nowDay,
    });
  }
  for (const c of contradictions) {
    episodes.push({
      kind: "contradiction",
      context: { files: c.files, symbols: [] },
      episodeId: `ep_c${seq++}`,
      nowDay,
    });
  }
  return episodes;
}

/**
 * Doom-loop breaker (self-correction #5). The shell guard catches the SAME action repeated;
 * this catches the subtler loop the paper names — different edits that keep producing the SAME
 * test failure. When one failure signature recurs ≥ `threshold` times, the agent is stuck: halt
 * and escalate with a diagnosis rather than burning more attempts. Pure + advisory.
 * @returns {{loop:boolean, signature?:string, count?:number, files?:string[]}}
 */
export function detectDoomLoop(events, { threshold = 3 } = {}) {
  const counts = new Map(); // outputSig -> occurrences
  const filesAround = new Map(); // outputSig -> Set(files edited between failures)
  let editsSinceFail = [];
  for (const e of events) {
    if (e.type === "edit" && e.file) {
      editsSinceFail.push(e.file);
    } else if (e.type === "bash" && e.outputSig) {
      counts.set(e.outputSig, (counts.get(e.outputSig) ?? 0) + 1);
      const set = filesAround.get(e.outputSig) ?? new Set();
      for (const f of editsSinceFail) set.add(f);
      filesAround.set(e.outputSig, set);
      editsSinceFail = [];
    }
  }
  let worst = null;
  for (const [sig, count] of counts) {
    if (count >= threshold && (!worst || count > worst.count)) {
      worst = { signature: sig, count, files: [...(filesAround.get(sig) ?? [])] };
    }
  }
  return worst ? { loop: true, ...worst } : { loop: false };
}

/** The advisory string for a detected doom loop (empty when there's no loop). */
export function doomLoopAdvisory(events, opts = {}) {
  const r = detectDoomLoop(events, opts);
  if (!r.loop) return "";
  // A configured advisor (Claude Code's advisor tool) is exactly for this moment; the caller
  // passes the hint so this stays pure over the events.
  const hint =
    typeof opts.advisorHint === "string" && opts.advisorHint ? ` ${opts.advisorHint}` : "";
  const where = r.files.length ? ` around ${r.files.slice(0, 5).join(", ")}` : "";
  // Only claim edits were made when some were: with nothing edited between the runs, the
  // honest advice is "re-running is not a fix", not "different edits aren't fixing it".
  const what = r.files.length
    ? "Different edits aren't fixing it."
    : "Nothing was edited between the runs — re-running without changing anything cannot fix it.";
  return `Forge Cortex — doom loop: the SAME test failure has recurred ${r.count}× this session${where}. ${what} Stop, find the root cause (re-read the failing assertion and the code it exercises), or ask a human — don't keep patching.${hint} Isolate it: check the inputs and the log, question the assumption you keep testing, then change one thing at a time (skill: debug-method).`;
}

/** Drive the orchestrator from a session's events (called by the Stop hook). */
export function processSession(root, events, nowDay = 0) {
  return detectEpisodes(events, { nowDay }).map((ep) =>
    ep.kind === "contradiction"
      ? recordContradiction(root, ep)
      : recordMistake(root, { ...ep, signals: ep.signals ?? [] }),
  );
}

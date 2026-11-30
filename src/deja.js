// forge deja — anti-repetition memory. The user's "why do I keep re-doing solved
// tasks across sessions" root cause: a session's solved-task trace is thrown away at
// clearSession unless a MISTAKE fired (cortex only mints on correction episodes). So a
// clean, first-try success leaves no durable memory — the next session starts blind.
//
// Two halves, both reuse the shipped PCM machinery (no new protocol, no new kind):
//   1. recordSessionSummary — at Stop, mint ONE `summary` claim (existing KIND) whose
//      body is a deterministic, secret-redacted gist of the session (first prompt +
//      files touched). If the session's own tests passed, attach ONE `test.run` confirm
//      outcome — so `val` (ledger.js) separates solved-AND-verified from merely-attempted.
//   2. dejaLookup — rank prior summary/lesson/diagnosis claims for a new task with the
//      SAME Eq.3 retrieve() the ledger query uses (rel × rec × val). A hit above the
//      noise floor surfaces as a one-line preflight advisory. With `forge ledger sync`
//      the summaries travel between machines, so anti-repetition works across surfaces.
//
// Kill switch FORGE_DEJA=0 (read here and in the cortex hook). Best-effort everywhere:
// a failure to summarize or look up must never break a Stop hook or a CLI command.
//
// Jev memory (src/jev_memory.js, opt-in) decides three things here: which retrieved hit is
// replayed (episodic), what the Stop-time prune archives (forgetting), and whether repeated
// verified work becomes a skill (procedural, src/jev_skills.js). Off, all three are the
// rubric's, unchanged.
import { BRAND } from "./brand.js";
import { chooseReplay, jevMemoryOn, judgeForgetting } from "./jev_memory.js";
import { promoteSkills } from "./jev_skills.js";
import { claimText, mintClaim, outcomeRecord, retrieve, val } from "./ledger.js";
import {
  appendEvidence,
  loadClaims,
  pruneLedger,
  putClaim,
  recordUse,
  reindex,
  repoLedger,
} from "./ledger_store.js";
import { promptTask } from "./prompt_wrappers.js";
import { redactSecrets } from "./secrets.js";
import { epochDay, gitAuthor } from "./util.js";

/** Durable, task-shaped claim kinds worth checking for a repeat (summaries of solved
 *  work, corrected-behavior lessons, doom-loop diagnoses). Ephemeral kinds (facts,
 *  edges, fingerprints) are not "have I done this task before" memory. */
export const DEJA_KINDS = ["summary", "lesson", "diagnosis"];

/** RELEVANCE below which a hit is noise, not a déjà vu. The gate is the `rel` term, not the
 *  whole Eq. 3 score: score() also carries recency, validity and scope, so a symbol-scoped
 *  lesson scored ≥ 0.5 no matter what the prompt said and the old total-score floor (0.39)
 *  fired an unrelated `parseConfig` lesson on EVERY prompt, including "translate the README
 *  into French" (review C8). Relevance is the only term that answers "have I done THIS task
 *  before": 0.5 means at least half the prompt's content words appear in the remembered task
 *  (or a 4-token-shingle Jaccard that high). Ties are still ordered by the full score. */
export const DEJA_REL_FLOOR = 0.5;

// Same test-command grammar cortex_hook.js keys its S1 signal on — a passing run here
// is exactly what "this session's work was verified" means. Kept local (one small
// regex) so deja is a self-contained leaf module.
const TEST_RE =
  /(^|[\n;&|]\s*)(npx\s+|pnpm\s+|yarn\s+)?(npm\s+(run\s+)?test|node\s+--test|jest|vitest|pytest|go\s+test|cargo\s+test)\b/;
// A command whose failure is swallowed proves nothing: `npm test || true` exits 0 whatever
// the suite did. (With the old bare-word regex, `echo "run npm test later"` also counted as
// a verified session — the mint attached a test.run confirm to a session that ran no tests.)
const MASKED_RE = /\|\|\s*(true|:)\b|;\s*(true|exit\s+0)\b/;

/** Did this command actually RUN a test suite, with its exit code intact? */
const isTestRun = (command) => TEST_RE.test(command) && !MASKED_RE.test(command);

// Turns the host injects rather than a person typing: a background task finishing, a
// scheduled check-in, a PR notification, another agent's hand-back. In a long cloud
// session these can be the only "prompts" left, and a summary minted from one records
// the wrapper as solved work ("<task-notification> <task-type>queued-remote-…"), which
// then comes back as a déjà-vu hit on the next notification.
// A bare slash command is no task either: it names a command, not the work.

/** Was this prompt injected by the host, or a bare slash command, not a task a person typed? */
export const isHarnessPrompt = (text) =>
  promptTask(text) === "" && String(text ?? "").trim() !== "";

/**
 * Distill a session's normalized event log into a deterministic summary body, or null
 * when there is nothing worth remembering (no prompt and no edits). The gist is the
 * first prompt a person typed (host-injected notifications are skipped), secret-redacted (redactSecrets — one truth, two verbs) and
 * whitespace-collapsed; files are the sorted unique edit targets. `tested` reports
 * whether a test command exited 0 this session (drives the confirm outcome, NOT the body
 * — verification must be evidence, never a self-asserted flag).
 * @param {{type?:string, text?:string, file?:string, command?:string, exitCode?:number}[]} events
 * @returns {{text:string, files:string[], tested:boolean}|null}
 */
export function buildSummary(events = []) {
  const files = [
    ...new Set(events.filter((e) => e.type === "edit" && e.file).map((e) => e.file)),
  ].sort();
  // The task text of the first prompt a person typed: a command contributes its arguments only.
  const first = events
    .filter((e) => e.type === "prompt" && typeof e.text === "string")
    .map((e) => promptTask(e.text))
    .find(Boolean);
  const gist = first ? redactSecrets(first).replace(/\s+/g, " ").trim().slice(0, 280) : "";
  if (!gist && !files.length) return null;
  const text = gist || `touched ${files.join(", ")}`;
  const tested = events.some(
    (e) => e.type === "bash" && e.exitCode === 0 && isTestRun(e.command || ""),
  );
  return { text, files, tested };
}

/**
 * Mint one `summary` claim for a finished session and persist it into the repo ledger.
 * Best-effort: returns {ok:false, reason} instead of throwing, so a Stop hook is never
 * broken by a summarization failure. Two sessions with the identical (gist, files)
 * converge on ONE content-addressed claim — repeated identical work consolidates its
 * evidence rather than duplicating. A passing test run attaches a single `test.run`
 * confirm outcome (ref = the session id) so retrieval can rank verified work above
 * merely-attempted work.
 * @param {string} root repo root
 * @param {string} sid session id (used as the evidence ref)
 * @param {object[]} events the session's normalized events
 * @param {number} [nowDay] mint day (epoch days)
 * @param {{llm?: boolean, call?: (payload: object) => object}} [opts] Jev opt-in and an
 *   injectable transport (tests) for the forgetting and procedural layers
 * @returns {{ok:boolean, reason?:string, id?:string, tested?:boolean}}
 */
export function recordSessionSummary(root, sid, events, nowDay = epochDay(), { llm, call } = {}) {
  try {
    const s = buildSummary(events);
    if (!s) return { ok: false, reason: "nothing to summarize" };
    const dir = repoLedger(root);
    const minted = mintClaim({
      kind: "summary",
      body: { files: s.files, text: s.text },
      scope: { level: "repo" },
      provenance: { agent: "deja", author: gitAuthor() },
      t: nowDay,
    });
    if (!minted.ok)
      return {
        ok: false,
        reason: "reason" in minted ? minted.reason : "mint failed",
      };
    const put = putClaim(dir, minted.claim);
    if (!put.ok) return put;
    if (s.tested) {
      const o = outcomeRecord({
        oracle: "test.run",
        result: "confirm",
        ref: `session:${sid}`,
        author: gitAuthor(),
        t: nowDay,
      });
      if (o.ok) appendEvidence(dir, minted.claim.id, o.outcome);
    }
    // Session-end housekeeping (the murāja'a job): archive what this ledger's own history
    // says will not be served again (ledger_retention.js — never-served claims, and live ones
    // idle past the longest comeback), so the ledger the next prompt reads stays bounded.
    // Nothing is deleted; new evidence un-archives a claim. With Jev's forgetting layer on,
    // Jev re-judges that plan (keeps what is still useful, archives what no longer is).
    const judge = jevMemoryOn("forgetting", { root, llm })
      ? (claims, plan, uses, day) =>
          judgeForgetting(claims, plan, uses, day, { root, llm, call, once: true })
      : undefined;
    pruneLedger(dir, nowDay, { judge });
    reindex(dir, nowDay);
    // Procedural layer: repeated, test-confirmed work may become a skill (at most one per
    // session; only when Jev is confident). Its own failure never fails the summary.
    if (jevMemoryOn("procedural", { root, llm }))
      try {
        promoteSkills(root, { llm, call, nowDay, auto: true, tau: DEJA_REL_FLOOR });
      } catch {}
    return { ok: true, id: minted.claim.id, tested: s.tested };
  } catch (err) {
    if (process.env.FORGE_DEBUG === "1")
      process.stderr.write(`forge deja: ${err?.message ?? err}\n`);
    return { ok: false, reason: String(err?.message ?? err) };
  }
}

/**
 * Rank prior task-shaped claims for a new task, via the SAME Eq.3 retrieve() the ledger
 * query uses (relevance × recency × validity). Pure over the supplied claim set — no fs,
 * unit-testable with in-memory claims.
 * @param {any[]} claims live claims (loadClaims output)
 * @param {string} task the task about to be started
 * @param {{nowDay?:number, budget?:number}} [opts]
 * @returns {{claim:any, score:number, rel:number}[]}
 */
export function dejaLookup(claims, task, { nowDay = 0, budget = 5 } = {}) {
  const kinds = new Set(DEJA_KINDS);
  const pool = (claims ?? []).filter((c) => kinds.has(c.kind));
  return retrieve(String(task ?? ""), pool, { nowDay, budget });
}

/** Load the repo ledger and rank it for a task (the fs-backed wrapper around
 *  dejaLookup). Best-effort: an unreadable ledger yields no hits, never a throw. */
export function dejaFromLedger(root, task, { nowDay = epochDay(), budget = 5 } = {}) {
  try {
    return dejaLookup(loadClaims(repoLedger(root)), task, { nowDay, budget });
  } catch {
    return [];
  }
}

/**
 * The one-line advisory for the top hit, or "" when it is below the relevance floor (so an
 * unrelated task stays silent). "verified" appears only when the claim carries a
 * confirming oracle outcome (val > 0.5 — a fresh, evidence-free summary sits exactly at
 * the 0.5 prior).
 * @param {{claim:any, score:number, rel:number}} [top] the highest-ranked hit
 * @param {number} [nowDay]
 * @returns {string}
 */
export function dejaLine(top, nowDay = 0, jevP = null) {
  // With Jev's verdict the gate is its probability (≥ 0.5 — the caller only passes a hit Jev
  // chose); without it, the rubric's relevance floor.
  if (!top || (jevP == null && (top.rel ?? 0) < DEJA_REL_FLOOR)) return "";
  const { claim } = top;
  const verified = val(claim, nowDay) > 0.5;
  // provenance.t is an epoch day; a bare day number means nothing to a reader.
  const day = Number(claim.provenance?.t);
  const seen =
    Number.isFinite(day) && day > 0
      ? ` on ${new Date(day * 86_400_000).toISOString().slice(0, 10)}`
      : "";
  const gist = claimText(claim).replace(/\s+/g, " ").trim().slice(0, 120);
  const jev = jevP == null ? "" : ` (jev p=${Number(jevP).toFixed(2)})`;
  return `${BRAND.brand} déjà vu — similar task seen${seen}${verified ? " (verified)" : ""}${jev}: ${gist}`;
}

/**
 * Full best-effort advisory for a task: kill-switch check (FORGE_DEJA=0), load, rank,
 * format. Returns "" for a disabled switch, an empty or host-injected query, no hits, or
 * any failure —
 * safe to call from a hook or a preflight path.
 * With Jev's episodic layer on, Jev chooses which of the top hits (if any) to replay; a
 * failed call leaves the relevance-floor rubric in charge.
 * @param {string} root
 * @param {string} task
 * @param {number} [nowDay]
 * @param {{llm?: boolean, call?: (payload: object) => object, parsed?: boolean}} [opts]
 * @returns {string}
 */
export function dejaAdvisory(root, task, nowDay = epochDay(), { llm, call, parsed } = {}) {
  if (process.env.FORGE_DEJA === "0") return "";
  // `parsed`: the caller already reduced the prompt to its task text (the hook does), so it is
  // not parsed a second time — `/cmd /login is broken` must keep "/login is broken".
  if (!parsed) task = promptTask(task);
  if (!task || !String(task).trim()) return "";
  try {
    const hits = dejaFromLedger(root, task, { nowDay, budget: 3 });
    const pick = chooseReplay(task, hits, { root, llm, call, floor: DEJA_REL_FLOOR });
    const top = pick ? hits[pick.index] : hits[0];
    const line = pick ? (top ? dejaLine(top, nowDay, pick.p) : "") : dejaLine(top, nowDay);
    // Only a surfaced hit counts as use; a hit below the relevance floor was never shown.
    if (line) recordUse(repoLedger(root), [top.claim.id], { via: "deja", t: nowDay });
    return line;
  } catch {
    return "";
  }
}

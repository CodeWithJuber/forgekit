// The UI checks' evidence in the project ledger: the project's design fingerprint stored as a
// `fingerprint` claim (the design gate's "home"), interaction verdicts recorded as `behavioral`
// evidence on it, and the completion gate's stamp of a design or visual verdict (./gate.js).
// The checks themselves (./uicheck.js, ./uifingerprint.js, ./uivisual.js, ./uiinteract.js) do
// not import this module, so they run without the ledger; the full command line hands it to
// the uicheck command (./cli/uicheck.js), and a package that ships the checks alone gates
// slop-only and records nothing.
import { BRAND, commandLine } from "./brand.js";
import { mintClaim, outcomeRecord } from "./ledger.js";
import { appendEvidence, loadClaims, putClaim, reindex, repoLedger } from "./ledger_store.js";
import { fingerprintFiles, hasDesignSignal } from "./uifingerprint.js";
import { contentHash, epochDay, gitAuthor } from "./util.js";

// The day number claims and evidence are dated with, for a caller that mints through this module.
export { epochDay };

/** @typedef {import("./uifingerprint.js").Fingerprint} Fingerprint */
/** @typedef {import("./uifingerprint.js").ThemeTokens} ThemeTokens */

/**
 * Extract the project fingerprint from `files` and store it as a `fingerprint`
 * claim. Content-addressed: the same UI surface mints the same id on every machine,
 * so teammates converge on one claim instead of duplicating. An EMPTY vector is
 * refused (nothing is written): stored as "home", it would fail every later `design`
 * run against a design system with no features.
 * @param {string} root @param {string[]} files
 * @param {{t?:number, theme?:ThemeTokens|null}} [opts] `theme`: see fingerprintText —
 *   mint with the same theme `design` gates with, or token utilities won't match.
 * @returns {{ok:true, id:string, existed:boolean, fingerprint:Fingerprint}|{ok:false, reason:string}}
 */
export function mintProjectFingerprint(root, files, { t = 0, theme = null } = {}) {
  const fingerprint = fingerprintFiles(root, files, { theme });
  if (!hasDesignSignal(fingerprint))
    return {
      ok: false,
      reason:
        "insufficient-signal: nothing stored — an empty vector is not a design system; mint from the files that carry the styles, and name the theme with --theme <file> if discovery misses it",
    };
  const minted = mintClaim({
    kind: "fingerprint",
    body: fingerprint,
    scope: { level: "repo" },
    provenance: { agent: "uicheck", author: gitAuthor() },
    t,
  });
  if (!minted.ok) return { ok: false, reason: "reason" in minted ? minted.reason : "mint failed" };
  const dir = repoLedger(root);
  const put = putClaim(dir, minted.claim);
  if (!put.ok) return { ok: false, reason: put.reason ?? "putClaim failed" };
  reindex(dir, t);
  return { ok: true, id: minted.claim.id, existed: Boolean(put.existed), fingerprint };
}

/**
 * The stored project fingerprint (latest live `fingerprint` claim), or null on a
 * greenfield repo — the gate then runs slop-only (spec §2).
 * @param {string} root
 * @returns {Fingerprint|null}
 */
export function loadProjectFingerprint(root) {
  const live = loadClaims(repoLedger(root)).filter((c) => c.kind === "fingerprint" && !c.tombstone);
  if (!live.length) return null;
  live.sort((a, b) => (b.provenance?.t ?? 0) - (a.provenance?.t ?? 0) || (a.id < b.id ? -1 : 1));
  return live[0].body;
}

/**
 * Express an interaction verdict in the ledger's evidence vocabulary: a `behavioral` outcome
 * that confirms (pass) or contradicts (fail) the design claim. The ref is content-addressed
 * on the checks so re-running the same verdict is idempotent (appendEvidence dedupes).
 * @param {string} url
 * @param {{pass:boolean, checks:any[]}} verdict
 * @param {{author?:string, t?:number}} [opts] `t` defaults to TODAY: a verdict recorded at
 *   epoch day 0 decays to nothing the moment it lands, so five failing UI runs moved val by
 *   0.0000 (review C11).
 */
export function verdictOutcome(
  url,
  verdict,
  { author = `${BRAND.cli}-uiinteract`, t = epochDay() } = {},
) {
  const ref = `ui-interact:${url}#${contentHash(JSON.stringify(verdict?.checks ?? []))}`;
  return outcomeRecord({
    oracle: "behavioral",
    result: verdict?.pass ? "confirm" : "contradict",
    ref,
    author,
    t,
  });
}

/**
 * Record an interaction verdict as evidence on the project's design (`fingerprint`) claim. No
 * claim yet → a no-op with guidance (mirrors `uicheck visual`), never an error.
 * @param {string} root
 * @param {string} url
 * @param {{pass:boolean, checks:any[]}} verdict
 * @param {{author?:string, t?:number}} [opts]
 * @returns {{recorded:boolean, claimId?:string, reason?:string}}
 */
export function recordInteraction(
  root,
  url,
  verdict,
  { author = `${BRAND.cli}-uiinteract`, t = epochDay() } = {},
) {
  const dir = repoLedger(root);
  const claim = loadClaims(dir).find((c) => c.kind === "fingerprint" && !c.tombstone);
  if (!claim)
    return {
      recorded: false,
      reason: `no project fingerprint claim — mint one with \`${commandLine("uicheck")} fingerprint <ui files> --mint\``,
    };
  const o = verdictOutcome(url, verdict, { author, t });
  if (!o.ok) return { recorded: false, reason: "reason" in o ? o.reason : "invalid outcome" };
  const a = appendEvidence(dir, claim.id, o.outcome);
  return a?.ok ? { recorded: true, claimId: claim.id } : { recorded: false, reason: a?.reason };
}

/**
 * The completion gate's UI evidence: a design or visual verdict bound to the current code
 * state (see recordUiCheck in ./gate.js, loaded only when a verdict is recorded).
 * @param {string} cwd
 * @param {{check: string, pass: boolean, files?: string[]}} stamp
 * @returns {Promise<boolean>}
 */
export async function recordUiCheck(cwd, stamp) {
  return (await import("./gate.js")).recordUiCheck(cwd, stamp);
}

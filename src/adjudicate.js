// forge adjudicate — the substrate's ONE shared "LLM proposes, checks verify" primitive.
// The whitepaper's load-bearing rule (Panickssery et al. C12; tabayyun, 49:6) is that a
// model is never its own judge: it may PROPOSE, but an external check arbitrates. This module
// supplies only the proposer half — a cheap, opt-in, fail-safe model call — while each faculty
// keeps its deterministic rubric as the judge and reconciles the two (verify, don't trust).
//
// Design contract (identical to src/cortex_distill.js, generalized so all faculties share it):
//   - OPT-IN. Off by default (FORGE_LLM!=1) → callers keep their deterministic result and this
//     module is never invoked. Behavior is byte-identical to the pre-LLM substrate.
//   - FAIL-SAFE. Any error/timeout/garble/secret → returns null. A null NEVER changes a verdict.
//   - ZERO-DEP. Access is a `claude -p` CLI shell-out; the runner is injectable so the pure
//     prompt/parse/verify logic is fully testable without the CLI or the network.
import { execFileSync, spawnSync } from "node:child_process";
import { repairJson, strictJson } from "./json_repair.js";
import { buildHttpRunner as httpRunner } from "./llm.js";
import { record } from "./metrics.js";
import { MODELS, resolveTierModel } from "./model_tiers.js";
import { envModelOverride } from "./providers.js";
import { hasSecret } from "./secrets.js";

/**
 * Is the LLM proposer layer active for this call? Explicit opt-in wins; env is the default.
 * @param {{llm?:boolean}} [opts]
 */
export function llmEnabled(opts = {}) {
  if (typeof opts.llm === "boolean") return opts.llm;
  return process.env.FORGE_LLM === "1";
}

let _claudeChecked = false;
let _claudeAvail = false;
function hasClaude() {
  if (!_claudeChecked) {
    _claudeChecked = true;
    try {
      const r = spawnSync("which", ["claude"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: "pipe",
      });
      _claudeAvail = r.status === 0;
    } catch {
      _claudeAvail = false;
    }
  }
  return _claudeAvail;
}

/**
 * The concrete model id a runner sends for `model`. An ANTHROPIC_MODEL/FORGE_MODEL override is
 * honored verbatim, and so is a literal id; a tier key resolves to the newest model of its family
 * in the catalog the environment reaches (a custom gateway's /v1/models, else the Anthropic Models
 * API with ANTHROPIC_API_KEY), falling back to the shipped snapshot id (model_tiers).
 * @param {string} model tier key (haiku/sonnet/opus/fable) or a literal model id
 * @param {{root?: string|null, fetchImpl?: Function, env?: Record<string, string|undefined>}} [opts]
 *   test seams for the catalog lookup
 * @returns {string}
 */
export function runnerModel(model, { root = process.cwd(), fetchImpl, env } = {}) {
  const override = envModelOverride();
  if (override) return override;
  if (!MODELS[model]) return model;
  return resolveTierModel(model, { root, fetchImpl, env })?.id ?? MODELS[model].id;
}

/** Build an injectable LLM runner. Tries direct HTTP when `claude` CLI is unavailable
 *  or when FORGE_LLM_HTTP=1. Falls back to `claude -p` otherwise. The model id is resolved on
 *  the FIRST call, not here: building a runner stays free on the hook path, and the catalog
 *  lookup rides along with the (much slower) model call it precedes. */
export function buildRunner({ model = "haiku", timeoutMs = 20000 } = {}) {
  /** @type {string|null} */
  let resolved = null;
  const modelId = () => (resolved ??= runnerModel(model));
  if (process.env.FORGE_LLM_HTTP === "1" || !hasClaude()) {
    return (prompt) => httpRunner({ model: modelId(), timeoutMs })(prompt);
  }
  return (prompt) =>
    execFileSync("claude", ["-p", "--model", modelId()], {
      input: prompt,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["pipe", "pipe", "ignore"],
    });
}

/**
 * Extract the FIRST balanced JSON object from model output, or null. The old greedy
 * `/\{[\s\S]*\}/` spanned from the first brace to the LAST one, so a reply with two objects, or
 * with a stray brace in the prose around it ("the {config} object"), parsed as nothing at all
 * and the proposal was silently dropped. Brace counting is string-aware — a brace inside a JSON
 * string never opens or closes an object — and a candidate that does not parse is skipped, not
 * grown. Only when NO candidate parses does `repairJson` (src/json_repair.js) try the named
 * almost-JSON repairs; `repair: false` is the strict scan alone.
 * @param {unknown} text
 * @param {{repair?: boolean}} [opts]
 */
export function extractJson(text, { repair = true } = {}) {
  return findJson(text, repair)?.value ?? null;
}

function findJson(text, repair) {
  const value = strictJson(text);
  if (value !== null) return { value, repairs: [] };
  return repair ? repairJson(text, { arrays: false }) : null;
}

/**
 * Longest failure reason `adjudicate` hands to `onFail`, in characters. Hand-set: room for an
 * HTTP status or a one-line runner error, short enough to sit in a route result and one line of
 * human output.
 */
export const FAIL_REASON_MAX_CHARS = 200;

/** A runner error as a short reason that is safe to print: capped, and withheld if secret-like. */
function failReason(err) {
  const msg = String(err?.message ?? err ?? "").trim() || "runner failed";
  if (hasSecret(msg)) return "runner failed (message withheld: it looks like a secret)";
  return msg.slice(0, FAIL_REASON_MAX_CHARS);
}

/**
 * Run one adjudication: send `prompt`, parse+validate the reply, refuse secrets both ways.
 * The proposer half only — the caller must still verify the returned value against ground truth.
 * A reply that needed a JSON repair is validated exactly like a clean one, and counted: one
 * `json_repair` line in `<root>/.forge/metrics.jsonl` (outcome accepted / rejected, the repairs).
 * `onFail` (optional) is told why, once, whenever the result is null — so a caller can say why a
 * requested proposal fell back instead of falling back silently. It never changes the result.
 * @template T
 * @param {{prompt:string, parse:(obj:any)=>(T|null), run?:(p:string)=>string, root?:string,
 *   onFail?:(reason:string)=>void}} spec
 * @returns {T|null} the validated proposal, or null on ANY failure (caller keeps deterministic).
 */
export function adjudicate({ prompt, parse, run = buildRunner(), root = process.cwd(), onFail }) {
  /** @type {{value?: any, reason?: string}} */
  let out;
  try {
    out = attempt({ prompt, parse, run, root });
  } catch (err) {
    if (process.env.FORGE_DEBUG === "1")
      process.stderr.write(`forge adjudicate: ${err?.message ?? err}\n`);
    out = { reason: failReason(err) };
  }
  if (out.reason !== undefined && typeof onFail === "function") {
    try {
      onFail(out.reason);
    } catch (err) {
      // A broken callback must not break the fail-safe contract: the result is still null.
      if (process.env.FORGE_DEBUG === "1")
        process.stderr.write(`forge adjudicate onFail: ${err?.message ?? err}\n`);
    }
  }
  return out.value ?? null;
}

/** One adjudication attempt: the validated value, or the reason there is none. May throw. */
function attempt({ prompt, parse, run, root }) {
  if (hasSecret(prompt)) return { reason: "prompt held back: it contains a secret" }; // never send a secret to the model
  const raw = run(prompt);
  if (hasSecret(raw)) return { reason: "reply held back: it contains a secret" }; // never trust a reply that leaked one back
  const found = findJson(raw, true);
  if (found == null) return { reason: "no JSON in the reply" };
  const parsed = parse(found.value) ?? null;
  if (found.repairs.length)
    record(root, {
      stage: "json_repair",
      outcome: parsed == null ? "rejected" : "accepted",
      repairs: found.repairs,
    });
  return parsed == null ? { reason: "reply rejected by the parser" } : { value: parsed };
}

import { clamp01 } from "./util.js";

/** Coerce an unknown model field to a number in [0,1], or null if it isn't one. */
export function asUnit(v) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? clamp01(n) : null;
}

/** Coerce an unknown model field to a trimmed, length-capped string (empty → ""). */
export function asText(v, cap = 200) {
  return String(v ?? "")
    .trim()
    .slice(0, cap);
}

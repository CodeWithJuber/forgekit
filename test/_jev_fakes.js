// Shared by the Jev memory tests: a temporary project folder, a Jev stand-in that answers from
// a function (no network), typed answers, and claims minted into a fixture's repo ledger.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintClaim, outcomeRecord } from "../src/ledger.js";
import { appendEvidence, putClaim, repoLedger } from "../src/ledger_store.js";

export const fixture = () => mkdtempSync(join(tmpdir(), "jev-memory-"));

/** A Jev stand-in: answers every question with pick(key, question, payload) and records
 *  each payload it was sent. */
export function fakeJev(pick) {
  /** @type {any[]} */
  const calls = [];
  const call = (payload) => {
    calls.push(payload);
    return {
      model: "jev-1.14.0",
      answers: Object.fromEntries(
        Object.entries(payload.questions).map(([k, q]) => [k, pick(k, q, payload)]),
      ),
      usage: { input_tokens: 321 },
    };
  };
  return Object.assign(call, { calls });
}
export const noulOf = (p) => ({ type: "noul", noul: p });
export const choiceOf = (pick, confidence) => ({
  type: "choice",
  choice: pick,
  confidence,
  probabilities: { [pick]: confidence },
});

/** Mint a claim into a fixture's repo ledger (optionally with `confirm` test.run outcomes). */
export function put(root, kind, body, { t = 100, confirm = 0 } = {}) {
  const m = mintClaim({ kind, body, scope: { level: "repo" }, provenance: { agent: "test" }, t });
  assert.ok(m.ok, "mint");
  const claim = /** @type {any} */ (m).claim;
  putClaim(repoLedger(root), claim);
  for (let i = 0; i < confirm; i++) {
    const o = outcomeRecord({
      oracle: "test.run",
      result: "confirm",
      ref: `session:s${t}-${i}`,
      author: "test",
      t: t + i,
    });
    assert.ok(o.ok);
    appendEvidence(repoLedger(root), claim.id, /** @type {any} */ (o).outcome);
  }
  return claim;
}

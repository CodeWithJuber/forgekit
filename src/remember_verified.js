// `forge remember` with Jev's semantic layer in front. It lives apart from src/jev_memory.js
// because storing a fact needs the brain store (fact files, the inlined AGENTS.md index, the
// ledger shadow), while deciding about one does not: the memory library keeps verifyFact and
// supersede, and only this module writes the fact.
import { brainStore, buildIndex, remember } from "./brain.js";
import { supersede, verifyFact } from "./jev_memory.js";
import { recordUse, repoLedger } from "./ledger_store.js";
import { epochDay } from "./util.js";

/**
 * `forge remember` with the semantic layer in front: verify, then store (brain.remember +
 * its repo-ledger shadow). transient → refused unless `force`; duplicate → not stored
 * again, the existing fact's use is recorded; supersede → stored, and the contradicted fact
 * is moved to the attic (reversible — new evidence restores it) with cause "superseded".
 * Off (or `force`), this is exactly brain.remember.
 * @param {string} root
 * @param {string} name
 * @param {string} body
 * @param {{force?: boolean, llm?: boolean, call?: (payload: object) => object,
 *   nowDay?: number}} [opts]
 * @returns {{ok: boolean, refused?: boolean, duplicate?: boolean, slug?: string,
 *   reason?: string, superseded?: any, contradicts?: any, kept?: string,
 *   check: ReturnType<typeof verifyFact>|null}}
 */
export function rememberVerified(
  root,
  name,
  body,
  { force = false, llm, call, nowDay = epochDay() } = {},
) {
  const check = force ? null : verifyFact(root, { name, text: body }, { llm, call, nowDay });
  const pText = check?.p == null ? "" : ` (p=${check.p.toFixed(2)})`;
  // `refused` is the one refusal a caller may override (`force`); the reason carries no
  // CLI-only hint, so each surface says how in its own terms.
  if (check?.verdict === "transient")
    return { ok: false, refused: true, reason: `${check.reason}${pText}`, check };
  if (check?.verdict === "duplicate" && check.nearest) {
    recordUse(repoLedger(root), [check.nearest.id], { via: "jev-memory", t: nowDay });
    return {
      ok: true,
      duplicate: true,
      slug: check.nearest.name ?? name,
      reason: `already known as "${check.nearest.name ?? check.nearest.id.slice(0, 8)}" — ${check.reason}${pText}`,
      check,
    };
  }
  const store = brainStore(root);
  const res = remember(store, name, body);
  if (!res.ok) return { ...res, check };
  const sup = supersede(root, check, name, nowDay);
  if (sup.archived) {
    buildIndex(store);
    return { ...res, superseded: check?.nearest, check };
  }
  if (sup.kept) return { ...res, contradicts: check?.nearest, kept: sup.kept, check };
  return { ...res, check };
}

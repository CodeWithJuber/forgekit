// Clarify before answering: mizan-mind's rule as pure functions.
//
// When wording has several plausible meanings, compute the COMPLETE answer under each one.
// If they agree, give the common answer. If the choice changes the result, ask the shortest
// question that separates the alternatives. Never guess.
//   consensus          compares the answers and groups the meanings by answer value.
//   clarificationTree  builds the yes/no question tree with the minimum expected number of
//                      questions to reach ONE answer value (not one meaning). The search is
//                      exact: memoised over subsets of the remaining meanings, never greedy.
//   decideOrAsk        ANSWER when all agree, ASK with the tree's first question otherwise,
//                      DEFER when no candidate question can separate two different answers.
// The CI adapter below is ci.py's four nested meanings of "needs attention", with threshold
// questions in boundary order, plus a certificate in the shared envelope (kind "clarify").
//
// [ESTABLISHED by census in test/certify_clarify.test.js] the search equals an exhaustive tree
// enumeration on 400 seeded instances; all 32 presence patterns of the five non-success CI
// statuses resolve every intended meaning; the kit's 30 complete retrospective snapshots agree on
// 22. [INFERENCE] the v2 prospective numbers (8 of 16, 64 intents with 32 questions) are
// reproduced on a cohort rebuilt from the paper's description; the raw file is not in the kit.

/** @typedef {null | boolean | number | string | unknown[] | { [k: string]: unknown }} JsonValue  checked at run time by canonical() */
/** @typedef {{ id: string, answer: (evidence: any) => JsonValue }} Meaning */
/** @typedef {{ id: string, text: string, splits: (meaningId: string) => boolean }} Question */
/** @typedef {{ answer: JsonValue, meanings: string[] }} AnswerGroup */
/**
 * @typedef {{ answer: JsonValue, meanings: string[] }
 *   | { unresolved: AnswerGroup[], meanings: string[] }
 *   | { question: { id: string, text: string }, meanings: string[], yes: TreeNode, no: TreeNode }} TreeNode
 */
/**
 * @typedef {{ verdict: "ANSWER", answer: JsonValue }
 *   | { verdict: "ASK", question: { id: string, text: string }, next: { yes: Decision, no: Decision } }
 *   | { verdict: "DEFER", reason: string, candidates: AnswerGroup[] }} Decision
 */

/** Subsets are bitmasks, so the exact search is bounded to this many meanings. */
export const MAX_MEANINGS = 20;

// ---------------------------------------------------------------- answers as values

/** @param {unknown} v */
const isPlainObject = (v) => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * Canonical text of a JSON value (object keys sorted), so answers compare by value.
 * Anything that is not a complete JSON value is refused: it cannot be compared honestly.
 * @param {unknown} v
 * @returns {string}
 */
function canonical(v) {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new TypeError("A meaning's answer must be a finite number");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isPlainObject(v)) {
    const o = /** @type {Record<string, unknown>} */ (v);
    const body = Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`);
    return `{${body.join(",")}}`;
  }
  throw new TypeError(
    "A meaning's answer must be a JSON value (null, boolean, number, string, array, plain object)",
  );
}

/** Ids that name object machinery, so they can never key a byMeaning map faithfully. */
const RESERVED_IDS = new Set(["__proto__", "constructor", "prototype"]);

/** @param {unknown} meanings @returns {Meaning[]} */
function checkMeanings(meanings) {
  if (!Array.isArray(meanings) || meanings.length === 0)
    throw new TypeError("Supply a non-empty array of meanings");
  const seen = new Set();
  for (const m of meanings) {
    if (!m || typeof m.id !== "string" || m.id === "" || typeof m.answer !== "function")
      throw new TypeError("Each meaning needs a non-empty string id and an answer function");
    if (RESERVED_IDS.has(m.id)) throw new TypeError(`Meaning id "${m.id}" is reserved`);
    if (seen.has(m.id)) throw new TypeError(`Meaning id "${m.id}" repeats`);
    seen.add(m.id);
  }
  return meanings;
}

/**
 * Run every meaning once on the evidence.
 * @param {Meaning[]} meanings
 * @param {unknown} evidence
 */
function evaluate(meanings, evidence) {
  const ids = meanings.map((m) => m.id);
  const values = meanings.map((m) => m.answer(evidence));
  const keys = values.map(canonical);
  /** @type {Map<string, number[]>} */
  const byKey = new Map();
  keys.forEach((k, i) => {
    const group = byKey.get(k);
    if (group) group.push(i);
    else byKey.set(k, [i]);
  });
  return { ids, values, keys, groups: [...byKey.values()] };
}

/**
 * Compare the complete answers of every meaning on the evidence.
 * @param {Meaning[]} meanings  `{ id, answer(evidence) }`, ids unique.
 * @param {unknown} evidence    Passed to every answer function unchanged.
 * @returns {{ agree: boolean, answer?: JsonValue, byMeaning: Record<string, JsonValue>, groups: string[][] }}
 *   `groups` holds the ids with the same answer, in first-appearance order. `answer` is present
 *   only when every meaning agrees.
 */
export function consensus(meanings, evidence) {
  return summarize(evaluate(checkMeanings(meanings), evidence));
}

/** @param {ReturnType<typeof evaluate>} ev */
function summarize(ev) {
  // An ordinary object (callers compare it as one), written with defineProperty so no id can
  // reach a prototype setter even if the reserved-id check were bypassed.
  /** @type {Record<string, JsonValue>} */
  const byMeaning = {};
  ev.ids.forEach((id, i) => {
    Object.defineProperty(byMeaning, id, {
      value: ev.values[i],
      writable: true,
      enumerable: true,
      configurable: true,
    });
  });
  const groups = ev.groups.map((g) => g.map((i) => ev.ids[i]));
  if (groups.length === 1) return { agree: true, answer: ev.values[0], byMeaning, groups };
  return { agree: false, byMeaning, groups };
}

// ---------------------------------------------------------------- the exact search

/** @param {unknown} questions @param {string[]} ids @returns {{ q: Question, mask: number }[]} */
function checkQuestions(questions, ids) {
  if (!Array.isArray(questions)) throw new TypeError("questions must be an array");
  const seen = new Set();
  return questions.map((q) => {
    if (
      !q ||
      typeof q.id !== "string" ||
      typeof q.text !== "string" ||
      typeof q.splits !== "function"
    )
      throw new TypeError("Each question needs a string id, a string text and a splits function");
    if (seen.has(q.id)) throw new TypeError(`Question id "${q.id}" repeats`);
    seen.add(q.id);
    let mask = 0;
    ids.forEach((id, i) => {
      const yes = q.splits(id);
      if (typeof yes !== "boolean")
        throw new TypeError(`Question "${q.id}" must answer true or false for meaning "${id}"`);
      if (yes) mask |= 1 << i;
    });
    return { q, mask };
  });
}

/** @param {unknown} prior @param {string[]} ids @returns {number[]} */
function checkPrior(prior, ids) {
  if (prior === undefined) return ids.map(() => 1);
  if (!isPlainObject(prior)) throw new TypeError("prior must map meaning ids to weights");
  const p = /** @type {Record<string, unknown>} */ (prior);
  for (const k of Object.keys(p))
    if (!ids.includes(k)) throw new RangeError(`prior names an unknown meaning "${k}"`);
  const weights = ids.map((id) => {
    const w = p[id];
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0)
      throw new RangeError(`prior weight for "${id}" must be a finite number >= 0`);
    return w;
  });
  if (!(weights.reduce((a, b) => a + b, 0) > 0)) throw new RangeError("prior weights sum to zero");
  return weights;
}

/** @param {number} mask @param {number} n */
const members = (mask, n) => {
  const out = [];
  for (let i = 0; i < n; i++) if (mask & (1 << i)) out.push(i);
  return out;
};

/**
 * @param {ReturnType<typeof evaluate>} ev
 * @param {{ questions?: Question[], prior?: Record<string, number> }} opts
 */
function search(ev, opts) {
  const n = ev.ids.length;
  if (n > MAX_MEANINGS)
    throw new RangeError(`The exact search handles at most ${MAX_MEANINGS} meanings`);
  const questions = checkQuestions(opts.questions ?? [], ev.ids);
  const weights = checkPrior(opts.prior, ev.ids);
  const total = weights.reduce((a, b) => a + b, 0);
  const eps = 1e-12 * total;
  const groupOf = new Map(ev.keys.map((k, i) => [i, k]));

  // best(S) = 0 when S holds one answer value; otherwise
  // min over questions that split S of  weight(S) + best(S ∩ yes) + best(S \ yes),
  // ties broken by the smaller worst case, then by question order. Both parts compose, so the
  // lexicographic minimum is exact by induction on |S|.
  /** @type {Map<number, { cost: number, worst: number, pick: number }>} */
  const memo = new Map();
  /** @param {number} S */
  const best = (S) => {
    const hit = memo.get(S);
    if (hit) return hit;
    const idx = members(S, n);
    let result = { cost: 0, worst: 0, pick: -1 };
    if (new Set(idx.map((i) => groupOf.get(i))).size > 1) {
      const mass = idx.reduce((a, i) => a + weights[i], 0);
      /** @type {{ cost: number, worst: number, pick: number } | null} */
      let found = null;
      questions.forEach(({ mask }, qi) => {
        const yes = S & mask;
        const no = S & ~mask;
        if (yes === 0 || no === 0) return;
        const a = best(yes);
        const b = best(no);
        const cost = mass + a.cost + b.cost;
        const worst = 1 + Math.max(a.worst, b.worst);
        if (!found || cost < found.cost - eps || (cost <= found.cost + eps && worst < found.worst))
          found = { cost, worst, pick: qi };
      });
      if (found) result = found;
    }
    memo.set(S, result);
    return result;
  };

  /** @type {number[]} */
  const depth = new Array(n).fill(0);
  let resolvable = true;
  /** @param {number} S @param {number} d @returns {TreeNode} */
  const build = (S, d) => {
    const idx = members(S, n);
    const ids = idx.map((i) => ev.ids[i]);
    const { pick } = best(S);
    if (pick >= 0) {
      const { q, mask } = questions[pick];
      return {
        question: { id: q.id, text: q.text },
        meanings: ids,
        yes: build(S & mask, d + 1),
        no: build(S & ~mask, d + 1),
      };
    }
    for (const i of idx) depth[i] = d;
    /** @type {Map<string, AnswerGroup>} */
    const groups = new Map();
    for (const i of idx) {
      const g = groups.get(ev.keys[i]);
      if (g) g.meanings.push(ev.ids[i]);
      else groups.set(ev.keys[i], { answer: ev.values[i], meanings: [ev.ids[i]] });
    }
    if (groups.size === 1) return { answer: ev.values[idx[0]], meanings: ids };
    resolvable = false;
    return { unresolved: [...groups.values()], meanings: ids };
  };
  const tree = build(2 ** n - 1, 0);
  const expectedQuestions = depth.reduce((a, d, i) => a + weights[i] * d, 0) / total;
  return { tree, expectedQuestions, worstCase: Math.max(...depth), resolvable };
}

/**
 * The question tree with the minimum expected number of questions needed to reach a single
 * answer value, under a uniform prior or the given one.
 * @param {Meaning[]} meanings  The meanings that remain possible.
 * @param {unknown} evidence
 * @param {{ questions?: Question[], prior?: Record<string, number> }} [opts]
 *   `questions`: candidate yes/no questions; `splits(meaningId)` is true when a user who
 *   intends that meaning would answer yes. `prior`: a non-negative weight per meaning id.
 * @returns {{ tree: TreeNode, expectedQuestions: number, worstCase: number, resolvable: boolean }}
 *   `resolvable` is false when some pair of meanings with different answers is split by no
 *   question; that leaf lists the candidate answers instead of choosing one.
 */
export function clarificationTree(meanings, evidence, opts = {}) {
  return search(evaluate(checkMeanings(meanings), evidence), opts);
}

/** @param {TreeNode} node @returns {Decision} */
function toDecision(node) {
  if ("question" in node)
    return {
      verdict: "ASK",
      question: { ...node.question },
      next: { yes: toDecision(node.yes), no: toDecision(node.no) },
    };
  if ("unresolved" in node)
    return {
      verdict: "DEFER",
      reason: "No candidate question separates the remaining meanings, and their answers differ",
      candidates: node.unresolved,
    };
  return { verdict: "ANSWER", answer: node.answer };
}

/**
 * The common answer, or the first question of the optimal clarification tree. Never a guess.
 * @param {Meaning[]} meanings
 * @param {unknown} evidence
 * @param {{ questions?: Question[], prior?: Record<string, number> }} [opts]
 * @returns {Decision}  ASK carries `next.yes` / `next.no`: the decision after each reply.
 *   The field is `next`, not `then`: an object with a `then` property is treated as a
 *   promise-like value by `await` (Biome's noThenProperty).
 */
export function decideOrAsk(meanings, evidence, opts = {}) {
  const ev = evaluate(checkMeanings(meanings), evidence);
  if (ev.groups.length === 1) return { verdict: "ANSWER", answer: ev.values[0] };
  return toDecision(search(ev, opts).tree);
}

// ---------------------------------------------------------------- the CI adapter

/** The five non-success job statuses, in boundary order (ci.py ALPHABET[1:6]). */
export const CI_STATUSES = Object.freeze([
  "failure",
  "timed_out",
  "action_required",
  "cancelled",
  "skipped",
]);
const KNOWN_STATUSES = new Set(["success", ...CI_STATUSES]);
// Boundary k adds these statuses to meaning k-1 (ci.py MEANINGS: failure ⊂ +timed_out and
// action_required ⊂ +cancelled ⊂ +skipped).
const BOUNDARIES = [["failure"], ["timed_out", "action_required"], ["cancelled"], ["skipped"]];
const MEANING_IDS = ["strict", "plus-timeouts", "plus-cancelled", "plus-skipped"];

/** @param {Iterable<string>} statuses */
const asSet = (statuses) => (statuses instanceof Set ? statuses : new Set(statuses));

/**
 * The four nested meanings of "does at least one job need attention?". Evidence is the set of
 * job statuses present in a complete snapshot (a Set or any iterable).
 * @type {ReadonlyArray<Readonly<{ id: string, statuses: readonly string[], answer: (s: Iterable<string>) => boolean }>>}
 */
export const CI_MEANINGS = Object.freeze(
  MEANING_IDS.map((id, k) => {
    const statuses = Object.freeze(BOUNDARIES.slice(0, k + 1).flat());
    return Object.freeze({
      id,
      statuses,
      /** @param {Iterable<string>} present */
      answer: (present) => {
        const set = asSet(present);
        return statuses.some((s) => set.has(s));
      },
    });
  }),
);
const CI_BY_ID = new Map(CI_MEANINGS.map((m) => [m.id, m]));

/**
 * Threshold questions, one per boundary, in boundary order. For nested meanings each one
 * splits the meanings before its boundary (no) from those at or after it (yes).
 * @type {ReadonlyArray<Readonly<{ id: string, text: string, statuses: readonly string[], splits: (id: string) => boolean }>>}
 */
export const CI_QUESTIONS = Object.freeze(
  [
    ["count-timed-out-action-required", "timed-out or action-required jobs"],
    ["count-cancelled", "cancelled jobs"],
    ["count-skipped", "skipped jobs"],
  ].map(([id, what], i) => {
    const statuses = Object.freeze([...BOUNDARIES[i + 1]]);
    return Object.freeze({
      id,
      text: `Should ${what} count as needing attention?`,
      statuses,
      /** @param {string} meaningId */
      splits: (meaningId) => {
        const m = CI_BY_ID.get(meaningId);
        if (!m) throw new RangeError(`Unknown CI meaning "${meaningId}"`);
        return statuses.every((s) => m.statuses.includes(s));
      },
    });
  }),
);
const CI_QUESTION_BY_ID = new Map(CI_QUESTIONS.map((q) => [q.id, q]));

/**
 * The status set of one CI snapshot, or the reason it must DEFER. Mirrors ci.py job_oracle:
 * the snapshot must be complete, non-empty, count-consistent, with unique job ids and known
 * conclusions. A neutral job counts as success for this question.
 * @param {unknown} run  `{ complete, total_count, jobs: [{ id, conclusion }] }`
 * @returns {{ ok: true, statuses: Set<string> } | { ok: false, reason: string }}
 */
export function ciStatusSet(run) {
  if (!isPlainObject(run)) return { ok: false, reason: "The snapshot is not an object" };
  const r = /** @type {Record<string, any>} */ (run);
  const rows = r.jobs;
  if (!Array.isArray(rows) || rows.length === 0)
    return { ok: false, reason: "The snapshot has no job rows" };
  if (r.complete !== true) return { ok: false, reason: "The snapshot is not marked complete" };
  if (rows.length !== r.total_count)
    return { ok: false, reason: "The job rows do not match total_count" };
  const ids = new Set();
  const statuses = new Set();
  for (const row of rows) {
    if (!isPlainObject(row) || !("id" in row)) return { ok: false, reason: "A job row has no id" };
    if (ids.has(row.id)) return { ok: false, reason: "A job id repeats" };
    ids.add(row.id);
    const status = row.conclusion === "neutral" ? "success" : row.conclusion;
    if (!KNOWN_STATUSES.has(status))
      return { ok: false, reason: `Unknown job conclusion ${JSON.stringify(row.conclusion)}` };
    statuses.add(status);
  }
  return { ok: true, statuses };
}

// ---------------------------------------------------------------- the certificate

export const CLARIFY_KIND = "clarify";
export const CLARIFY_VERSION = 1;
export const CLARIFY_CHECKER = Object.freeze({
  name: "clarify.checkClarifyCertificate",
  version: 1,
});
const CI_TABLE = "ci-attention";
const CI_ASSUMPTIONS = Object.freeze([
  "The four declared nested meanings are the only candidates: failure, + timed_out and action_required, + cancelled, + skipped.",
  "The status set comes from a complete, trusted snapshot; a neutral job counts as success.",
  "Every meaning is equally likely (uniform prior) when counting expected questions.",
  "The user answers each question according to the meaning they intend.",
]);
const ENVELOPE_KEYS = [
  "answer",
  "assumptions",
  "checker",
  "kind",
  "question",
  "version",
  "witness",
];

/** @param {unknown} statuses @returns {string[]} sorted, unique, neutral read as success */
function canonicalStatuses(statuses) {
  if (typeof statuses === "string" || !statuses || typeof statuses[Symbol.iterator] !== "function")
    throw new TypeError("Supply the job statuses as an array or a Set");
  const out = new Set();
  for (const s of /** @type {Iterable<unknown>} */ (statuses)) {
    const status = s === "neutral" ? "success" : s;
    if (typeof status !== "string" || !KNOWN_STATUSES.has(status))
      throw new TypeError(`Unknown job status ${JSON.stringify(s)}`);
    out.add(status);
  }
  if (out.size === 0) throw new RangeError("A complete snapshot has at least one job");
  return [...out].sort();
}

/**
 * Certify the CI attention question for one status set: YES or NO when the four meanings
 * agree, ASK with the optimal clarification tree when they do not.
 * @param {Iterable<string>} statuses  Job statuses present in a complete snapshot.
 */
export function certifyCi(statuses) {
  const list = canonicalStatuses(statuses);
  const ev = evaluate(/** @type {Meaning[]} */ ([...CI_MEANINGS]), new Set(list));
  const c = summarize(ev);
  /** @type {Record<string, unknown>} */
  const witness = { byMeaning: c.byMeaning, groups: c.groups };
  let answer = "ASK";
  if (c.agree) answer = c.answer ? "YES" : "NO";
  else {
    const t = search(ev, { questions: /** @type {Question[]} */ ([...CI_QUESTIONS]) });
    witness.tree = t.tree;
    witness.expectedQuestions = t.expectedQuestions;
    witness.worstCase = t.worstCase;
  }
  return {
    kind: CLARIFY_KIND,
    version: CLARIFY_VERSION,
    question: { table: CI_TABLE, statuses: list },
    answer,
    witness,
    assumptions: [...CI_ASSUMPTIONS],
    checker: { ...CLARIFY_CHECKER },
  };
}

/** @param {unknown} a @param {unknown} b */
const same = (a, b) => {
  try {
    return canonical(a) === canonical(b);
  } catch (err) {
    if (err instanceof TypeError) return false; // not JSON, so not equal to a certificate field
    throw err;
  }
};

/**
 * Walk a claimed tree over the meanings `ids`. Throws a reason on the first unsound node.
 * Independent of the search: it checks each question's split against the table and each
 * leaf's answer against the recomputed answers.
 * @param {any} node @param {string[]} ids @param {Record<string, boolean>} byMeaning
 * @param {number} d @param {Record<string, number>} depth
 */
function walkTree(node, ids, byMeaning, d, depth) {
  if (!isPlainObject(node)) throw new Error("a tree node is not an object");
  if (!same(node.meanings, ids)) throw new Error("a tree node lists the wrong meanings");
  if ("question" in node) {
    if (!same(Object.keys(node).sort(), ["meanings", "no", "question", "yes"]))
      throw new Error("a question node has unexpected fields");
    const q = CI_QUESTION_BY_ID.get(node.question?.id);
    if (!q || !same(node.question, { id: q.id, text: q.text }))
      throw new Error("a tree node asks a question the table does not have");
    const yes = ids.filter((id) => q.splits(id));
    const no = ids.filter((id) => !q.splits(id));
    if (yes.length === 0 || no.length === 0) throw new Error("a question does not split its node");
    walkTree(node.yes, yes, byMeaning, d + 1, depth);
    walkTree(node.no, no, byMeaning, d + 1, depth);
    return;
  }
  if (!same(Object.keys(node).sort(), ["answer", "meanings"]))
    throw new Error("a leaf must hold exactly one answer");
  for (const id of ids) {
    if (byMeaning[id] !== node.answer)
      throw new Error("a leaf's answer is wrong for a meaning in it");
    depth[id] = d;
  }
}

/**
 * Re-check a clarify certificate from its question alone. The answers and the tree's soundness
 * are recomputed independently of the witness; optimality is checked against the exact search.
 * @param {unknown} cert
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkClarifyCertificate(cert) {
  try {
    if (!isPlainObject(cert)) throw new Error("the certificate is not an object");
    const c = /** @type {Record<string, any>} */ (cert);
    if (!same(Object.keys(c).sort(), ENVELOPE_KEYS))
      throw new Error("the envelope fields are wrong");
    if (c.kind !== CLARIFY_KIND || c.version !== CLARIFY_VERSION)
      throw new Error("not a clarify certificate of this version");
    if (!same(c.checker, CLARIFY_CHECKER)) throw new Error("the checker does not match");
    if (!same(c.assumptions, CI_ASSUMPTIONS))
      throw new Error("the assumptions do not match the table");
    const q = c.question;
    if (
      !isPlainObject(q) ||
      !same(Object.keys(q).sort(), ["statuses", "table"]) ||
      q.table !== CI_TABLE
    )
      throw new Error("the question does not name the ci-attention table");
    if (!Array.isArray(q.statuses) || !same(canonicalStatuses(q.statuses), q.statuses))
      throw new Error("the statuses are not a canonical status list");
    const present = new Set(q.statuses);
    /** @type {Record<string, boolean>} */
    const byMeaning = Object.create(null);
    for (const m of CI_MEANINGS) byMeaning[m.id] = m.statuses.some((s) => present.has(s));
    const values = new Set(Object.values(byMeaning));
    const w = c.witness;
    if (!isPlainObject(w)) throw new Error("the witness is not an object");
    if (!same(w.byMeaning, byMeaning)) throw new Error("the witness answers are wrong");
    const groups = [...values].map((v) => MEANING_IDS.filter((id) => byMeaning[id] === v));
    if (!same(w.groups, groups)) throw new Error("the witness groups are wrong");
    if (values.size === 1) {
      const want = values.has(true) ? "YES" : "NO";
      if (c.answer !== want) throw new Error(`the meanings agree, so the answer is ${want}`);
      if (!same(Object.keys(w).sort(), ["byMeaning", "groups"]))
        throw new Error("an agreeing witness carries no tree");
      return { ok: true };
    }
    if (c.answer !== "ASK") throw new Error("the meanings disagree, so the answer is ASK");
    if (
      !same(Object.keys(w).sort(), [
        "byMeaning",
        "expectedQuestions",
        "groups",
        "tree",
        "worstCase",
      ])
    )
      throw new Error("an ASK witness carries the tree and its costs");
    /** @type {Record<string, number>} */
    const depth = Object.create(null);
    walkTree(w.tree, [...MEANING_IDS], byMeaning, 0, depth);
    const depths = MEANING_IDS.map((id) => depth[id]);
    const expected = depths.reduce((a, b) => a + b, 0) / depths.length;
    if (w.expectedQuestions !== expected || w.worstCase !== Math.max(...depths))
      throw new Error("the stated costs do not match the tree");
    const optimum = clarificationTree(/** @type {Meaning[]} */ ([...CI_MEANINGS]), present, {
      questions: /** @type {Question[]} */ ([...CI_QUESTIONS]),
    });
    if (expected !== optimum.expectedQuestions || w.worstCase !== optimum.worstCase)
      throw new Error("the tree is sound but not optimal");
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

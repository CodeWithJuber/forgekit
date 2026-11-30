// The engine behind the `choose` command: given options, criteria (weights 1 to 5, and hard musts)
// and a sourced fact per option and criterion, it says which option fits, why the others were
// removed, and how much the pick depends on the weights the person stated. A rubric written in
// prose (global/tools/tech-selector/SKILL.md) is applied differently every time; this applies one
// stated rule the same way twice. Pure: no model, no network, no file system, no clock. The win
// share is sampled from a seeded generator, so one input and one seed give one output.
//
// The score is a weighted mean of values scaled to [0, 1], so the effect of one weight on the
// ranking is linear in the numerator; that is what lets the flips be solved exactly instead of
// searched for. See intent/2026-11-30-choose-decision-engine/spec.md for the derivation.
import { dirichletSample, mulberry32 } from "./mathcore/sample.js";

/** Weight of a criterion an answer names without one. Hand-set: the middle of the 1-to-5 scale. */
export const DEFAULT_WEIGHT = 3;
/**
 * Dirichlet concentration for the win share: draws come from Dirichlet(CONCENTRATION * w).
 * Hand-set, not calibrated: at 4, one standard deviation of a sampled weight share is within 10%
 * of the move that one point on the 1-to-5 scale makes, for 3 to 5 criteria weighted 3 each.
 */
export const CONCENTRATION = 4;
/** Leader's win share at or above which the verdict is "clear". Hand-set, not calibrated. */
export const CLEAR_SHARE = 0.8;
export const MIN_WEIGHT = 1;
export const MAX_WEIGHT = 5;
// Sampled scores this close to the top count as a tie, so float noise never decides a draw.
const TIE = 1e-12;

/**
 * @typedef {{value: boolean|number, source: string|null, checked: string|null, note?: string, own?: true}} Fact
 * @typedef {{id: string, name: string, version: string|null, facts: Record<string, Fact>}} Option
 * @typedef {{id: string, label: string, desc: string|null, type: "boolean"|"number",
 *   higherIsBetter: boolean, weight: number, must: boolean}} Criterion
 */

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const has = (obj, key) => isObject(obj) && Object.hasOwn(obj, key);
// Every read keyed by an option or criterion id goes through here: ids come from people and
// files, and obj["__proto__"] or obj["constructor"] would otherwise reach Object.prototype.
const get = (obj, key) => (has(obj, key) ? obj[key] : undefined);
const show = (x) => {
  const s = JSON.stringify(x);
  return s === undefined ? String(x) : s.length > 80 ? `${s.slice(0, 77)}...` : s;
};

function checkWeight(weight, id) {
  if (typeof weight !== "number" || !(weight >= MIN_WEIGHT && weight <= MAX_WEIGHT))
    throw new Error(
      `weight of "${id}" must be a number from ${MIN_WEIGHT} to ${MAX_WEIGHT}, got ${show(weight)}`,
    );
}

function checkMust(must, id) {
  if (must !== undefined && typeof must !== "boolean")
    throw new Error(`"must" of "${id}" must be true or false, got ${show(must)}`);
}

/** The options to choose between, in the order given: catalog ids, inline objects, or all. */
function pickOptions(decision, cat) {
  const listed = decision.options;
  if (listed !== undefined && !Array.isArray(listed))
    throw new Error("options must be an array of catalog ids or { id, name, facts }");
  const list = listed ?? cat?.options;
  if (!Array.isArray(list))
    throw new Error("no options: list them in the decision or give a catalog");
  const byId = new Map();
  if (cat && Array.isArray(cat.options))
    for (const o of cat.options) if (isObject(o) && typeof o.id === "string") byId.set(o.id, o);
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    let o = entry;
    if (typeof entry === "string") {
      if (!cat) throw new Error(`option "${entry}" is a catalog id, but no catalog was given`);
      o = byId.get(entry);
      if (!o) throw new Error(`unknown option "${entry}": not in catalog "${cat.category}"`);
    } else if (!isObject(entry) || typeof entry.id !== "string" || !entry.id) {
      throw new Error(`each option is a catalog id or { id, name, facts }, got ${show(entry)}`);
    }
    if (seen.has(o.id)) throw new Error(`option "${o.id}" is listed twice`);
    if (o.facts !== undefined && !isObject(o.facts))
      throw new Error(`option "${o.id}": facts must be an object`);
    seen.add(o.id);
    out.push(o);
  }
  if (!out.length) throw new Error("no options to choose from");
  return out;
}

/** The person's ratings, checked: known options, finite numbers. */
function readRatings(ratings, options) {
  if (ratings === undefined) return {};
  if (!isObject(ratings)) throw new Error("ratings must be { <option>: { <criterion>: number } }");
  const ids = new Set(options.map((o) => o.id));
  for (const [optionId, row] of Object.entries(ratings)) {
    if (!ids.has(optionId)) throw new Error(`rating for unknown option "${optionId}"`);
    if (!isObject(row)) throw new Error(`ratings of "${optionId}" must be { <criterion>: number }`);
    for (const [criterionId, v] of Object.entries(row))
      if (typeof v !== "number" || !Number.isFinite(v))
        throw new Error(
          `rating of "${optionId}" on "${criterionId}" must be a number, got ${show(v)}`,
        );
  }
  return ratings;
}

/** Criteria ids with weight and must: answers first, then explicit entries replacing them. */
function pickCriteria(decision, cat) {
  /** @type {Map<string, {id: string, weight: number|null, must: boolean}>} */
  const merged = new Map();
  if (decision.answers !== undefined) {
    if (!isObject(decision.answers)) throw new Error("answers must be { <question>: <answer> }");
    if (!cat)
      throw new Error("answers need a catalog: its questions say which criteria each answer means");
    const questions = Array.isArray(cat.questions) ? cat.questions : [];
    for (const [qid, answer] of Object.entries(decision.answers)) {
      const q = questions.find((x) => isObject(x) && x.id === qid);
      if (!q) throw new Error(`unknown question "${qid}": not in catalog "${cat.category}"`);
      if (typeof answer !== "string" || !has(q.answers, answer))
        throw new Error(
          `question "${qid}" has no answer ${show(answer)}; it has: ${Object.keys(q.answers ?? {}).join(", ")}`,
        );
      const items = q.answers[answer];
      if (!Array.isArray(items))
        throw new Error(`answer "${answer}" of question "${qid}" must list criteria`);
      for (const item of items) {
        if (!isObject(item) || typeof item.criterion !== "string" || !item.criterion)
          throw new Error(`answer "${answer}" of question "${qid}" has an entry with no criterion`);
        const id = item.criterion;
        if (item.weight !== undefined) checkWeight(item.weight, id);
        checkMust(item.must, id);
        // Two answers naming one criterion: the higher stated weight, and must if either says so.
        const prev = merged.get(id);
        const weight = item.weight ?? null;
        if (!prev) merged.set(id, { id, weight, must: item.must === true });
        else {
          if (weight !== null)
            prev.weight = prev.weight === null ? weight : Math.max(prev.weight, weight);
          prev.must = prev.must || item.must === true;
        }
      }
    }
  }
  for (const e of merged.values()) if (e.weight === null) e.weight = DEFAULT_WEIGHT;
  if (decision.criteria !== undefined) {
    if (!Array.isArray(decision.criteria))
      throw new Error("criteria must be an array of { id, weight, must }");
    const seen = new Set();
    for (const c of decision.criteria) {
      if (!isObject(c) || typeof c.id !== "string" || !c.id)
        throw new Error(`each criterion is { id, weight, must }, got ${show(c)}`);
      if (seen.has(c.id)) throw new Error(`criterion "${c.id}" is listed twice`);
      seen.add(c.id);
      checkWeight(c.weight, c.id);
      checkMust(c.must, c.id);
      // Map.set on an existing key keeps its place, so an override stays where the answer put it.
      merged.set(c.id, { id: c.id, weight: c.weight, must: c.must === true });
    }
  }
  if (!merged.size)
    throw new Error("no criteria: answer a catalog question or list criteria with weights");
  return [...merged.values()];
}

/** A criterion's definition: from the catalog, else from the ratings, else from inline values. */
function defineCriterion(id, cat, options, ratings) {
  if (cat && has(cat.criteria, id)) {
    const d = cat.criteria[id];
    if (!isObject(d) || (d.type !== "boolean" && d.type !== "number"))
      throw new Error(`catalog criterion "${id}" needs type "boolean" or "number"`);
    if (typeof d.higherIsBetter !== "boolean")
      throw new Error(`catalog criterion "${id}" needs higherIsBetter true or false`);
    return {
      id,
      label: typeof d.label === "string" && d.label ? d.label : id,
      desc: typeof d.desc === "string" ? d.desc : null,
      type: d.type,
      higherIsBetter: d.higherIsBetter,
    };
  }
  // A person's rating is a score where more is better; it defines its criterion as a number.
  if (Object.values(ratings).some((row) => has(row, id)))
    return { id, label: id, desc: null, type: "number", higherIsBetter: true };
  const kinds = new Set();
  for (const o of options) {
    const f = has(o.facts, id) ? o.facts[id] : undefined;
    if (isObject(f) && f.value !== null && f.value !== undefined) kinds.add(typeof f.value);
  }
  if (kinds.size === 1 && (kinds.has("boolean") || kinds.has("number")))
    return { id, label: id, desc: null, type: [...kinds][0], higherIsBetter: true };
  if (kinds.size)
    throw new Error(`criterion "${id}" has no definition and its values are not all one type`);
  throw new Error(
    `unknown criterion "${id}": not in the catalog's criteria, not rated, and no option has a fact for it`,
  );
}

/** One option's facts for the chosen criteria, checked against each criterion's type. */
function factsFor(o, criteria, ratings) {
  const pairs = [];
  const rated = get(ratings, o.id);
  for (const c of criteria) {
    if (has(rated, c.id)) {
      if (c.type !== "number")
        throw new Error(
          `rating of "${o.id}" on "${c.id}": "${c.id}" is a yes/no criterion, not a score`,
        );
      pairs.push([c.id, { value: rated[c.id], source: null, checked: null, own: true }]);
      continue;
    }
    if (!has(o.facts, c.id)) continue;
    const f = o.facts[c.id];
    if (!isObject(f) || !Object.hasOwn(f, "value"))
      throw new Error(`option "${o.id}": the fact for "${c.id}" must be an object with a value`);
    // null is how a catalog says "looked, could not find out": the same as no fact.
    if (f.value === null) continue;
    const fits =
      c.type === "boolean"
        ? typeof f.value === "boolean"
        : typeof f.value === "number" && Number.isFinite(f.value);
    if (!fits)
      throw new Error(
        `option "${o.id}": "${c.id}" is a ${c.type} criterion, but its value is ${show(f.value)}`,
      );
    /** @type {Fact} */
    const fact = {
      value: f.value,
      source: typeof f.source === "string" ? f.source : null,
      checked: typeof f.checked === "string" ? f.checked : null,
    };
    if (typeof f.note === "string") fact.note = f.note;
    pairs.push([c.id, fact]);
  }
  // fromEntries defines own properties, so an id such as "__proto__" stays a plain key.
  return Object.fromEntries(pairs);
}

/**
 * Turn a decision (and the catalog it names) into the options and weighted criteria to score.
 * Throws an Error naming the id for an unknown option, question, answer or criterion, a rating
 * for an unknown option or for a criterion with no weight, and a weight outside 1 to 5.
 * @param {any} decision
 * @param {any} [catalog]
 * @returns {{options: Option[], criteria: Criterion[]}}
 */
export function resolveDecision(decision, catalog) {
  if (!isObject(decision)) throw new Error("the decision must be an object");
  if (catalog !== undefined && catalog !== null && !isObject(catalog))
    throw new Error("the catalog must be an object");
  const cat = catalog ?? null;
  if (decision.catalog !== undefined) {
    if (!cat)
      throw new Error(`the decision names catalog "${decision.catalog}", but none was given`);
    if (decision.catalog !== cat.category)
      throw new Error(
        `the decision names catalog "${decision.catalog}", but the catalog given is "${cat.category}"`,
      );
  }
  const raw = pickOptions(decision, cat);
  const ratings = readRatings(decision.ratings, raw);
  const picked = pickCriteria(decision, cat);
  const ids = new Set(picked.map((c) => c.id));
  for (const [optionId, row] of Object.entries(ratings))
    for (const criterionId of Object.keys(row))
      if (!ids.has(criterionId))
        throw new Error(
          `rating of "${optionId}" on "${criterionId}" has no weight: add { "id": "${criterionId}", "weight": 1-5 } to criteria`,
        );
  /** @type {Criterion[]} */
  const criteria = picked.map((c) => ({
    ...defineCriterion(c.id, cat, raw, ratings),
    weight: c.weight,
    must: c.must,
  }));
  const options = raw.map((o) => ({
    id: o.id,
    name: typeof o.name === "string" && o.name ? o.name : o.id,
    version: typeof o.version === "string" ? o.version : null,
    facts: factsFor(o, criteria, ratings),
  }));
  return { options, criteria };
}

/** Scaled values x[i][k] in [0, 1] for the options in play (see FR-006). */
function scale(options, criteria) {
  const x = options.map(() => criteria.map(() => 0));
  criteria.forEach((c, k) => {
    const known = options.map((o) => (has(o.facts, c.id) ? o.facts[c.id].value : null));
    if (c.type === "boolean") {
      known.forEach((v, i) => {
        if (v !== null) x[i][k] = v === c.higherIsBetter ? 1 : 0;
      });
      return;
    }
    const nums = /** @type {number[]} */ (known.filter((v) => v !== null));
    const lo = Math.min(...nums);
    const hi = Math.max(...nums);
    known.forEach((v, i) => {
      if (v === null) return;
      const n = /** @type {number} */ (v);
      // One known value, or all equal: the criterion cannot tell them apart.
      if (hi === lo) x[i][k] = 0.5;
      else x[i][k] = c.higherIsBetter ? (n - lo) / (hi - lo) : (hi - n) / (hi - lo);
    });
  });
  return x;
}

const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * For each criterion, the smallest change d of its weight (keeping it in 1..5) past which another
 * option scores above the leader L. Option o passes L when (S_o - S_L) + d (x_ok - x_Lk) > 0, so
 * the threshold is d = (S_L - S_o) / (x_ok - x_Lk), on the side the sign of the gap points to.
 */
function flipsOf(x, w, sums, L, ids, criteria) {
  const flips = [];
  criteria.forEach((c, k) => {
    let best = null;
    for (let o = 0; o < x.length; o++) {
      if (o === L) continue;
      const g = x[o][k] - x[L][k];
      if (g === 0) continue;
      const t = (sums[L] - sums[o]) / g;
      const feasible = g > 0 ? t < MAX_WEIGHT - w[k] : t > MIN_WEIGHT - w[k];
      if (!feasible) continue;
      // Past a shared threshold the option that rises faster leads: larger x when raising.
      const rise = g > 0 ? x[o][k] : -x[o][k];
      const better =
        !best ||
        Math.abs(t) < Math.abs(best.t) ||
        (Math.abs(t) === Math.abs(best.t) && (t > best.t || (t === best.t && rise > best.rise)));
      if (better) best = { o, t, rise };
    }
    // `+ 0` turns -0 into 0, so a tie at the top never prints as "-0".
    if (best)
      flips.push({ criterion: c.id, from: ids[L], to: ids[best.o], weightChange: best.t + 0, k });
  });
  flips.sort((a, b) => Math.abs(a.weightChange) - Math.abs(b.weightChange) || a.k - b.k);
  return flips.map(({ k: _k, ...f }) => f);
}

/** Share of Dirichlet(CONCENTRATION * w) weight draws in which each option ranks first. */
function winShareOf(x, w, samples, seed) {
  const random = mulberry32(seed);
  const alphas = w.map((v) => CONCENTRATION * v);
  const wins = x.map(() => 0);
  for (let s = 0; s < samples; s++) {
    const p = dirichletSample(alphas, random);
    const scores = x.map((row) => dot(row, p));
    const top = Math.max(...scores);
    const tied = [];
    scores.forEach((v, i) => {
      if (v >= top - TIE) tied.push(i);
    });
    for (const i of tied) wins[i] += 1 / tied.length;
  }
  return wins.map((n) => n / samples);
}

/**
 * Choose between the options of a decision.
 * @param {any} decision
 * @param {any} [catalog]
 * @param {{samples?: number, seed?: number}} [opts]
 */
export function choose(decision, catalog, { samples = 5000, seed = 1 } = {}) {
  if (!Number.isInteger(samples) || samples < 1)
    throw new RangeError(`samples must be a whole number of at least 1, got ${show(samples)}`);
  if (typeof seed !== "number" || !Number.isFinite(seed))
    throw new RangeError(`seed must be a finite number, got ${show(seed)}`);
  const { options, criteria } = resolveDecision(decision, catalog);
  const trial = isObject(catalog) && typeof catalog.trial === "string" ? catalog.trial : null;

  const eliminated = [];
  const inPlay = [];
  for (const o of options) {
    let out = false;
    for (const c of criteria) {
      if (!c.must) continue;
      const f = has(o.facts, c.id) ? o.facts[c.id] : null;
      if (!f) {
        eliminated.push({
          option: o.id,
          criterion: c.id,
          value: null,
          source: null,
          reason: "unknown",
        });
        out = true;
      } else if (c.type === "boolean" && f.value !== c.higherIsBetter) {
        eliminated.push({
          option: o.id,
          criterion: c.id,
          value: f.value,
          source: f.source,
          reason: "fails",
        });
        out = true;
      }
      // A number must has no threshold in the contract, so a known number always passes.
    }
    if (!out) inPlay.push(o);
  }

  const robustness = { flips: [], winShare: {}, samples, seed };
  if (!inPlay.length)
    return { eliminated, ranking: [], robustness, verdict: "none", unknownInLeader: [], trial };

  const x = scale(inPlay, criteria);
  const w = criteria.map((c) => c.weight);
  const W = w.reduce((s, v) => s + v, 0);
  const sums = x.map((row) => dot(row, w));
  const order = inPlay.map((_, i) => i).sort((a, b) => sums[b] - sums[a] || a - b);
  const ranking = order.map((i) => ({
    option: inPlay[i].id,
    score: Math.min(1, Math.max(0, sums[i] / W)),
    contributions: Object.fromEntries(criteria.map((c, k) => [c.id, (w[k] * x[i][k]) / W])),
    unknown: criteria.filter((c) => !has(inPlay[i].facts, c.id)).map((c) => c.id),
    own: criteria.filter((c) => get(inPlay[i].facts, c.id)?.own === true).map((c) => c.id),
  }));
  // Beside the verdict, so a "clear" pick that scored 0 on a missing fact says so.
  const unknownInLeader = ranking[0].unknown.slice();
  const ids = inPlay.map((o) => o.id);
  if (inPlay.length === 1) {
    robustness.winShare = Object.fromEntries([[ids[0], 1]]);
    return { eliminated, ranking, robustness, verdict: "single", unknownInLeader, trial };
  }
  robustness.flips = flipsOf(x, w, sums, order[0], ids, criteria);
  const shares = winShareOf(x, w, samples, seed);
  robustness.winShare = Object.fromEntries(order.map((i) => [ids[i], shares[i]]));
  const verdict = shares[order[0]] >= CLEAR_SHARE ? "clear" : "close";
  return { eliminated, ranking, robustness, verdict, unknownInLeader, trial };
}

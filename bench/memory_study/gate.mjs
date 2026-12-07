// Optional post-retrieval answerability proxy. No answers, labels, rank scores or
// methods' internal confidence values enter the feature. Fit separately once per
// method, exclusively on engineering development rows at the primary budget.
const stop = new Set(
  "a an and are as at be by did do does for from had has have how in into is it its of on or that the their there these this those to was were what when where which who why will with would".split(
    " ",
  ),
);
const contentTerms = (text) =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((term) => !stop.has(term)));

const cache = new Map();
function evidenceTerms(text) {
  if (!cache.has(text)) {
    if (cache.size >= 8192) cache.clear();
    cache.set(text, contentTerms(text));
  }
  return cache.get(text);
}

export function gateConfidence(query, packed) {
  if (!packed.items.length) return -1;
  const queryTerms = contentTerms(query);
  if (!queryTerms.size) return 0;
  let best = 0;
  for (const item of packed.items) {
    const terms = evidenceTerms(item.text);
    let hits = 0;
    for (const term of queryTerms) if (terms.has(term)) hits++;
    best = Math.max(best, hits / queryTerms.size);
  }
  return best;
}

export function shouldAbstain(confidence, threshold) {
  if (!Number.isFinite(confidence) || (confidence !== -1 && (confidence < 0 || confidence > 1))) {
    throw new RangeError("Confidence must be -1 (empty context) or in [0, 1]");
  }
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 2) {
    throw new RangeError("Threshold must be in [0, 2]");
  }
  return confidence < threshold;
}

function bestThreshold(rows) {
  const positives = rows.filter((row) => row.answerable).length;
  const negatives = rows.length - positives;
  if (!positives || !negatives) throw new Error("Gate fitting requires both development classes");
  const candidates = new Set([0, 2]); // Retain any nonempty context; abstain on every query.
  for (const { confidence } of rows) if (confidence >= 0) candidates.add(confidence);
  let bestScore = -1;
  let best = 0;
  for (const threshold of candidates) {
    let tp = 0;
    let tn = 0;
    for (const { answerable, confidence } of rows) {
      const abstain = shouldAbstain(confidence, threshold);
      if (answerable && !abstain) tp++;
      if (!answerable && abstain) tn++;
    }
    // All thresholds have the same 2 * positives * negatives denominator.
    const score = tp * negatives + tn * positives;
    if (score > bestScore || (score === bestScore && threshold > best)) {
      bestScore = score;
      best = threshold;
    }
  }
  return best;
}

export function fitGates(rows) {
  const perMethod = new Map();
  for (const row of rows) {
    if (
      row.split !== "dev" ||
      row.budget !== 512 ||
      (row.corpus !== undefined && row.corpus !== "engineering")
    )
      continue;
    if (typeof row.method !== "string" || !row.method || typeof row.answerable !== "boolean") {
      throw new TypeError("Gate development row needs a method and an explicit boolean label");
    }
    shouldAbstain(row.confidence, 0); // Validate the feature even when every rank score is tied.
    if (!perMethod.has(row.method)) perMethod.set(row.method, []);
    perMethod.get(row.method).push(row);
  }
  return Object.fromEntries(
    [...perMethod].map(([method, examples]) => [method, bestThreshold(examples)]),
  );
}

// All rates carry their own event count and denominator. Empty strata have null rates.
import { clusterInterval, pairedInference } from "./statistics.mjs";

const sampling = { draws: 10000, seed: 2400356 };
const primaryBudget = 512;
const margin = 0.05;

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function proportion(rows, value) {
  let hits = 0;
  let n = 0;
  for (const row of rows) {
    const result = value(row);
    if (result == null) continue;
    if (result !== 0 && result !== 1) throw new Error("Expected binary measurement");
    hits += result;
    n++;
  }
  return { hits, n, rate: n ? hits / n : null };
}

const complete = (r) => (r.answerable && !r.surfaceOnly ? r.complete : null);
const annotatedHazard = (r) => (r.annotatedHazard && !r.surfaceOnly ? r.hazard : null);
const hasGate = (r) => r.gateAbstained === 0 || r.gateAbstained === 1;

function descriptors(rows) {
  return {
    count: rows.length,
    answerable: rows.filter((row) => row.answerable).length,
    completeMicro: proportion(rows, complete),
    hazard: proportion(rows, annotatedHazard),
    unanswerableAbstention: proportion(rows, (r) => (r.answerable ? null : r.abstained)),
    unanswerableEmpty: proportion(rows, (r) => (r.answerable ? null : r.emptyContext)),
    answerableCoverage: proportion(rows, (r) => (r.answerable ? 1 - r.emptyContext : null)),
    gateUnanswerableAbstention: proportion(rows, (r) =>
      !r.answerable && hasGate(r) ? r.gateAbstained : null,
    ),
    gateRetainedComplete: proportion(rows, (r) =>
      complete(r) != null && hasGate(r) ? (1 - r.gateAbstained) * r.complete : null,
    ),
    gateRetentionAmongHits: proportion(rows, (r) =>
      complete(r) === 1 && hasGate(r) ? 1 - r.gateAbstained : null,
    ),
    answerSurface: proportion(rows, (r) => (r.answerable ? r.surface : null)),
  };
}

function primaryAnalysis(rows) {
  const eligible = rows.filter(
    (r) =>
      r.split === "test" &&
      r.corpus === "locomo" &&
      r.budget === primaryBudget &&
      complete(r) != null &&
      (r.method === "forgekit" || r.method === "bm25"),
  );
  const pairs = groupBy(eligible, (r) => JSON.stringify([r.cluster, r.workspace, r.question]));
  const differences = [];
  for (const [, pair] of pairs) {
    if (pair.length !== 2 || pair[0].method === pair[1].method) return null;
    const raw = pair.find((r) => r.method === "forgekit");
    const lexical = pair.find((r) => r.method === "bm25");
    differences.push({ cluster: raw.cluster, delta: raw.complete - lexical.complete });
  }
  const clusterDifferences = groupBy(differences, (r) => r.cluster).map(([cluster, values]) => ({
    cluster,
    questions: values.length,
    difference: values.reduce((sum, row) => sum + row.delta, 0) / values.length,
  }));
  // The protocol comparison requires all ten published dialogues.
  if (clusterDifferences.length !== 10) return null;
  const inference = pairedInference(
    clusterDifferences.map((r) => r.difference),
    sampling,
  );
  let decision = "inconclusive";
  if (inference.lower > margin) decision = "supported";
  if (inference.upper < margin) decision = "falsified";
  return {
    corpus: "locomo",
    split: "test",
    budget: primaryBudget,
    method: "forgekit",
    comparator: "bm25",
    margin,
    decision,
    bm25Advantage: inference.upper < 0,
    clusterDifferences,
    inference,
  };
}

export function analyze(rows) {
  const groups = [];
  const slices = [];
  const strata = groupBy(rows, (r) => JSON.stringify([r.corpus, r.split, r.method, r.budget]));
  for (const [, observations] of strata) {
    const { corpus, split, method, budget } = observations[0];
    const key = { corpus, split, method, budget };
    const clusterRates = groupBy(observations, (r) => r.cluster)
      .map(([, cluster]) => proportion(cluster, complete).rate)
      .filter((rate) => rate !== null);
    const tokenStats = (trials) => {
      const sum = trials.reduce((total, row) => total + row.tokens, 0);
      return { sum, n: trials.length, mean: trials.length ? sum / trials.length : null };
    };
    groups.push({
      ...key,
      ...descriptors(observations),
      complete: clusterInterval(clusterRates, sampling),
      tokens: tokenStats(observations),
      answerableTokens: tokenStats(observations.filter((row) => row.answerable)),
      fullBudget: proportion(observations, (row) => Number(row.tokens === budget)),
    });
    for (const dimension of ["kind", "multi"]) {
      for (const [value, stratum] of groupBy(observations, (r) => r[dimension])) {
        const { completeMicro, ...counts } = descriptors(stratum);
        slices.push({ ...key, dimension, value, ...counts, complete: completeMicro });
      }
    }
  }
  return { primary: primaryAnalysis(rows), groups, slices };
}

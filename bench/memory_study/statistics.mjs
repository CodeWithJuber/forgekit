// Each input observation is an entire independent cluster's mean. The caller
// matches identical clusters and endpoints before constructing paired differences.
function generator(seed) {
  if (!Number.isSafeInteger(seed)) throw new RangeError("Seed must be an integer");
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

function quantile(sorted, probability) {
  const offset = (sorted.length - 1) * probability;
  const lower = Math.floor(offset);
  return sorted[lower] + (sorted[Math.ceil(offset)] - sorted[lower]) * (offset - lower);
}

export function clusterInterval(values, { seed = 356, draws = 10000 } = {}) {
  if (!Array.isArray(values) || !values.every(Number.isFinite))
    throw new TypeError("Invalid cluster means");
  if (!Number.isSafeInteger(draws) || draws < 1)
    throw new RangeError("Invalid resampling draw count");
  const n = values.length;
  const estimate = n ? mean(values) : null;
  if (n < 2) return { estimate, lower: null, upper: null, n, draws: 0 };
  const random = generator(seed);
  const replicates = new Float64Array(draws);
  for (let i = 0; i < draws; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += values[Math.floor(random() * n)];
    replicates[i] = sum / n;
  }
  replicates.sort();
  return {
    estimate,
    lower: quantile(replicates, 0.025),
    upper: quantile(replicates, 0.975),
    n,
    draws,
  };
}

export function pairedInference(differences, { seed = 356, draws = 10000 } = {}) {
  const interval = clusterInterval(differences, { seed, draws });
  if (!interval.n) return { ...interval, pValue: null, permutations: 0, exact: false };
  // Flipping the sign of a zero difference leaves the statistic unchanged.
  const nonzero = differences.filter((value) => value !== 0);
  const observed = Math.abs(differences.reduce((a, b) => a + b, 0));
  const magnitude = nonzero.reduce((total, value) => total + Math.abs(value), 0);
  const tolerance = 8 * Number.EPSILON * magnitude * Math.max(1, nonzero.length);
  let extreme = 0;
  const exact = nonzero.length <= 16;
  const permutations = exact ? 2 ** nonzero.length : draws;
  if (exact) {
    function enumerate(i, sum) {
      if (i === nonzero.length) {
        if (Math.abs(sum) >= observed - tolerance) extreme++;
        return;
      }
      enumerate(i + 1, sum + nonzero[i]);
      enumerate(i + 1, sum - nonzero[i]);
    }
    enumerate(0, 0);
  } else {
    const random = generator(seed ^ 0x85ebca6b);
    for (let i = 0; i < permutations; i++) {
      let sum = 0;
      for (const value of nonzero) sum += random() < 0.5 ? value : -value;
      if (Math.abs(sum) >= observed - tolerance) extreme++;
    }
  }
  // Two-sided paired sign-flip under within-cluster method-label exchangeability.
  // Include the observed configuration when sampling a Monte Carlo reference set.
  const pValue = exact ? extreme / permutations : (extreme + 1) / (permutations + 1);
  return { ...interval, pValue, permutations, exact };
}

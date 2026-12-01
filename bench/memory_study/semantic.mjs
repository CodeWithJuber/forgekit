// Deterministic, corpus-fit latent semantic indexing. No model download or label input.
// X is the unit-length, log-TF / smoothed-IDF document-by-term matrix. Orthogonal
// iteration on X'X estimates its leading right singular subspace without forming X'X.
function unit(vector) {
  let square = 0;
  for (const value of vector) square += value * value;
  const norm = Math.sqrt(square);
  if (norm > 1e-12) {
    for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  }
  return norm;
}

function dot(left, right) {
  let total = 0;
  for (let i = 0; i < left.length; i++) total += left[i] * right[i];
  return total;
}

function orthonormal(columns) {
  const basis = [];
  for (const column of columns) {
    // Reorthogonalization stabilizes dependent columns on tiny or repeated histories.
    for (let pass = 0; pass < 2; pass++) {
      for (const axis of basis) {
        const length = dot(column, axis);
        for (let i = 0; i < column.length; i++) column[i] -= length * axis[i];
      }
    }
    if (unit(column) > 1e-10) basis.push(column);
  }
  return basis;
}

export function latentIndex(documents, tokenize) {
  const vocabulary = new Map();
  const frequency = [];
  const termRows = documents.map(({ text }) => {
    const row = new Map();
    for (const word of tokenize(text)) {
      if (!vocabulary.has(word)) {
        vocabulary.set(word, vocabulary.size);
        frequency.push(0);
      }
      const term = vocabulary.get(word);
      row.set(term, (row.get(term) ?? 0) + 1);
    }
    for (const term of row.keys()) frequency[term]++;
    return row;
  });
  const idf = frequency.map((df) => Math.log((1 + documents.length) / (1 + df)) + 1);
  function weight(row) {
    const pairs = Array.from(row, ([term, tf]) => [term, (1 + Math.log(tf)) * idf[term]]);
    const norm = Math.sqrt(pairs.reduce((s, [, v]) => s + v * v, 0)) || 1;
    for (const pair of pairs) pair[1] /= norm;
    return pairs;
  }
  const rows = termRows.map(weight);
  const dimensions = Math.min(24, Math.ceil(Math.sqrt(rows.length)), vocabulary.size);
  let seed = 1729;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  }
  let basis = orthonormal(
    Array.from({ length: dimensions }, () =>
      Float64Array.from({ length: vocabulary.size }, random),
    ),
  );
  function project(row, column) {
    let result = 0;
    for (const [term, w] of row) result += w * column[term];
    return result;
  }
  for (let step = 0; step < 10; step++) {
    basis = orthonormal(
      basis.map((column) => {
        const next = new Float64Array(vocabulary.size);
        for (const row of rows) {
          const coordinate = project(row, column);
          for (const [term, w] of row) next[term] += w * coordinate;
        }
        return next;
      }),
    );
  }
  function embedding(row) {
    const coords = Float64Array.from(basis, (column) => project(row, column));
    unit(coords);
    return coords;
  }
  const vectors = rows.map(embedding);
  return function score(query) {
    const tf = new Map();
    for (const word of tokenize(query)) {
      const term = vocabulary.get(word);
      if (term !== undefined) tf.set(term, (tf.get(term) ?? 0) + 1);
    }
    const queryVector = embedding(weight(tf));
    return vectors.map((vector) => dot(queryVector, vector));
  };
}

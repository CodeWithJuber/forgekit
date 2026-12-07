// MinHash similarity — the dependency-free `rel` term of the ledger, and the near-duplicate test
// of any module that compares texts (research reports, skill audits, discovery pages). k
// independent-ish hash functions via affine reseeding of one FNV-1a base hash; Jaccard is
// estimated by the fraction of matching sketch positions (unbiased, SE ≈ sqrt(J(1-J)/k) ≈ 0.044
// at k=128). Candidate pairing at scale uses LSH banding (P3); here pairwise is fine. A leaf with
// no imports, so a module that only compares texts does not load the ledger (./ledger.js
// re-exports these for the callers that always took them from there).

export const SKETCH_K = 128;

const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
};

// Fixed odd multipliers/offsets derived from a splitmix-style constant — deterministic
// across runs and platforms (no Math.random, ever: ids and sketches must be stable).
const SEEDS = Array.from({ length: SKETCH_K }, (_, i) => ({
  a: (Math.imul(i + 1, 0x9e3779b1) | 1) >>> 0,
  b: Math.imul(i + 1, 0x85ebca6b) >>> 0,
}));

// Unicode-aware tokens: letters, digits and combining marks of ANY script. The old
// `[^a-z0-9]` split turned every non-ASCII text into the EMPTY token set, and two empty sets
// "agreed" on all 128 sketch lanes — any two Arabic (or Chinese, or Greek) texts scored 1.
export const normalizeText = (text) =>
  String(text)
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter(Boolean);

/** n-token shingle set of normalized text (short texts fall back to single tokens). */
export function shingles(text, n = 4) {
  const toks = normalizeText(text);
  if (toks.length < n) return new Set(toks.length ? [toks.join(" ")] : []);
  const out = new Set();
  for (let i = 0; i + n <= toks.length; i++) out.add(toks.slice(i, i + n).join(" "));
  return out;
}

/** MinHash sketch of a text: k per-seed minima over the shingle hashes. */
export function sketch(text, k = SKETCH_K) {
  const sh = shingles(text);
  const mins = new Array(k).fill(0xffffffff);
  for (const s of sh) {
    const h = fnv1a(s);
    for (let i = 0; i < k; i++) {
      const v = (Math.imul(h, SEEDS[i].a) + SEEDS[i].b) >>> 0;
      if (v < mins[i]) mins[i] = v;
    }
  }
  return mins;
}

/** A sketch lane no hash reached — only an EMPTY shingle set leaves lanes at this value. */
const EMPTY_LANE = 0xffffffff;

/** Jaccard estimate = fraction of agreeing sketch positions (1 for identical non-empty
 *  texts). An empty set shares nothing with anything, itself included: untouched lanes
 *  are not agreement. */
export function jaccard(a, b) {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let eq = 0;
  for (let i = 0; i < n; i++) if (a[i] === b[i] && a[i] !== EMPTY_LANE) eq++;
  return eq / n;
}

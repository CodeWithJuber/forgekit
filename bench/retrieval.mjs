// forge bench — hybrid retrieval (src/retrieval.js, `sources search` with an embedding
// provider): does fusing BM25 with embeddings beat either one alone? Not run by `npm test`.
// Run: `node bench/retrieval.mjs [--seed=N]`. Same discipline as bench/bench.mjs: a seeded
// fixture, numbers measured by the run that prints them, nothing projected.
//
// The corpus is SYNTHETIC and labelled. Every fact pairs two concepts (delete + user, retry +
// network, …) and carries one identifier from a family whose members differ only in digits
// (ERR_CFG_4471, ERR_CFG_7310, …). Documents state facts with one set of words ("delete the
// user"); queries come in three kinds:
//   paraphrase  the fact in OTHER words ("erase my member") — no content word shared with
//               the relevant document, so BM25 cannot see it;
//   identifier  the identifier alone ("ERR_CFG_4471") — exact for BM25, but an embedding of
//               it matches every family member about equally;
//   mixed       both ("ERR_CFG_4471 while trying to erase member").
// The embedder is a deterministic stand-in for a sentence model, not a model: it knows every
// concept's synonyms (each concept is one direction), embeds an identifier by its letters with
// the digits erased (so family members collide, as subword models tend to make them), and
// gives other words a weak hashed direction. So the paraphrase/identifier split is built in by
// construction; what the run measures is how much each ranking recovers on the other kind,
// and whether RRF (k = 60) and RRF + MMR (λ = 0.7, as `sources search` ships) keep the
// strengths of both. "End to end" runs the real `searchSources` over the corpus written to a
// local source: chunking, field weighting, revalidation, MMR and the 12-hit cap included.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bm25, cosine, diversify, hybridFuse, rankIndices } from "../src/retrieval.js";
import { formatTable, mulberry32 } from "./bench.mjs";

/** Recall@k: the share of the relevant ids among the first k distinct ranked ids. */
export function recallAt(ranked, relevant, k) {
  const want = new Set(relevant);
  if (!want.size) return 0;
  let hit = 0;
  for (const id of distinct(ranked).slice(0, k)) if (want.has(id)) hit++;
  return hit / want.size;
}

/** nDCG@k with binary gains: Σ 1/log2(i+2) over relevant ids at 0-based rank i < k, divided
 *  by the same sum for an ideal ranking (all relevant ids first). */
export function ndcgAt(ranked, relevant, k) {
  const want = new Set(relevant);
  if (!want.size) return 0;
  let dcg = 0;
  distinct(ranked)
    .slice(0, k)
    .forEach((id, i) => {
      if (want.has(id)) dcg += 1 / Math.log2(i + 2);
    });
  let ideal = 0;
  for (let i = 0; i < Math.min(k, want.size); i++) ideal += 1 / Math.log2(i + 2);
  return dcg / ideal;
}

const distinct = (ids) => [...new Set(ids)];

const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
};
const DIM = 96;
/** A fixed pseudo-random direction per key (xorshift32 seeded by its hash). */
const direction = (key) => {
  let x = fnv1a(key) || 1;
  const v = [];
  for (let i = 0; i < DIM; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    v.push((x / 0xffffffff) * 2 - 1);
  }
  return v;
};

/** Concepts: `doc` words state a fact in documents, `para` words paraphrase it in queries. */
export const CONCEPTS = [
  ["delete", ["delete", "deletion"], ["erase", "remove"]],
  ["user", ["user", "users"], ["member", "customer"]],
  ["config", ["configuration", "config"], ["settings", "preferences"]],
  ["missing", ["missing", "absent"], ["gone", "nonexistent"]],
  ["retry", ["retry", "retries"], ["reattempt", "resend"]],
  ["network", ["network", "connection"], ["socket", "link"]],
  ["timeout", ["timeout", "timeouts"], ["stall", "hang"]],
  ["cache", ["cache", "cached"], ["memoize", "buffer"]],
  ["login", ["login", "authentication"], ["signin", "credentials"]],
  ["slow", ["slow", "latency"], ["sluggish", "lag"]],
  ["crash", ["crash", "crashes"], ["abort", "panic"]],
  ["upload", ["upload", "uploads"], ["transfer", "push"]],
  ["database", ["database", "sql"], ["datastore", "rdbms"]],
  ["schedule", ["schedule", "scheduled"], ["cron", "timer"]],
  ["email", ["email", "emails"], ["mail", "notification"]],
  ["payment", ["payment", "invoice"], ["billing", "charge"]],
  ["permission", ["permission", "permissions"], ["privilege", "role"]],
  ["memory", ["memory", "heap"], ["ram", "leak"]],
  ["export", ["export", "exports"], ["download", "dump"]],
  ["image", ["image", "thumbnail"], ["picture", "photo"]],
].map(([id, doc, para]) => ({ id, doc, para }));
const CONCEPT_OF = new Map(
  CONCEPTS.flatMap((c) =>
    [...c.doc, ...c.para].map((w) => /** @type {[string, string]} */ ([w, c.id])),
  ),
);
const EMBED_STOP = new Set(
  "a an and the of to in on at for with by is are was be it its this that how do does i my why would what".split(
    " ",
  ),
);

/** The bench's stand-in embedding (see the header): concept words → their concept's
 *  direction, identifiers (a digit, an underscore or a camelCase hump) → their digit-free
 *  letters, every other word → a weak hashed direction. Deterministic, no model. */
export function conceptEmbed(text) {
  const v = new Array(DIM).fill(0);
  for (const raw of String(text).match(/[A-Za-z0-9_]+/g) ?? []) {
    const word = raw.toLowerCase();
    if (EMBED_STOP.has(word)) continue;
    let key;
    let weight = 1;
    if (/[\d_]/.test(raw) || /[a-z][A-Z]/.test(raw)) key = `id:${word.replace(/\d+/g, "#")}`;
    else if (CONCEPT_OF.has(word)) key = `concept:${CONCEPT_OF.get(word)}`;
    else {
      key = `word:${word}`;
      weight = 0.35;
    }
    const u = direction(key);
    for (let i = 0; i < DIM; i++) v[i] += weight * u[i];
  }
  return v;
}

const FAMILIES = [
  (n) => `ERR_CFG_${1000 + (n % 9000)}`,
  (n) => `E_NET_${100 + (n % 900)}`,
  (n) => `parseManifestV${10 + (n % 90)}`,
  (n) => `cacheShard${10 + (n % 90)}`,
];
const DOC_TEMPLATES = [
  (a, b, id) =>
    `Our ${a} handler and the ${b} module share one code path; it raises ${id} on failure.`,
  (a, b, id) => `When ${a} happens during ${b} work, the worker reports ${id} and stops.`,
  (a, b, id) => `Runbook entry: ${a} for ${b}. Look up ${id} before changing anything.`,
];
const FOLLOW_UP = (a, b, id) =>
  `Follow-up note: the ${a} path also touches ${b}; ${id} still applies.`;
const FILLER = [
  "This was reviewed in the spring release.",
  "Ownership sits with the platform team.",
  "Integration tests cover the behaviour.",
  "Older clients keep the previous default.",
  "The change shipped behind a flag first.",
  "Support tickets mention it rarely.",
];
const QUERY_TEMPLATES = {
  paraphrase: [
    (a, b) => `how do i ${a} my ${b}`,
    (a, b) => `${a} ${b} trouble`,
    (a, b) => `why would ${b} ${a}`,
  ],
  identifier: [
    (_a, _b, id) => id,
    (_a, _b, id) => `meaning of ${id}`,
    (_a, _b, id) => `${id} explained`,
  ],
  mixed: [
    (a, b, id) => `${id} while trying to ${a} ${b}`,
    (a, b, id) => `why do i get ${id} after ${a} of ${b}`,
  ],
};
export const KINDS = Object.keys(QUERY_TEMPLATES);

/**
 * The labelled corpus: 24 facts (one document each, 8 with a follow-up document stating the
 * same fact in its other words), 16 distractors (unused concept pairs, unused family members,
 * half with a stray paraphrase word so BM25 has something wrong to find), and one query of
 * each kind per fact. Relevant = the fact's documents.
 * @param {number} [seed]
 */
export function buildCorpus(seed = 20261129) {
  const rand = mulberry32(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const pairs = [];
  for (let i = 0; i < CONCEPTS.length; i++)
    for (let j = 0; j < CONCEPTS.length; j++) if (i !== j) pairs.push([i, j]);
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  const used = new Set();
  const take = () => {
    for (const p of pairs) {
      const key = [...p].sort().join(",");
      if (used.has(key)) continue;
      used.add(key);
      return p;
    }
    throw new Error("out of concept pairs");
  };
  const numbers = new Set();
  const identifier = (family) => {
    for (;;) {
      const n = Math.floor(rand() * 1e6);
      const id = FAMILIES[family](n);
      if (!numbers.has(id)) {
        numbers.add(id);
        return id;
      }
    }
  };
  const docs = [];
  const queries = [];
  const addDoc = (text) => {
    const id = `d${String(docs.length).padStart(2, "0")}`;
    docs.push({ id, text: `${text} ${pick(FILLER)}` });
    return id;
  };
  for (let f = 0; f < 24; f++) {
    const [ca, cb] = take().map((i) => CONCEPTS[i]);
    const id = identifier(f % FAMILIES.length);
    const relevant = [addDoc(pick(DOC_TEMPLATES)(ca.doc[0], cb.doc[0], id))];
    if (f % 3 === 0) relevant.push(addDoc(FOLLOW_UP(ca.doc[1], cb.doc[1], id)));
    for (const kind of KINDS)
      queries.push({
        id: `q${queries.length}`,
        kind,
        text: pick(QUERY_TEMPLATES[kind])(pick(ca.para), pick(cb.para), id),
        relevant,
      });
  }
  for (let d = 0; d < 16; d++) {
    const [ca, cb] = take().map((i) => CONCEPTS[i]);
    const stray = d % 2 ? ` A ${pick(pick(CONCEPTS).para)} came up in review.` : "";
    addDoc(
      `${pick(DOC_TEMPLATES)(pick(ca.doc), pick(cb.doc), identifier(d % FAMILIES.length))}${stray}`,
    );
  }
  return { docs, queries };
}

/** Two-letter file names: no digits, so a path adds no identifier to an embedding. */
const fileName = (i) =>
  `${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;

/**
 * Rank every query five ways and average recall@5 and nDCG@10 per query kind and overall.
 * `terms` is the search tokenizer (sources.js searchTerms); `search` (optional) runs the
 * real searchSources: (query, embed|undefined) => ranked doc ids.
 * @param {{docs:{id:string, text:string}[], queries:{kind:string, text:string, relevant:string[]}[]}} corpus
 * @param {{terms:(s:string)=>string[], search?:(q:string, embed?:Function)=>string[]}} io
 */
export function evaluate(corpus, { terms, search }) {
  const docTerms = corpus.docs.map((d) => terms(d.text));
  const docVecs = corpus.docs.map((d) => conceptEmbed(d.text));
  const ids = corpus.docs.map((d) => d.id);
  const embedAll = (texts) => texts.map(conceptEmbed);
  /** @type {Record<string, (q:string)=>string[]>} */
  const systems = {
    "BM25 alone": (q) => {
      const lex = bm25([...new Set(terms(q))], docTerms);
      return rankIndices(lex, { positive: true }).map((i) => ids[i]);
    },
    "embeddings alone": (q) => {
      const qv = conceptEmbed(q);
      return rankIndices(docVecs.map((v) => cosine(qv, v))).map((i) => ids[i]);
    },
    "hybrid: RRF": (q) => fused(q).map((r) => ids[r.id]),
    "hybrid: RRF + MMR": (q) =>
      diversify(fused(q).slice(0, 64), {
        sim: (a, b) => cosine(docVecs[a.id], docVecs[b.id]),
      }).map((r) => ids[r.id]),
  };
  function fused(q) {
    const qv = conceptEmbed(q);
    return hybridFuse(
      bm25([...new Set(terms(q))], docTerms),
      docVecs.map((v) => cosine(qv, v)),
    );
  }
  if (search) {
    systems["end to end: sources search (lexical)"] = (q) => search(q);
    systems["end to end: sources search (hybrid)"] = (q) => search(q, embedAll);
  }
  const groups = [...KINDS, "all"];
  const rows = [];
  for (const [name, rank] of Object.entries(systems)) {
    const sums = Object.fromEntries(groups.map((g) => [g, { r: 0, n: 0, count: 0 }]));
    for (const query of corpus.queries) {
      const ranked = rank(query.text);
      for (const g of [query.kind, "all"]) {
        sums[g].r += recallAt(ranked, query.relevant, 5);
        sums[g].n += ndcgAt(ranked, query.relevant, 10);
        sums[g].count++;
      }
    }
    rows.push({
      system: name,
      ...Object.fromEntries(
        groups.map((g) => [
          g,
          { recall5: sums[g].r / sums[g].count, ndcg10: sums[g].n / sums[g].count },
        ]),
      ),
    });
  }
  return rows;
}

/** Write the corpus as a local source under a fresh FORGE_HOME and return a search runner
 *  over the real searchSources, plus a cleanup. */
async function endToEnd(corpus) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "forge-bench-retrieval-")));
  const previous = process.env.FORGE_HOME;
  process.env.FORGE_HOME = join(base, "state");
  const { initSources, searchSources, syncSources } = await import("../src/sources.js");
  const docsRoot = join(base, "kb");
  mkdirSync(docsRoot, { recursive: true });
  const byPath = new Map();
  corpus.docs.forEach((d, i) => {
    const path = `${fileName(i)}.md`;
    writeFileSync(join(docsRoot, path), `${d.text}\n`);
    byPath.set(path, d.id);
  });
  const root = join(base, "repo");
  mkdirSync(root);
  const { configPath } = initSources(root);
  writeFileSync(
    configPath,
    JSON.stringify({ sources: [{ id: "kb", provider: "local", root: docsRoot }] }),
  );
  const sync = await syncSources(root);
  if (!sync.ok) throw new Error(`bench sync failed: ${JSON.stringify(sync.sources)}`);
  return {
    search: (q, embed) =>
      searchSources(root, q, { budget: 8192, embed }).hits.map((h) => byPath.get(h.path)),
    close() {
      if (previous === undefined) delete process.env.FORGE_HOME;
      else process.env.FORGE_HOME = previous;
      rmSync(base, { recursive: true, force: true });
    },
  };
}

async function main() {
  const seedArg = process.argv.find((a) => a.startsWith("--seed="));
  const seed = seedArg ? Number(seedArg.slice(7)) : 20261129;
  const corpus = buildCorpus(seed);
  const { searchTerms } = await import("../src/sources.js");
  const e2e = await endToEnd(corpus);
  let rows;
  try {
    rows = evaluate(corpus, { terms: searchTerms, search: e2e.search });
  } finally {
    e2e.close();
  }
  const counts = Object.fromEntries(
    KINDS.map((k) => [k, corpus.queries.filter((q) => q.kind === k).length]),
  );
  const fmt = (x) => x.toFixed(3);
  process.stdout.write(
    `hybrid retrieval — seed ${seed}: ${corpus.docs.length} documents, ${corpus.queries.length} queries ` +
      `(${KINDS.map((k) => `${counts[k]} ${k}`).join(", ")}); recall@5 / nDCG@10\n\n`,
  );
  process.stdout.write(
    `${formatTable(
      ["system", ...KINDS, "all (mixed set)"],
      rows.map((r) => [
        r.system,
        ...[...KINDS, "all"].map((g) => `${fmt(r[g].recall5)} / ${fmt(r[g].ndcg10)}`),
      ]),
      { markdown: true },
    )}\n\n`,
  );
  const all = (name) => rows.find((r) => r.system === name).all;
  const hybrid = all("hybrid: RRF + MMR");
  const best = ["BM25 alone", "embeddings alone"].map(all);
  const beats = (m) => best.every((b) => hybrid[m] > b[m]);
  process.stdout.write(
    `hybrid (RRF + MMR) vs the better single ranking on all ${corpus.queries.length} queries: ` +
      `recall@5 ${beats("recall5") ? "higher" : "NOT higher"}, nDCG@10 ${beats("ndcg10") ? "higher" : "NOT higher"}.\n`,
  );
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) await main();

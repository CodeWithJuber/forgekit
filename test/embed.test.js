// The optional embeddings tier (ADR-0005): provider resolution, the disk cache,
// graceful degradation to MinHash, and the wire-in to reuse lookup + Eq. 3 retrieval.
// NO network anywhere — the provider is test/fixtures/fake_embed.mjs (deterministic
// hash-based pseudo-vectors that make two designated spec strings close).
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mulberry32 } from "../bench/bench.mjs";
import {
  CACHE_DEFAULT_MB,
  CACHE_LIMIT_MB,
  cacheEntry,
  cacheMaxBytes,
  cacheVector,
  claimSim,
  cosine,
  dequantize,
  embed,
  embedCachePath,
  getProvider,
  quantize,
  simLabel,
} from "../src/embed.js";
import { mintClaim, retrieve, score } from "../src/ledger.js";
import { appendEvidence, putClaim, repoLedger } from "../src/ledger_store.js";
import { artifactClaim, describeFile, lookup, mintArtifact, reuseQuery } from "../src/reuse.js";
import { epochDay } from "../src/util.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/fake_embed.mjs", import.meta.url));
const fakeCmd = (flags = "") => `cmd:node ${FAKE}${flags ? ` ${flags}` : ""}`;
const tmp = () => mkdtempSync(join(tmpdir(), "forge-embed-"));
/** A one-commit git repo: store-level evidence must cite a git object that resolves here
 *  (the only ref type forge re-derives). Returns {root, head}. */
const gitTmp = () => {
  const root = tmp();
  const g = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  g("init");
  g("config", "user.email", "t@t.t");
  g("config", "user.name", "t");
  writeFileSync(join(root, "f.txt"), "x");
  g("add", "-A");
  g("commit", "-m", "init");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  return { root, head };
};

/** Run fn with env vars set, restore after (getProvider re-resolves per env value). */
const withEnv = (vars, fn) => {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

const spawnCount = (log) =>
  existsSync(log) ? readFileSync(log, "utf8").split("spawn").length - 1 : 0;

// --- provider resolution ---------------------------------------------------------------

test("getProvider: unset → null (MinHash default); cmd:/http: parsed; unknown scheme → null", () => {
  withEnv({ FORGE_EMBED: undefined }, () => assert.equal(getProvider(), null));
  withEnv({ FORGE_EMBED: "cmd:my-embedder --local" }, () =>
    assert.deepEqual(getProvider(), { kind: "cmd", cmd: "my-embedder --local" }),
  );
  withEnv({ FORGE_EMBED: "http:https://api.example.com/v1/embeddings" }, () =>
    assert.deepEqual(getProvider(), { kind: "http", url: "https://api.example.com/v1/embeddings" }),
  );
  withEnv({ FORGE_EMBED: "https://api.example.com/v1/embeddings" }, () =>
    assert.deepEqual(getProvider(), { kind: "http", url: "https://api.example.com/v1/embeddings" }),
  );
  withEnv({ FORGE_EMBED: "sqlite:whatever" }, () => assert.equal(getProvider(), null));
});

test("cosine: identical → 1, orthogonal → 0, opposite → -1, degenerate → 0 (never NaN)", () => {
  assert.ok(Math.abs(cosine([1, 2, 3], [1, 2, 3]) - 1) < 1e-12);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([1, 1], [-1, -1]), -1);
  assert.equal(cosine([], []), 0);
  assert.equal(cosine([0, 0], [1, 1]), 0);
});

test("cosine regression (E5): huge, tiny and non-finite components never yield NaN", () => {
  // Unscaled, 1e200² overflowed to Infinity and Infinity/Infinity = NaN, contradicting
  // "never NaN"; 1e-200² underflowed to 0 and a real vector read as the zero vector.
  assert.equal(cosine([1e200, 1e200], [1e200, 1e200]), 1);
  assert.equal(cosine([1e200, 0], [0, 1e200]), 0);
  assert.equal(cosine([1e-200, 0], [3e-200, 0]), 1);
  assert.ok(Math.abs(cosine([3e160, 4e160], [6, 8]) - 1) < 1e-12, "mixed scales");
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
    assert.equal(cosine([bad, 1], [1, 1]), 0, `${bad} component → 0`);
  for (let i = 0; i < 50; i++) {
    const v = Array.from({ length: 8 }, (_, j) => Math.sin(i * 7 + j) * 10 ** ((i % 9) - 4));
    const c = cosine(v, v);
    assert.ok(c <= 1 && c >= -1, `bounded: ${c}`);
  }
});

// --- embed + the disk cache --------------------------------------------------------------

test("embed: fake provider returns aligned vectors; cache hit avoids re-spawning", () => {
  const root = tmp();
  const log = join(root, "spawns.log");
  withEnv({ FORGE_EMBED: fakeCmd(), FAKE_EMBED_LOG: log }, () => {
    const v1 = embed(["delete a user account", "write a css toggle"], { root });
    assert.ok(v1);
    assert.equal(v1.length, 2);
    assert.ok(v1.every((v) => Array.isArray(v) && v.length === 32));
    assert.equal(spawnCount(log), 1);
    assert.ok(existsSync(embedCachePath(root)), "vectors persisted to .forge/embed-cache.jsonl");

    // Same texts again: fully served from disk — the provider is NOT re-spawned.
    const v2 = embed(["delete a user account", "write a css toggle"], { root });
    assert.deepEqual(v2, v1);
    assert.equal(spawnCount(log), 1, "cache hit avoided a provider spawn");

    // A new text spawns once more, embedding ONLY the miss.
    const v3 = embed(["delete a user account", "something brand new"], { root });
    assert.deepEqual(v3[0], v1[0]);
    assert.equal(spawnCount(log), 2);
  });
});

test("embed cache memo: own appends are seen without a re-read; another writer's change is too", () => {
  const root = tmp();
  const log = join(root, "spawns.log");
  withEnv({ FORGE_EMBED: fakeCmd(), FAKE_EMBED_LOG: log }, () => {
    const a = embed(["alpha text one"], { root });
    // This process appended "beta"; the in-process memo must serve it with no new spawn.
    const b = embed(["beta text two"], { root });
    assert.equal(spawnCount(log), 2);
    assert.deepEqual(embed(["alpha text one", "beta text two"], { root }), [a[0], b[0]]);
    assert.equal(spawnCount(log), 2, "both served from the memo/cache");

    // Another process rewrites the file (drops beta): size and mtime change, the memo is
    // dropped, and beta is a miss again (one more spawn), never a stale hit.
    const path = embedCachePath(root);
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    writeFileSync(path, `${lines[0]}\n`);
    embed(["beta text two"], { root });
    assert.equal(spawnCount(log), 3, "an outside rewrite invalidated the memo");
  });
});

test("embed cache: corrupt lines are skipped, oversized file truncates oldest-first", () => {
  const root = tmp();
  withEnv({ FORGE_EMBED: fakeCmd(), FORGE_EMBED_CACHE_MB: "0.05" }, () => {
    const cap = cacheMaxBytes();
    embed(["alpha"], { root });
    writeFileSync(embedCachePath(root), "garbage not json\n", { flag: "a" });
    assert.ok(embed(["alpha", "beta"], { root }), "corrupt line tolerated");

    // Blow past the cap; the next append rewrites keeping the newest half.
    writeFileSync(embedCachePath(root), `${"x".repeat(cap + 1024)}\n`, { flag: "a" });
    embed(["gamma"], { root });
    const size = readFileSync(embedCachePath(root), "utf8").length;
    assert.ok(size < cap, "cache truncated back under the cap");
    assert.ok(embed(["gamma"], { root }), "newest entries survived the truncation");
  });
});

// --- the int8 cache ------------------------------------------------------------------------

/** Seeded unit-ish Gaussian vectors with a shared component, like sentence embeddings. */
const gaussVecs = (n, d, seed) => {
  const rand = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const common = Array.from({ length: d }, gauss);
  return Array.from({ length: n }, () =>
    common.map((c) => Math.fround((0.7 * c + gauss()) / Math.sqrt(d))),
  );
};
const roundTrip = (v) => cacheVector(JSON.parse(JSON.stringify(cacheEntry("k", v))));

test("quantize: one float32 scale, int8 codes, each component within half a step", () => {
  for (const v of gaussVecs(50, 384, 7)) {
    const z = quantize(v);
    const max = Math.max(...v.map(Math.abs));
    assert.equal(z.s, Math.fround(max / 127), "s = float32(absmax / 127)");
    const q = new Int8Array(Buffer.from(z.q, "base64"));
    assert.equal(q.length, 384);
    assert.equal(Math.max(...Array.from(q, Math.abs)), 127, "the absmax component maps to ±127");
    const back = dequantize(z.q, z.s);
    for (let i = 0; i < v.length; i++)
      assert.ok(Math.abs(back[i] - v[i]) <= z.s / 2 + 1e-12, `component ${i} within s/2`);
    assert.deepEqual(quantize(back), z, "re-encoding a decoded vector changes nothing");
  }
  // A zero vector is all-zero codes at scale 0, and decodes to zeros (cosine 0, never NaN).
  const zero = quantize([0, 0, 0]);
  assert.equal(zero.s, 0);
  assert.deepEqual(dequantize(zero.q, zero.s), [0, 0, 0]);
  // A scale float32 cannot hold falls back to the float form (cacheEntry keeps `v`).
  assert.equal(quantize([1e200, 1]), null);
  assert.equal(quantize([1e-300, 0]), null);
  assert.deepEqual(cacheEntry("k", [1e200, 1]), { k: "k", v: [1e200, 1] });
  for (const [q, s] of [
    [42, 0.1],
    ["", 0.1],
    ["AAE=", -1],
    ["AAE=", Number.NaN],
    ["AAE=", Number.POSITIVE_INFINITY],
    ["AAE=", "0.1"],
  ])
    assert.equal(dequantize(q, s), null, `malformed ${JSON.stringify([q, s])}`);
});

test("quantize: cosine error stays below 1e-2 and the top-10 barely moves (seeded pool)", () => {
  const pool = gaussVecs(400, 384, 11);
  const queries = gaussVecs(20, 384, 12);
  const qPool = pool.map(roundTrip);
  const qQueries = queries.map(roundTrip);
  const top = (sims) =>
    sims
      .map((s, i) => [s, i])
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .slice(0, 10)
      .map((x) => x[1]);
  let sum = 0;
  let max = 0;
  let agree = 0;
  let worst = 10;
  for (let j = 0; j < queries.length; j++) {
    const exact = pool.map((v) => cosine(queries[j], v));
    const quant = qPool.map((v) => cosine(qQueries[j], v));
    for (let i = 0; i < pool.length; i++) {
      const e = Math.abs(exact[i] - quant[i]);
      sum += e;
      max = Math.max(max, e);
    }
    const want = new Set(top(exact));
    const got = top(quant).filter((i) => want.has(i)).length;
    agree += got;
    worst = Math.min(worst, got);
  }
  const mean = sum / (pool.length * queries.length);
  assert.ok(mean < 1e-3, `mean |cosine error| ${mean}`);
  assert.ok(max < 1e-2, `max |cosine error| ${max}`);
  assert.ok(agree / (10 * queries.length) >= 0.95, `top-10 agreement ${agree}`);
  assert.ok(worst >= 9, `worst query kept ${worst} of its top-10`);
});

test("embed cache: new lines are {k, q, s}; cold and warm calls return the same vector", () => {
  const root = tmp();
  const log = join(root, "spawns.log");
  withEnv({ FORGE_EMBED: fakeCmd(), FAKE_EMBED_LOG: log }, () => {
    const [cold] = embed(["delete a user account"], { root });
    const lines = readFileSync(embedCachePath(root), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const line = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(line), ["k", "q", "s"], "no float array on disk");
    assert.deepEqual(cold, cacheVector(line), "the fresh vector IS the cached one");
    const [warm] = embed(["delete a user account"], { root });
    assert.deepEqual(warm, cold);
    assert.equal(spawnCount(log), 1);
  });
});

test("embed cache: an old {k, v} float line is still served, next to new lines", () => {
  const root = tmp();
  const log = join(root, "spawns.log");
  withEnv({ FORGE_EMBED: fakeCmd(), FAKE_EMBED_LOG: log }, () => {
    embed(["alpha"], { root });
    const { k } = JSON.parse(readFileSync(embedCachePath(root), "utf8"));
    const old = Array.from({ length: 32 }, (_, i) => Math.sin(i + 1) / 7);
    writeFileSync(embedCachePath(root), `${JSON.stringify({ k, v: old })}\n`); // a pre-int8 cache
    assert.deepEqual(embed(["alpha"], { root }), [old], "read as written, full precision");
    assert.equal(spawnCount(log), 1, "an old line is a hit");

    const [a, b] = embed(["alpha", "beta"], { root });
    assert.deepEqual(a, old);
    const forms = readFileSync(embedCachePath(root), "utf8")
      .trim()
      .split("\n")
      .map((l) => Object.keys(JSON.parse(l)).join(","));
    assert.deepEqual(forms, ["k,v", "k,q,s"], "only the new vector was written, quantized");
    assert.deepEqual(embed(["alpha", "beta"], { root }), [old, b]);
    assert.equal(spawnCount(log), 2, "both forms served from disk");
  });
});

test("cacheMaxBytes: FORGE_EMBED_CACHE_MB, default 16 MB, clamped to 256 MB", () => {
  const MB = 2 ** 20;
  assert.equal(CACHE_DEFAULT_MB, 16);
  assert.equal(cacheMaxBytes({}), 16 * MB);
  assert.equal(cacheMaxBytes({ FORGE_EMBED_CACHE_MB: "4" }), 4 * MB);
  assert.equal(cacheMaxBytes({ FORGE_EMBED_CACHE_MB: " 64 " }), 64 * MB);
  assert.equal(cacheMaxBytes({ FORGE_EMBED_CACHE_MB: "0.5" }), MB / 2);
  for (const bad of ["", "0", "-3", "abc", "Infinity"])
    assert.equal(cacheMaxBytes({ FORGE_EMBED_CACHE_MB: bad }), 16 * MB, `"${bad}" → default`);
  assert.equal(cacheMaxBytes({ FORGE_EMBED_CACHE_MB: "100000" }), CACHE_LIMIT_MB * MB);
  withEnv({ FORGE_EMBED_CACHE_MB: "2" }, () => assert.equal(cacheMaxBytes(), 2 * MB));
});

test("embed cache: the file never stays above FORGE_EMBED_CACHE_MB; the newest lines survive", () => {
  const root = tmp();
  const log = join(root, "spawns.log");
  withEnv({ FORGE_EMBED: fakeCmd(), FAKE_EMBED_LOG: log, FORGE_EMBED_CACHE_MB: "0.01" }, () => {
    const cap = cacheMaxBytes();
    const batch = (b) => Array.from({ length: 20 }, (_, i) => `text ${b}-${i}`);
    for (let b = 0; b < 8; b++) {
      embed(batch(b), { root });
      const size = statSync(embedCachePath(root)).size;
      assert.ok(size <= cap, `after batch ${b}: ${size} B within the ${cap} B cap`);
    }
    const spawns = spawnCount(log);
    embed(batch(7), { root });
    assert.equal(spawnCount(log), spawns, "the newest batch is still cached");
    embed(batch(0), { root });
    assert.equal(spawnCount(log), spawns + 1, "the oldest was truncated away");
  });
});

test("embed: no provider → null; crash / garbage / timeout → null (clean, no throw)", () => {
  const root = tmp();
  withEnv({ FORGE_EMBED: undefined }, () => assert.equal(embed(["x"], { root }), null));
  withEnv({ FORGE_EMBED: fakeCmd("--crash") }, () => assert.equal(embed(["x"], { root }), null));
  withEnv({ FORGE_EMBED: fakeCmd("--garbage") }, () => assert.equal(embed(["x"], { root }), null));
  withEnv({ FORGE_EMBED: fakeCmd("--sleep 5000"), FORGE_EMBED_TIMEOUT_MS: "300" }, () =>
    assert.equal(embed(["x"], { root }), null),
  );
});

// --- the load-bearing proof: a near-hit MinHash misses, the provider finds ---------------

// Two short specs, one changed word. MinHash's honest limit: 4 tokens make ONE shingle
// each, the shingles differ, so estimated Jaccard ≈ 0 — far below ADAPT_J.
const STORED = "delete a user account";
const REWORDED = "remove a user account";

// The artifact's code must be a REAL file with its real digest: a pointer to a missing or
// changed file is never served (review F05), and these tests are about the similarity tier.
const realArtifactFile = (root) => {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "users.js"), "export function deleteUser(id) {}\n");
  return describeFile(root, "src/users.js").code;
};

const verifiedArtifactRoot = () => {
  const { root, head } = gitTmp();
  const m = mintArtifact(
    repoLedger(root),
    { spec: STORED, code: realArtifactFile(root) },
    { evidence: { oracle: "test.run", result: "confirm", ref: `git:${head}` }, t: 0 },
  );
  assert.equal(m.ok, true);
  return root;
};

test("reuseQuery: short reworded spec — MinHash misses, the embedding provider near-hits", () => {
  const root = verifiedArtifactRoot();

  // Baseline (no provider): the documented weakness — a one-word change is a miss.
  const miss = withEnv({ FORGE_EMBED: undefined }, () => reuseQuery(root, REWORDED, { nowDay: 0 }));
  assert.equal(miss.tier, "miss");
  assert.equal(miss.sim, "minhash");

  // With the provider: same query becomes a near hit above the 0.85 cosine bar.
  const hit = withEnv({ FORGE_EMBED: fakeCmd() }, () => reuseQuery(root, REWORDED, { nowDay: 0 }));
  assert.equal(hit.tier, "near");
  assert.equal(hit.sim, "embed(cmd)");
  assert.equal(hit.simBackend, "embed");
  assert.ok(hit.similarity >= 0.85, `cosine ${hit.similarity} clears NEAR_COS`);
  assert.equal(hit.jaccard, undefined, "jaccard keeps its honest meaning on the embed backend");
});

test("reuseQuery: provider crash/timeout → clean MinHash fallback, zero behavior change", () => {
  const root = verifiedArtifactRoot();
  for (const flags of ["--crash", "--garbage"]) {
    const r = withEnv({ FORGE_EMBED: fakeCmd(flags) }, () =>
      reuseQuery(root, STORED, { nowDay: 0 }),
    );
    assert.equal(r.tier, "exact", `provider ${flags} did not break the lexical path`);
    assert.equal(r.sim, "minhash", "a failed provider is reported as the MinHash backend");
    const miss = withEnv({ FORGE_EMBED: fakeCmd(flags) }, () =>
      reuseQuery(root, REWORDED, { nowDay: 0 }),
    );
    assert.equal(miss.tier, "miss", "no silent half-backend: fallback IS the MinHash result");
  }
});

test("lookup: per-candidate fallback — a candidate with no vector still ranks by Jaccard", () => {
  const LONG =
    "implement a token bucket rate limiter for the public api gateway with configurable " +
    "burst size and sliding window fallback";
  const verified = (spec) => {
    const c = artifactClaim({ spec, code: { path: "src/x.js", sha256: "b".repeat(64) } }, 0).claim;
    c.evidence = [
      {
        oracle: "test.run",
        result: "confirm",
        ref: "git:c0ffee1",
        author: "ci",
        t: 0,
        w: 0.8,
        h: "d".repeat(64),
      },
    ];
    return c;
  };
  const a = verified(LONG); // vector "missing" → MinHash decides (reworded → near by Jaccard)
  const b = verified("render the marketing landing page hero section"); // embed says adapt-close
  const sim = (_q, c) => (c.id === b.id ? 0.75 : null);
  const r = lookup([a, b], LONG.replace("fallback", "backup"), { nowDay: 0, sim });
  assert.equal(r.tier, "near", "MinHash near beats the embed adapt candidate");
  assert.equal(r.artifact.id, a.id);
  assert.equal(r.simBackend, "minhash");
  assert.ok(r.jaccard >= 0.8);
  // Without the lexical candidate, the embed-scored one serves at the adapt tier.
  const r2 = lookup([b], LONG, { nowDay: 0, sim });
  assert.deepEqual(
    { tier: r2.tier, backend: r2.simBackend, similarity: r2.similarity },
    { tier: "adapt", backend: "embed", similarity: 0.75 },
  );
});

// --- ledger retrieval (Eq. 3) -------------------------------------------------------------

const factClaim = (name, text) => {
  const m = mintClaim({ kind: "fact", body: { name, text }, scope: { level: "repo" }, t: 0 });
  assert.equal(m.ok, true);
  return m.claim;
};

test("score/retrieve: injected sim replaces rel; null and negatives degrade safely", () => {
  const a = factClaim("a", "delete a user account");
  const b = factClaim("b", "configure the linter rules");
  // sim says b is the semantic match — retrieval order flips vs. the lexical default.
  const sim = (_q, c) => (c.body.name === "b" ? 0.95 : 0.1);
  const lex = retrieve("delete a user account", [a, b], { nowDay: 0 });
  assert.equal(lex[0].claim.body.name, "a");
  const sem = retrieve("delete a user account", [a, b], { nowDay: 0, sim });
  assert.equal(sem[0].claim.body.name, "b");
  // Negative cosine clamps to 0 (irrelevant, not anti-relevant): equals rel=0 score.
  const neg = score("q", a, { nowDay: 0, sim: () => -0.9 });
  const zero = score("q", a, { nowDay: 0, sim: () => 0 });
  assert.equal(neg, zero);
  // sim → null falls back to MinHash rel per claim.
  const viaNull = score("delete a user account", a, { nowDay: 0, sim: () => null });
  const viaLex = score("delete a user account", a, { nowDay: 0 });
  assert.equal(viaNull, viaLex);
});

test("claimSim: one provider call covers query+candidates; unset/failure → null", () => {
  const root = tmp();
  const a = factClaim("a", STORED);
  const b = factClaim("b", "unrelated build tooling notes");
  withEnv({ FORGE_EMBED: undefined }, () =>
    assert.equal(
      claimSim(root, REWORDED, [a, b], (c) => c.body.text),
      null,
    ),
  );
  withEnv({ FORGE_EMBED: fakeCmd("--crash") }, () =>
    assert.equal(
      claimSim(root, REWORDED, [a, b], (c) => c.body.text),
      null,
    ),
  );
  withEnv({ FORGE_EMBED: fakeCmd() }, () => {
    const sim = claimSim(root, REWORDED, [a, b], (c) => c.body.text);
    assert.ok(sim);
    assert.ok(sim(REWORDED, a) > 0.85, "designated pair is close");
    assert.ok(sim(REWORDED, b) < 0.7, "unrelated text stays below the adapt bar");
    assert.equal(simLabel(sim), "embed(cmd)");
    assert.equal(simLabel(null), "minhash");
  });
});

// --- CLI: the backend line ------------------------------------------------------------------

test("forge ledger query / reuse query print which similarity backend served", () => {
  const { root: cwd, head } = gitTmp();
  const dir = repoLedger(cwd);
  const claim = factClaim("users", STORED);
  putClaim(dir, claim);
  appendEvidence(dir, claim.id, {
    oracle: "test.run",
    result: "confirm",
    ref: `git:${head}`,
    t: 0,
    w: 0.8,
    h: "c".repeat(64),
  });
  // The reuse path needs a verified ARTIFACT (specSim only embeds artifact claims);
  // evidence is stamped TODAY because the spawned CLI evaluates val at epochDay().
  const m = mintArtifact(
    dir,
    { spec: STORED, code: realArtifactFile(cwd) },
    {
      evidence: { oracle: "test.run", result: "confirm", ref: `git:${head.slice(0, 12)}` },
      t: epochDay(),
    },
  );
  assert.equal(m.ok, true);

  const run = (args, env) =>
    spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });

  const lex = run(["ledger", "query", REWORDED], { FORGE_EMBED: "" });
  assert.equal(lex.status, 0);
  assert.match(lex.stdout, /sim: minhash/);

  const sem = run(["ledger", "query", REWORDED], { FORGE_EMBED: fakeCmd() });
  assert.equal(sem.status, 0);
  assert.match(sem.stdout, /sim: embed\(cmd\)/);

  const reuse = run(["reuse", "query", REWORDED], { FORGE_EMBED: fakeCmd() });
  assert.equal(reuse.status, 0);
  assert.match(reuse.stdout, /sim: embed\(cmd\)/);
  assert.match(reuse.stdout, /NEAR hit/, "the CLI end-to-end near-hit that MinHash misses");
  const reuseLex = run(["reuse", "query", REWORDED], { FORGE_EMBED: "" });
  assert.match(reuseLex.stdout, /sim: minhash/);
  assert.match(reuseLex.stdout, /miss —/);
});

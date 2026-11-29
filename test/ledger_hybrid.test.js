// `forge ledger query --hybrid` (ledger.js retrieveFused): RRF over two complete Eq. 3
// rankings — lexical rel and embedding rel — as a separate mode; Eq. 3 and the default query
// are untouched.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mulberry32 } from "../bench/bench.mjs";
import { mintClaim, retrieve, retrieveFused, score } from "../src/ledger.js";
import { putClaim, repoLedger } from "../src/ledger_store.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/fake_embed.mjs", import.meta.url));

const fact = (name, text, t = 0) => {
  const m = mintClaim({ kind: "fact", body: { name, text }, scope: { level: "repo" }, t });
  assert.equal(m.ok, true);
  return m.claim;
};
const CLAIMS = [
  fact("users", "delete a user account through the admin API"),
  fact("retry", "retry failed uploads with exponential backoff", 3),
  fact("cache", "the read cache evicts a key on every write"),
  fact("csv", "parse a csv file with the streaming reader", 5),
  fact("auth", "login tokens expire after one hour"),
  fact("export", "remove a user account only after an export"),
];
const QUERY = "remove the user account";

test("without a usable sim the fused mode is the default query's order", () => {
  const plain = retrieve(QUERY, CLAIMS, { nowDay: 10, budget: 8 });
  for (const sim of [undefined, null, () => null]) {
    const fused = retrieveFused(QUERY, CLAIMS, { nowDay: 10, budget: 8, sim });
    assert.equal(fused.mode, "rrf(eq3 lexical)");
    assert.deepEqual(
      fused.rows.map((r) => r.claim.id),
      plain.map((r) => r.claim.id),
    );
    fused.rows.forEach((r, i) => {
      assert.equal(r.lexical.rank, i + 1);
      assert.equal(r.lexical.score, plain[i].score, "each input row is its Eq. 3 score");
      assert.equal(r.semantic, null);
      assert.equal(r.score, 1 / (60 + i + 1));
    });
  }
  // One claim without a cosine: retrieve() would fall back to lexical for all, and so does
  // the embedding side here — never a ranking that mixes cosine with Jaccard.
  const partial = (_q, c) => (c === CLAIMS[2] ? null : 0.5);
  assert.equal(retrieveFused(QUERY, CLAIMS, { nowDay: 10, sim: partial }).mode, "rrf(eq3 lexical)");
});

test("with a sim: Σ 1/(60 + rank) over the lexical and the embedding Eq. 3 rankings", () => {
  const cos = new Map(CLAIMS.map((c, i) => [c, [0.2, 0.1, 0.05, 0.3, 0.15, 0.9][i]]));
  const sim = (_q, c) => cos.get(c);
  const fused = retrieveFused(QUERY, CLAIMS, { nowDay: 10, budget: 8, sim });
  assert.equal(fused.mode, "rrf(eq3 lexical, eq3 embed)");
  const lexical = retrieve(QUERY, CLAIMS, { nowDay: 10, budget: 8 });
  const semantic = retrieve(QUERY, CLAIMS, { nowDay: 10, budget: 8, sim });
  const rank = (list, c) => list.findIndex((r) => r.claim === c) + 1;
  for (const r of fused.rows) {
    assert.equal(r.lexical.rank, rank(lexical, r.claim));
    assert.equal(r.semantic?.rank, rank(semantic, r.claim));
    assert.equal(r.semantic?.score, score(QUERY, r.claim, { nowDay: 10, sim }));
    assert.equal(r.score, 1 / (60 + r.lexical.rank) + 1 / (60 + r.semantic.rank));
  }
  for (let i = 1; i < fused.rows.length; i++)
    assert.ok(fused.rows[i - 1].score >= fused.rows[i].score);
  assert.equal(retrieveFused(QUERY, CLAIMS, { nowDay: 10, budget: 2, sim }).rows.length, 2);
  assert.deepEqual(retrieveFused(QUERY, [], { sim }).rows, []);
});

test("fusion keeps any order both Eq. 3 rankings agree on (validity still decides)", () => {
  const rand = mulberry32(3);
  for (let trial = 0; trial < 200; trial++) {
    const cos = new Map(CLAIMS.map((c) => [c, rand() * 2 - 1]));
    const sim = (_q, c) => cos.get(c);
    const nowDay = Math.floor(rand() * 400);
    const fused = retrieveFused(QUERY, CLAIMS, { nowDay, budget: 8, sim });
    for (const a of fused.rows)
      for (const b of fused.rows)
        if (a.lexical.rank < b.lexical.rank && a.semantic.rank < b.semantic.rank)
          assert.ok(a.score > b.score);
  }
});

test("retrieveFused leaves Eq. 3 alone: retrieve() and score() answer as before it ran", () => {
  const sim = (_q, c) => (c === CLAIMS[5] ? 0.95 : 0.1);
  const before = retrieve(QUERY, CLAIMS, { nowDay: 10, budget: 8, sim });
  const scores = CLAIMS.map((c) => score(QUERY, c, { nowDay: 10 }));
  retrieveFused(QUERY, CLAIMS, { nowDay: 10, budget: 8, sim });
  assert.deepEqual(retrieve(QUERY, CLAIMS, { nowDay: 10, budget: 8, sim }), before);
  assert.deepEqual(
    CLAIMS.map((c) => score(QUERY, c, { nowDay: 10 })),
    scores,
  );
});

test("CLI: ledger query --hybrid names its mode and ranks; the default query is unchanged", () => {
  const cwd = mkdtempSync(join(tmpdir(), "forge-ledger-hybrid-"));
  execFileSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, "f.txt"), "x");
  const dir = repoLedger(cwd);
  for (const c of CLAIMS) putClaim(dir, c);
  const run = (args, env) => {
    const r = spawnSync(process.execPath, [CLI, "ledger", "query", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", ...env },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const embedEnv = { FORGE_EMBED: `cmd:node ${FAKE}` };
  const hybrid = JSON.parse(run([QUERY, "--hybrid", "--json"], embedEnv));
  assert.equal(hybrid.sim, "embed(cmd)");
  assert.equal(hybrid.rank, "rrf(eq3 lexical, eq3 embed)");
  assert.ok(hybrid.results.length > 0);
  for (const r of hybrid.results) {
    assert.deepEqual(Object.keys(r), [
      "id",
      "kind",
      "score",
      "lexicalRank",
      "semanticRank",
      "lexicalScore",
      "semanticScore",
    ]);
    assert.ok(Math.abs(r.score - (1 / (60 + r.lexicalRank) + 1 / (60 + r.semanticRank))) < 1e-15);
  }
  const text = run([QUERY, "--hybrid"], embedEnv);
  assert.match(text, /sim: embed\(cmd\) {2}rank: rrf\(eq3 lexical, eq3 embed\), k=60/);
  assert.match(text, / L\d+ S\d+ /);

  // No provider: --hybrid says so, and keeps the default query's order.
  const plain = JSON.parse(run([QUERY, "--json"], { FORGE_EMBED: "" }));
  assert.deepEqual(Object.keys(plain), ["sim", "results"]);
  assert.deepEqual(Object.keys(plain.results[0]), ["id", "kind", "score"]);
  const lexOnly = JSON.parse(run([QUERY, "--hybrid", "--json"], { FORGE_EMBED: "" }));
  assert.equal(lexOnly.rank, "rrf(eq3 lexical)");
  assert.deepEqual(
    lexOnly.results.map((r) => r.id),
    plain.results.map((r) => r.id),
  );
  assert.ok(lexOnly.results.every((r) => r.semanticRank === null));
  assert.match(run([QUERY, "--hybrid"], { FORGE_EMBED: "" }), /no embedding ranking/);
  // The default query with a provider still prints Eq. 3 scores, not fused ones.
  const eq3 = JSON.parse(run([QUERY, "--json"], embedEnv));
  assert.deepEqual(Object.keys(eq3.results[0]), ["id", "kind", "score"]);
  assert.ok(eq3.results[0].score > 0.5, "an Eq. 3 sigmoid, not an RRF sum");
});

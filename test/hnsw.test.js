// The one consumer of src/hnsw.js, the ANN path of embed.claimSim: who may build the index, when
// a query uses it, and that what it returns is the exhaustive answer. NO network: the provider
// is test/fixtures/fake_embed.mjs. The index on its own is tested in test/hnsw_index.test.js,
// which packages built from this repository copy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ANN_MIN_CANDIDATES,
  ANN_SHORTLIST,
  claimSim,
  embedCachePath,
  embedIndexPath,
} from "../src/embed.js";
import { HNSW } from "../src/hnsw.js";
import { claimText, mintClaim, retrieve } from "../src/ledger.js";
import { putClaim, repoLedger } from "../src/ledger_store.js";
import { artifactClaim, lookup } from "../src/reuse.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake_embed.mjs", import.meta.url));
const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "forge-hnsw-"));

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

// --- the embed integration ----------------------------------------------------------------

const FAKE_ENV = {
  FORGE_EMBED: `cmd:node ${FAKE}`,
  FORGE_EMBED_MODEL: undefined,
  FORGE_EMBED_ANN: undefined,
};
const SCOPES = ["symbol", "dir", "repo", "global"];
/** A ledger-shaped pool: ages over a year (rec varies), a fifth with confirming evidence
 *  (val varies), mixed scopes — so Eq. 3 is a real blend, not cosine alone. */
const pool = (n, from = 0) =>
  Array.from({ length: n }, (_, j) => {
    const i = from + j;
    const m = mintClaim({
      kind: "fact",
      body: { name: `f${i}`, text: `fact ${i} about module ${i % 97} and its settings` },
      scope: { level: SCOPES[i % 4] },
      t: (i * 7919) % 365,
    });
    assert.equal(m.ok, true);
    if (i % 5 === 0)
      m.claim.evidence = [
        {
          oracle: "test.run",
          result: "confirm",
          ref: "git:c0ffee1",
          author: "ci",
          t: (i * 31) % 365,
          w: 0.8,
          h: "d".repeat(64),
        },
      ];
    return m.claim;
  });
const Q = "how is module 42 configured";
/** The exhaustive path: the same sim with the ANN hints stripped. */
const exhaustive = (sim) => (q, c) => sim(q, c);
/** A file's identity: a call that writes nothing leaves it as it was. */
const stampOf = (path) => {
  const st = statSync(path);
  return `${st.mtimeMs}:${st.size}`;
};
const indexIds = (path) => JSON.parse(readFileSync(path, "utf8")).ids;

// One pool past the threshold and one root whose cache holds it, shared by the gating tests
// below (they run in order): embedding 5k texts and building their index is the slow part.
let big = null;
const BIG = () => {
  big ??= pool(ANN_MIN_CANDIDATES + 50);
  return big;
};
const ROOT = tmp(); // the long-lived process's repo: the build happens here
/** A fresh repo with ROOT's embed cache (warm: no provider call) and, optionally, its index. */
const repoLike = ({ index = false } = {}) => {
  const root = tmp();
  mkdirSync(join(root, ".forge"));
  copyFileSync(embedCachePath(ROOT), embedCachePath(root));
  if (index) copyFileSync(embedIndexPath(ROOT), embedIndexPath(root));
  return root;
};

test("claimSim: inert up to ANN_MIN_CANDIDATES — no index even for a builder, today's sim", () => {
  const root = tmp();
  withEnv(FAKE_ENV, () => {
    const claims = pool(ANN_MIN_CANDIDATES);
    const sim = claimSim(root, Q, claims, claimText, { buildIndex: true });
    assert.ok(sim);
    assert.equal(sim.ceiling, undefined);
    assert.equal(sim.shortlisted, undefined);
    assert.equal(existsSync(embedIndexPath(root)), false, "no index file below the threshold");
    assert.ok(Number.isFinite(sim(Q, claims[0])));
  });
});

test("a one-shot query past the threshold, with no index, stays exhaustive and writes none", () => {
  withEnv(FAKE_ENV, () => {
    const sim = claimSim(ROOT, Q, BIG(), claimText);
    assert.ok(existsSync(embedCachePath(ROOT)), "the candidates were embedded and cached");
    assert.equal(sim.ceiling, undefined, "no ANN hints: every cosine is computed");
    assert.equal(sim.shortlisted, undefined);
    assert.equal(existsSync(embedIndexPath(ROOT)), false, "a one-shot query never builds");
  });
});

test("a long-lived caller builds the index: exact scores, retrieve agrees with exhaustive", () => {
  withEnv(FAKE_ENV, () => {
    const claims = BIG();
    const sim = claimSim(ROOT, Q, claims, claimText, { buildIndex: true, buildBudgetMs: 60_000 });
    const path = embedIndexPath(ROOT);
    assert.ok(existsSync(path), "index persisted next to the embed cache");
    assert.equal(HNSW.fromJSON(JSON.parse(readFileSync(path, "utf8"))).size, claims.length);
    assert.equal(claims.filter((c) => sim.shortlisted(c)).length, ANN_SHORTLIST);
    // The ceiling bounds the unlisted cosines only as far as the shortlist IS the true top-C;
    // HNSW promises no such thing, so measure it.
    const trueTop = [...claims].sort((a, b) => sim(Q, b) - sim(Q, a)).slice(0, ANN_SHORTLIST);
    const found = trueTop.filter((c) => sim.shortlisted(c)).length / ANN_SHORTLIST;
    assert.ok(found >= 0.95, `shortlist recall@${ANN_SHORTLIST} ${found}`);

    let asked = 0;
    const counting = Object.assign(
      (q, c) => {
        asked++;
        return sim(q, c);
      },
      { ceiling: sim.ceiling, shortlisted: sim.shortlisted },
    );
    const exact = new Map(
      retrieve(Q, claims, { nowDay: 365, budget: claims.length, sim: exhaustive(sim) }).map((r) => [
        r.claim.id,
        r.score,
      ]),
    );
    for (const budget of [8, 10]) {
      const ann = retrieve(Q, claims, { nowDay: 365, budget, sim: counting });
      const all = retrieve(Q, claims, { nowDay: 365, budget, sim: exhaustive(sim) });
      const ids = new Set(all.map((r) => r.claim.id));
      const overlap = ann.filter((r) => ids.has(r.claim.id)).length;
      assert.ok(overlap >= budget - 1, `top-${budget} overlap ${overlap}`);
      for (const r of ann)
        assert.equal(r.score, exact.get(r.claim.id), "every returned score is the exact one");
    }
    assert.ok(asked < claims.length / 2, `asked ${asked} of ${2 * claims.length} cosines`);
  });
});

test("a one-shot query uses a persisted index that covers every candidate, and writes nothing", () => {
  withEnv(FAKE_ENV, () => {
    const resident = claimSim(ROOT, Q, BIG(), claimText);
    const root = repoLike({ index: true }); // another path: read from disk, not the memo
    const path = embedIndexPath(root);
    const before = stampOf(path);
    const sim = claimSim(root, Q, BIG(), claimText);
    assert.equal(sim.ceiling, resident.ceiling, "the same index, the same shortlist");
    assert.ok(sim.shortlisted(BIG().find((c) => resident.shortlisted(c))));
    assert.equal(stampOf(path), before, "the index file is only read");
  });
});

test("an index missing candidates: one-shot stays exhaustive; FORGE_EMBED_ANN=1 extends it", () => {
  withEnv(FAKE_ENV, () => {
    const root = repoLike({ index: true });
    const path = embedIndexPath(root);
    const grown = [...BIG(), ...pool(5, BIG().length)];
    const before = stampOf(path);
    assert.equal(claimSim(root, Q, grown, claimText).ceiling, undefined, "not current: exhaustive");
    assert.equal(stampOf(path), before, "and nothing was added");

    const ids = indexIds(path);
    const sim = withEnv({ FORGE_EMBED_ANN: "1" }, () => claimSim(root, Q, grown, claimText));
    assert.ok(sim.ceiling !== undefined, "FORGE_EMBED_ANN=1 lets a one-shot process build");
    const after = indexIds(path);
    assert.equal(after.length, ids.length + 5);
    assert.deepEqual(after.slice(0, ids.length), ids, "existing nodes kept, not rebuilt");

    // FORGE_EMBED_ANN=0: no ANN anywhere — not for a builder, not with a current index.
    const now = stampOf(path);
    withEnv({ FORGE_EMBED_ANN: "0" }, () => {
      const off = claimSim(root, Q, grown, claimText, { buildIndex: true });
      assert.equal(off.ceiling, undefined);
      assert.equal(off.shortlisted, undefined);
      const fresh = repoLike();
      claimSim(fresh, Q, BIG(), claimText, { buildIndex: true });
      assert.equal(existsSync(embedIndexPath(fresh)), false, "no index is built either");
    });
    assert.equal(stampOf(path), now);
  });
});

test("the build is bounded: an unfinished slice is persisted, answered exhaustively, resumed", () => {
  withEnv(FAKE_ENV, () => {
    const root = repoLike();
    const path = embedIndexPath(root);
    const first = claimSim(root, Q, BIG(), claimText, { buildIndex: true, buildBudgetMs: 1 });
    assert.equal(first.ceiling, undefined, "out of budget: this call is exhaustive");
    const partial = indexIds(path).length;
    assert.ok(partial > 0 && partial < BIG().length, `a ${partial}-vector slice was persisted`);

    const done = claimSim(root, Q, BIG(), claimText, { buildIndex: true, buildBudgetMs: 60_000 });
    assert.ok(done.ceiling !== undefined, "the next call finished it and used it");
    assert.equal(
      readFileSync(path, "utf8"),
      readFileSync(embedIndexPath(ROOT), "utf8"),
      "a sliced build is byte-identical to one built in one go",
    );

    // A corrupt file never breaks a query: a one-shot leaves it alone, a builder starts over.
    writeFileSync(path, "{ not json");
    assert.equal(claimSim(root, Q, BIG(), claimText).ceiling, undefined);
    assert.equal(readFileSync(path, "utf8"), "{ not json", "a one-shot query writes nothing");
    claimSim(root, Q, BIG(), claimText, { buildIndex: true, buildBudgetMs: 1 });
    const restarted = HNSW.fromJSON(JSON.parse(readFileSync(path, "utf8"))).size;
    assert.ok(restarted > 0 && restarted < BIG().length, "a builder replaced it with a new slice");
  });
});

test("wiring: the MCP server builds the index; `forge ledger query` only uses a complete one", async () => {
  const root = tmp();
  const dir = repoLedger(root);
  for (const c of BIG()) assert.equal(putClaim(dir, c).ok, true);
  const env = { ...process.env, FORGE_EMBED: FAKE_ENV.FORGE_EMBED };
  delete env.FORGE_EMBED_ANN;
  delete env.FORGE_EMBED_MODEL;
  const cli = () => {
    const r = spawnSync(process.execPath, [CLI, "ledger", "query", Q, "--json"], {
      cwd: root,
      env,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const path = withEnv(FAKE_ENV, () => embedIndexPath(root));

  const cold = cli();
  assert.equal(cold.sim, "embed(cmd)");
  assert.equal(existsSync(path), false, "a one-shot CLI query never builds");

  // The server reads FORGE_ROOT once, when it is imported; nothing else here imports it.
  const prev = { root: process.env.FORGE_ROOT, embed: process.env.FORGE_EMBED };
  process.env.FORGE_ROOT = root;
  process.env.FORGE_EMBED = FAKE_ENV.FORGE_EMBED;
  let served;
  try {
    const { handle } = await import("../src/cortex_mcp.js");
    const call = async () => {
      const params = { name: "forge_ledger_query", arguments: { query: Q } };
      const r = await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
      return JSON.parse(r.result.content[0].text);
    };
    served = await call(); // a slow machine may need more than one build slice
    for (let i = 0; served.sim !== "embed(cmd)+hnsw" && i < 20; i++) served = await call();
  } finally {
    for (const [k, v] of [
      ["FORGE_ROOT", prev.root],
      ["FORGE_EMBED", prev.embed],
    ])
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
  assert.equal(served.sim, "embed(cmd)+hnsw", "the server built the index and used it");

  const before = stampOf(path);
  const warm = cli();
  assert.equal(warm.sim, "embed(cmd)+hnsw", "a complete index serves a one-shot query");
  assert.equal(stampOf(path), before, "which only reads it");
  const exact = new Map(cold.results.map((r) => [r.id, r.score]));
  const shared = warm.results.filter((r) => exact.has(r.id));
  assert.ok(shared.length >= cold.results.length - 1, `top-8 overlap ${shared.length}`);
  for (const r of shared) assert.equal(r.score, exact.get(r.id), "the exact score, either way");
});

test("embedIndexPath: keyed by provider identity and model; null without a provider", () => {
  const root = tmp();
  const a = withEnv({ FORGE_EMBED: "cmd:embed-a", FORGE_EMBED_MODEL: undefined }, () =>
    embedIndexPath(root),
  );
  const b = withEnv({ FORGE_EMBED: "cmd:embed-b", FORGE_EMBED_MODEL: undefined }, () =>
    embedIndexPath(root),
  );
  const m = withEnv({ FORGE_EMBED: "cmd:embed-a", FORGE_EMBED_MODEL: "large" }, () =>
    embedIndexPath(root),
  );
  assert.match(a, /\.forge[\\/]embed-hnsw-[0-9a-f]{16}\.json$/);
  assert.equal(new Set([a, b, m]).size, 3, "a provider or model change never mixes spaces");
  assert.equal(
    withEnv({ FORGE_EMBED: undefined }, () => embedIndexPath(root)),
    null,
  );
});

test("reuse.lookup: off the shortlist and under ADAPT_COS a candidate is never asked", () => {
  const artifact = (spec) =>
    artifactClaim({ spec, code: { path: "src/x.js", sha256: "b".repeat(64) } }, 0).claim;
  const a = artifact("render the settings page");
  const b = artifact("parse the deploy manifest");
  const asked = [];
  const base = (_q, c) => {
    asked.push(c.id);
    return c.id === a.id ? 0.6 : 0.2;
  };
  const hinted = Object.assign(base, { ceiling: 0.3, shortlisted: (c) => c.id === a.id });
  const r = lookup([a, b], "something else entirely", { nowDay: 0, sim: hinted });
  assert.equal(r.tier, "miss");
  assert.deepEqual(asked, [a.id], "b's cosine is provably below ADAPT_COS: not computed");
});

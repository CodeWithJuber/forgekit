// `forge sources search` with an embedding provider: hybrid BM25 + cosine, RRF, MMR — and
// without one, byte-for-byte the output recorded from the implementation that preceded it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { conceptEmbed } from "../bench/retrieval.mjs";
import { initSources, searchSources, sourcesCacheDir, syncSources } from "../src/sources.js";
import {
  CORPUS,
  EXTRA,
  normalize,
  normalizeText,
  sourcesFor,
  writeCorpus,
} from "./fixtures/hybrid_corpus.mjs";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const FAKE = fileURLToPath(new URL("./fixtures/fake_embed.mjs", import.meta.url));
const GOLDEN = JSON.parse(
  readFileSync(new URL("./fixtures/sources_lexical_golden.json", import.meta.url), "utf8"),
);
const base = realpathSync(mkdtempSync(join(tmpdir(), "forge-hybrid-")));
const oldHome = process.env.FORGE_HOME;
process.env.FORGE_HOME = join(base, "private");
const docs = join(base, "docs");
const extra = join(base, "extra");
const root = join(base, "repo");
const embed = (texts) => texts.map(conceptEmbed);

before(async () => {
  writeCorpus(docs, CORPUS);
  writeCorpus(extra, EXTRA);
  mkdirSync(root);
  const { configPath } = initSources(root);
  writeFileSync(configPath, JSON.stringify({ sources: sourcesFor(docs, extra) }));
  assert.ok((await syncSources(root)).ok);
});
after(() => {
  if (oldHome === undefined) delete process.env.FORGE_HOME;
  else process.env.FORGE_HOME = oldHome;
  rmSync(base, { recursive: true, force: true });
});

const cli = (args, env = {}) => {
  const r = spawnSync(process.execPath, [CLI, "sources", "search", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

/** The hit's cited lines hold exactly its text: the first shown line is on lineStart, the
 *  last on lineEnd, and the span contains the whole text. */
function assertCited(lines, hit) {
  const body = hit.text.trim();
  const parts = body.split("\n");
  assert.equal(typeof hit.lineStart, "number");
  const span = lines.slice(hit.lineStart - 1, hit.lineEnd);
  assert.ok(span.join("\n").includes(body), `${hit.cite} holds its text`);
  assert.ok(span[0].includes(parts[0]), `${hit.cite} starts on the text's first line`);
  assert.ok(span.at(-1).includes(parts.at(-1)), `${hit.cite} ends on the text's last line`);
}
const fileLines = (hit) =>
  readFileSync(join(hit.sourceId === "docs" ? docs : extra, hit.path), "utf8").split(/\r?\n/);

test("no provider: searchSources is byte-identical to the pre-hybrid implementation", () => {
  assert.ok(GOLDEN.api.length >= 8);
  for (const { query, options, report } of GOLDEN.api)
    assert.deepEqual(normalize(searchSources(root, query, options)), report, query);
});

test("no provider: the CLI prints byte-identical text and --json; --lexical forces that path", () => {
  for (const { args, stdout } of GOLDEN.cli) {
    assert.equal(normalizeText(cli(args)), stdout, args.join(" "));
    assert.equal(
      normalizeText(cli([...args, "--lexical"], { FORGE_EMBED: `cmd:node ${FAKE}` })),
      stdout,
      `${args.join(" ")} --lexical`,
    );
  }
});

test("a provider that cannot embed the query leaves the lexical result, plus one warning", () => {
  for (const { query, options, report } of GOLDEN.api) {
    const r = normalize(searchSources(root, query, { ...options, embed: () => null }));
    assert.deepEqual(r, {
      ...report,
      warnings: [...report.warnings, "embedding provider unavailable: lexical ranking only"],
    });
  }
  assert.throws(() => searchSources(root, "x", { embed: /** @type {any} */ ("cmd") }), /embed/);
  // A crashing provider through the CLI: the same lexical text, the warning appended.
  const { args, stdout } = GOLDEN.cli[0];
  assert.equal(
    normalizeText(cli(args, { FORGE_EMBED: `cmd:node ${FAKE} --crash` })),
    `${stdout.trimEnd()}\nembedding provider unavailable: lexical ranking only\n`,
  );
});

test("hybrid: a paraphrase BM25 cannot see is found through the embedding ranking", () => {
  const query = "erase member profile"; // the corpus says "remove a user account"
  assert.deepEqual(searchSources(root, query).hits, [], "lexical search finds nothing");
  const r = searchSources(root, query, { embed });
  assert.equal(r.mode, "hybrid");
  assert.equal(r.fusion.method, "rrf");
  assert.equal(r.fusion.k, 60);
  assert.equal(r.fusion.mmrLambda, 0.9);
  assert.equal(r.fusion.embedded, r.fusion.chunks);
  const top = r.hits[0];
  assert.equal(top.path, "docs/accounts.md");
  assert.equal(top.lexicalRank, null);
  assert.equal(top.semanticRank, 1);
  assert.equal(top.fusedScore, 1 / 61);
  assert.equal(top.score, top.fusedScore);
  // The excerpt opens 90 characters before the first query term ("profile" in "profiles"),
  // and the cite is the lines of exactly that excerpt.
  assert.equal(top.cite, "docs/accounts.md:3-7");
  assertCited(fileLines(top), top);
});

test("hybrid: an exact identifier still comes first through BM25", () => {
  const r = searchSources(root, "ERR_CFG_4471", { embed });
  const top = r.hits[0];
  assert.equal(top.path, "src/config.js");
  assert.equal(top.lexicalRank, 1);
  assert.equal(typeof top.semanticRank, "number");
  assert.ok(top.fusedScore > 1 / 61, "ranked by both lists");
});

test("hybrid citations: every hit cites path:start-end, exactly the lines of its text", () => {
  const seen = new Set();
  for (const query of [
    "retry backoff jitter",
    "cache eviction import hit rate",
    "rollback plan checklist step",
    "commission ledger dispute",
    "settings file missing",
    "erase member profile",
  ]) {
    for (const budget of [60, 600, 4000]) {
      const r = searchSources(root, query, { embed, budget });
      assert.ok(r.hits.length > 0, query);
      for (const hit of r.hits) {
        assert.equal(hit.cite, `${hit.path}:${hit.lineStart}-${hit.lineEnd}`);
        assertCited(fileLines(hit), hit);
        seen.add(hit.cite);
      }
      // The text lines carry the cite in place of path + locator.
      const lines = r.text.split("\n");
      assert.equal(lines.length, r.hits.length);
      r.hits.forEach((hit, i) => {
        assert.ok(lines[i].startsWith(JSON.stringify([hit.sourceId, hit.cite, hit.cachedAt])));
      });
    }
  }
  // The indexer trimmed notes.txt's three leading blank lines and every file's final newline;
  // the citations still land on the real lines.
  assert.ok([...seen].some((c) => c.startsWith("notes.txt:4-4")));
  assert.ok(![...seen].some((c) => c === "docs/accounts.md:1-8"));
});

test("hybrid packing stays inside the token budget and the 12-hit cap", () => {
  for (const budget of [1, 12, 25, 60, 120, 600, 8192]) {
    const r = searchSources(root, "retry cache settings ledger rollback", { embed, budget });
    assert.ok(r.estimatedTokens <= budget, `${r.estimatedTokens} ≤ ${budget}`);
    assert.equal(Math.ceil(r.text.length / 3.6), r.estimatedTokens);
    assert.ok(r.hits.length <= 12);
  }
  const wide = searchSources(root, "retry cache settings ledger rollback", { embed, budget: 8192 });
  assert.equal(wide.hits.length, 12);
  assert.equal(new Set(wide.hits.map((h) => `${h.cite}`)).size, 12, "no hit repeats");
});

test("hybrid MMR demotes a duplicate below a less relevant, different passage", async () => {
  const dir = realpathSync(mkdtempSync(join(base, "dups-")));
  const same = "Retry with exponential backoff and jitter after a failed call.\n";
  writeCorpus(dir, {
    "a-dup.md": same,
    "b-dup.md": same,
    "c-other.md": "Retry budgets cap how often a client may back off.\n",
    "d.md": "The ledger records commission payments.\n",
    "e.md": "Accounts are purged after thirty days.\n",
    "f.md": "Images are resized into thumbnails.\n",
    "g.md": "Email notifications batch every hour.\n",
    "h.md": "The scheduler runs nightly exports.\n",
  });
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const { configPath } = initSources(repo);
  writeFileSync(
    configPath,
    JSON.stringify({ sources: [{ id: "kb", provider: "local", root: dir }] }),
  );
  assert.ok((await syncSources(repo)).ok);
  const r = searchSources(repo, "retry backoff", { embed, budget: 8192 });
  const by = Object.fromEntries(r.hits.map((h) => [h.path, h]));
  assert.equal(r.hits[0].path, "a-dup.md");
  assert.ok(by["b-dup.md"].fusedScore > by["c-other.md"].fusedScore, "fusion ranks the copy 2nd");
  assert.equal(r.hits[1].path, "c-other.md", "MMR puts the different passage before the copy");
  const lexical = searchSources(repo, "retry backoff");
  assert.deepEqual(
    lexical.hits.slice(0, 2).map((h) => h.path),
    ["a-dup.md", "b-dup.md"],
  );
});

test("hybrid revalidates local files like the lexical path: a changed file drops out", async () => {
  const dir = realpathSync(mkdtempSync(join(base, "changed-")));
  writeCorpus(dir, { "a.md": "Retry policy: back off exponentially.\n", "b.md": "Cache notes.\n" });
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const { configPath } = initSources(repo);
  writeFileSync(
    configPath,
    JSON.stringify({ sources: [{ id: "one", provider: "local", root: dir }] }),
  );
  assert.ok((await syncSources(repo)).ok);
  assert.ok(searchSources(repo, "retry", { embed }).hits.some((h) => h.path === "a.md"));
  writeFileSync(join(dir, "a.md"), "Rewritten after the sync.\n");
  const r = searchSources(repo, "retry", { embed });
  assert.ok(!r.hits.some((h) => h.path === "a.md"));
  assert.ok(r.warnings.some((w) => /changed or no longer accessible/.test(w)));
});

test("hybrid on remote records cites lines of the record", async (t) => {
  const description = Array.from({ length: 70 }, (_, i) =>
    i === 54
      ? "The zebra quorum alarm fires when two replicas disagree."
      : `Routine maintenance line ${i + 1} checks the heartbeat interval of a replica.`,
  ).join("\n");
  const original = globalThis.fetch;
  const token = process.env.HYBRID_TEST_TOKEN;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify([
        {
          id: 107,
          iid: 7,
          title: "Replica alarms",
          description,
          updated_at: "2026-11-12T14:00:00Z",
          state: "opened",
          web_url: "https://gitlab.example/org/test/-/issues/7",
        },
      ]),
      { status: 200 },
    );
  process.env.HYBRID_TEST_TOKEN = "test-value";
  t.after(() => {
    globalThis.fetch = original;
    if (token === undefined) delete process.env.HYBRID_TEST_TOKEN;
    else process.env.HYBRID_TEST_TOKEN = token;
  });
  const repo = join(realpathSync(mkdtempSync(join(base, "remote-"))), "repo");
  mkdirSync(repo);
  const { configPath } = initSources(repo);
  const source = {
    id: "tickets",
    provider: "gitlab",
    deployment: "self-hosted",
    baseUrl: "https://gitlab.example",
    project: "org/test",
    tokenEnv: "HYBRID_TEST_TOKEN",
  };
  writeFileSync(configPath, JSON.stringify({ sources: [source] }));
  assert.ok((await syncSources(repo)).ok);
  // A GitLab record's text is its state, a newline, then the description (source_remote.js).
  const lines = ["opened", ...description.split("\n")];
  const r = searchSources(repo, "zebra quorum", { embed });
  const hit = r.hits.find((h) => h.text.includes("zebra quorum"));
  assert.ok(hit, "found");
  assert.ok(hit.chunk >= 1, "the phrase sits past the first 1800-character slice");
  assert.equal(hit.cite, `${hit.path}:${hit.lineStart}-${hit.lineEnd}`);
  assertCited(lines, hit);
  const at = lines.findIndex((l) => l.includes("zebra quorum")) + 1;
  assert.ok(hit.lineStart <= at && at <= hit.lineEnd);
});

test("CLI --json shows lexical rank, semantic rank and fused score; text names the mode", () => {
  const env = { FORGE_EMBED: `cmd:node ${FAKE}` };
  const report = JSON.parse(cli(["ERR_CFG_4471", "--json", "--budget", "400"], env));
  assert.equal(report.mode, "hybrid");
  assert.deepEqual(Object.keys(report.fusion), ["method", "k", "mmrLambda", "chunks", "embedded"]);
  assert.ok(report.hits.length > 0);
  for (const hit of report.hits) {
    assert.equal(typeof hit.fusedScore, "number");
    assert.ok(hit.lexicalRank === null || Number.isInteger(hit.lexicalRank));
    assert.ok(hit.semanticRank === null || Number.isInteger(hit.semanticRank));
    assert.ok(hit.lexicalRank !== null || hit.semanticRank !== null);
    const want = [hit.lexicalRank, hit.semanticRank]
      .filter((r) => r !== null)
      .reduce((s, r) => s + 1 / (60 + r), 0);
    assert.ok(Math.abs(hit.fusedScore - want) < 1e-15);
    assert.match(hit.cite, /^[^:]+:\d+-\d+$/);
  }
  assert.equal(report.hits[0].path, "src/config.js");
  assert.equal(report.hits[0].lexicalRank, 1);
  const text = cli(["remove", "a", "user", "account"], env);
  assert.match(
    text.split("\n")[0],
    /^retrieval: hybrid — BM25 \+ embed\(cmd\) ranks fused by RRF \(k=60\), diversified by MMR \(λ=0\.9\)$/,
  );
  assert.match(text, /"docs\/accounts\.md:1-7"/);
  // The vectors of private text are cached beside the private source state, not in the tree.
  assert.ok(existsSync(join(sourcesCacheDir(root), ".forge", "embed-cache.jsonl")));
  assert.ok(!existsSync(join(root, ".forge")));
});

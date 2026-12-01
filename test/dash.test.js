import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { claimsData, dashData, historyData, radarData, serve, timelineData } from "../src/dash.js";
import { mintClaim, outcomeRecord } from "../src/ledger.js";
import {
  appendEvidence,
  loadClaims,
  putClaim,
  repoLedger,
  tombstone,
} from "../src/ledger_store.js";
import { record } from "../src/metrics.js";
import { dashSession } from "./_dash_session.js";

const tmp = () => mkdtempSync(join(tmpdir(), "forge-dash-"));
const NOW = 100;

const mint = (dir, name, text, author = "alice") => {
  const c = mintClaim({
    kind: "fact",
    body: { name, text },
    provenance: { author },
    t: NOW,
  }).claim;
  putClaim(dir, c);
  return c;
};
const ev = (dir, id, result, ref) =>
  appendEvidence(dir, id, outcomeRecord({ oracle: "test.run", result, ref, t: NOW }).outcome);

/** A fixture repo: 3 claims (one contested, one tombstoned) + 2 metrics lines. */
function fixture() {
  const root = tmp();
  const dir = repoLedger(root);
  const trusted = mint(dir, "style", "tabs are actually spaces here");
  ev(dir, trusted.id, "confirm", "run-1");
  const contested = mint(dir, "port", "the dev server listens on 4242");
  ev(dir, contested.id, "confirm", "run-2"); // 1 confirm + 1 contradict → val = 0.5
  ev(dir, contested.id, "contradict", "run-3");
  const retracted = mint(dir, "old", "we deploy from the ops box");
  tombstone(dir, retracted.id, { author: "alice", reason: "obsolete", t: NOW });
  record(root, { stage: "cache", outcome: "exact", savedEstimate: 1200 });
  record(root, { stage: "gate", outcome: "pass" });
  return { root, trusted, contested, retracted };
}

test("dashData: one payload with ledger, metrics, and atlas sections in shape", () => {
  const { root, contested, retracted } = fixture();
  const d = dashData(root, { nowDay: NOW });

  assert.equal(d.repo, basename(root));
  assert.equal(d.nowDay, NOW);
  assert.equal(d.ledger.stats.total, 3);
  assert.equal(d.ledger.stats.tombstoned, 1);
  assert.equal(d.ledger.stats.byKind.fact, 3);

  assert.equal(d.ledger.claims.length, 3);
  for (const c of d.ledger.claims) {
    assert.equal(c.id8.length, 8, "id8 is the blame handle");
    assert.equal(c.kind, "fact");
    assert.equal(typeof c.val, "number");
    assert.equal(typeof c.evidenceCount, "number");
    assert.equal(c.author, "alice");
    assert.equal(typeof c.tombstoned, "boolean");
    assert.equal(typeof c.text, "string");
    assert.ok(c.text.length > 0, "text comes from claimText, never empty for a fact");
  }
  const tomb = d.ledger.claims.find((c) => c.id8 === retracted.id.slice(0, 8));
  assert.equal(tomb.tombstoned, true);

  // Contested = val ∈ [0.4, 0.6] AND ≥1 contradiction — exactly the mixed-evidence claim.
  assert.deepEqual(
    d.ledger.contested.map((c) => c.id8),
    [contested.id.slice(0, 8)],
  );
  assert.equal(d.ledger.contested[0].val, 0.5);

  assert.equal(typeof d.ledger.trust.alice, "number", "authorTrust map keyed by author");

  assert.equal(d.metrics.stages.cache.savedEstimate, 1200);
  assert.equal(d.metrics.stages.gate.byOutcome.pass, 1);
  assert.equal(d.metrics.recent.length, 2);
  assert.equal(d.metrics.recent[0].stage, "cache");

  assert.deepEqual(d.atlas, { built: false, symbols: 0, files: 0 });
});

test("dashData: meta.empty is true on a bare repo, false once claims/metrics exist", () => {
  // A bare tmp repo — no ledger claims, no metrics events → first-run empty state.
  const bare = tmp();
  const m0 = dashData(bare, { nowDay: NOW }).meta;
  assert.equal(m0.empty, true, "untouched .forge/ reads as empty");
  assert.equal(m0.forgeDir, join(bare, ".forge"), "forgeDir points at the store");

  // The populated fixture has both claims and metrics → not empty.
  const { root } = fixture();
  assert.equal(dashData(root, { nowDay: NOW }).meta.empty, false);

  // Claims but no metrics → still not empty (either signal counts).
  const claimsOnly = tmp();
  mint(repoLedger(claimsOnly), "solo", "one lonely claim");
  assert.equal(dashData(claimsOnly, { nowDay: NOW }).meta.empty, false);

  // Metrics but no claims → not empty either.
  const metricsOnly = tmp();
  record(metricsOnly, { stage: "gate", outcome: "pass" });
  assert.equal(dashData(metricsOnly, { nowDay: NOW }).meta.empty, false);
});

test("dashData: a corrupt store never throws — and is reported as unreadable, not empty (A11)", () => {
  const root = tmp();
  mkdirSync(join(root, ".forge", "ledger"), { recursive: true });
  writeFileSync(join(root, ".forge", "ledger", "claims"), "not a directory");
  writeFileSync(join(root, ".forge", "metrics.jsonl"), "{nope\n");
  const m = dashData(root, { nowDay: NOW }).meta;
  assert.equal(m.empty, false, "an unreadable store is not an untouched one");
  assert.ok(
    m.errors.some((e) => e.section === "ledger"),
    `the unreadable section is named: ${JSON.stringify(m.errors)}`,
  );
  assert.equal(m.forgeDir, join(root, ".forge"));
});

test("dashData: atlas section reports a built atlas", () => {
  const { root } = fixture();
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "atlas.json"),
    JSON.stringify({
      version: 2,
      files: 3,
      symbols: [{ name: "a" }, { name: "b" }],
    }),
  );
  assert.deepEqual(dashData(root, { nowDay: NOW }).atlas, {
    built: true,
    symbols: 2,
    files: 3,
  });
});

test("dashData: corrupt/missing stores degrade to empty sections, never throw", () => {
  const empty = dashData(tmp(), { nowDay: NOW });
  assert.equal(empty.ledger.stats.total, 0);
  assert.deepEqual(empty.ledger.claims, []);
  assert.deepEqual(empty.metrics, { stages: {}, recent: [] });

  const root = tmp();
  mkdirSync(join(root, ".forge", "ledger"), { recursive: true });
  writeFileSync(join(root, ".forge", "ledger", "claims"), "not a directory"); // readdir throws
  writeFileSync(join(root, ".forge", "metrics.jsonl"), "{nope\n{{also nope\n");
  writeFileSync(join(root, ".forge", "atlas.json"), "{corrupt");
  const d = dashData(root, { nowDay: NOW });
  assert.deepEqual(d.ledger.claims, [], "broken ledger → empty section");
  assert.deepEqual(d.metrics.recent, [], "corrupt metrics lines are skipped");
  assert.deepEqual(d.atlas, { built: false, symbols: 0, files: 0 });
});

test("dashData: claims list is capped at 200 while stats keep the true total", () => {
  const root = tmp();
  const dir = repoLedger(root);
  for (let i = 0; i < 205; i++) mint(dir, `n${i}`, `fact number ${i}`);
  const d = dashData(root, { nowDay: NOW });
  assert.equal(d.ledger.claims.length, 200);
  assert.equal(d.ledger.stats.total, 205);
});

test("serve: / is the page, /api/data is the payload, unknown routes 404, GET-only", async () => {
  const { root } = fixture();
  const server = serve(root, { port: 0 }); // ephemeral port, localhost-only default
  await new Promise((resolve) => server.on("listening", resolve));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const html = await page.text();
    assert.match(html, /forge/);
    assert.doesNotMatch(html, /https?:\/\/(?!localhost)/, "self-contained — no CDN, no remote");

    const { cookie } = await dashSession(server, base); // the data routes need a session
    const data = await fetch(`${base}/api/data`, { headers: { cookie } });
    assert.equal(data.status, 200);
    const d = await data.json();
    assert.equal(d.ledger.stats.total, 3);

    const auth = { headers: { cookie } };
    assert.equal((await fetch(`${base}/api/impact`, auth)).status, 400, "missing target");
    assert.equal((await fetch(`${base}/api/impact?target=x`, auth)).status, 404, "no atlas yet");
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    // Read endpoints reject POST. Ledger actions require the POST method.
    assert.equal(
      (await fetch(`${base}/api/data`, { method: "POST" })).status,
      404,
      "POST to a read route stays 404",
    );
    assert.equal((await fetch(`${base}/nope`, { method: "POST" })).status, 404);
    assert.equal(
      (await fetch(`${base}/api/ratify`, { method: "PUT", body: "{}" })).status,
      404,
      "the write routes are POST-only",
    );
  } finally {
    server.close();
  }
});

test("serve: POST /api/ratify and /api/retract append human decisions", async () => {
  process.env.FORGE_AUTHOR = "dash-tester"; // deterministic identity for gitAuthor()
  const { root, trusted, contested } = fixture();
  const server = serve(root, { port: 0 });
  await new Promise((resolve) => server.on("listening", resolve));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${addr.port}`;
  // Like the browser: the session cookie and the write token come from the launch link.
  const { token, cookie } = await dashSession(server, base);
  assert.ok(token, "the exchange returns the session write token");
  const post = (path, body) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forge-token": token, cookie },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  try {
    // ratify → a decision claim, minted with the human author, linked by full id.
    const r1 = await post("/api/ratify", { id: trusted.id.slice(0, 8) });
    assert.equal(r1.status, 200);
    const out = await r1.json();
    assert.equal(out.ok, true);
    assert.equal(out.ratifies, trusted.id);
    const decision = loadClaims(repoLedger(root)).find((c) => c.kind === "decision");
    assert.deepEqual(decision.body, { ratifies: trusted.id, note: "" });
    assert.equal(decision.provenance.author, "dash-tester");
    // …and the new decision shows up in the read payload.
    const d = await (await fetch(`${base}/api/data`, { headers: { cookie } })).json();
    assert.equal(d.ledger.stats.byKind.decision, 1);
    assert.ok(d.ledger.claims.some((c) => c.kind === "decision"));

    // retract → the claim reads as tombstoned in the payload, reason preserved on disk.
    const r2 = await post("/api/retract", {
      id: contested.id.slice(0, 8),
      reason: "wrong port",
    });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).ok, true);
    const d2 = await (await fetch(`${base}/api/data`, { headers: { cookie } })).json();
    const row = d2.ledger.claims.find((c) => c.id8 === contested.id.slice(0, 8));
    assert.equal(row.tombstoned, true);
    const onDisk = loadClaims(repoLedger(root)).find((c) => c.id === contested.id);
    assert.equal(onDisk.tombstone.reason, "wrong port");
    assert.equal(onDisk.tombstone.author, "dash-tester");

    // Bad bodies → 400; unknown prefixes → 404. Nothing else was written.
    assert.equal((await post("/api/ratify", "{nope")).status, 400, "bad JSON");
    assert.equal((await post("/api/ratify", {})).status, 400, "missing id");
    assert.equal((await post("/api/retract", { id: "x" })).status, 400, "1-char prefix refused");
    assert.equal((await post("/api/ratify", { id: "zz" })).status, 404, "unknown prefix");
    assert.equal((await post("/api/retract", { id: "zz", reason: "r" })).status, 404);

    // CSRF/DNS-rebinding guard: a cross-site browser Origin, or a foreign Host header
    // (a domain rebound to 127.0.0.1), is refused with 403 before any write is attempted.
    const evilOrigin = await fetch(`${base}/api/ratify`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forge-token": token,
        cookie,
        origin: "https://evil.example",
      },
      body: JSON.stringify({ id: trusted.id.slice(0, 8) }),
    });
    assert.equal(evilOrigin.status, 403, "cross-origin POST refused");
    // fetch forbids overriding Host, so use the low-level client to forge it (a domain
    // rebound to 127.0.0.1 carries its own Host, which the guard must reject).
    const evilHostStatus = await new Promise((resolve) => {
      const r = request(
        {
          host: "127.0.0.1",
          port: addr.port,
          path: "/api/ratify",
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "evil.example",
            "x-forge-token": token,
            cookie,
          },
        },
        (res) => resolve(res.statusCode),
      );
      r.on("error", () => resolve(-1));
      r.end(JSON.stringify({ id: trusted.id.slice(0, 8) }));
    });
    assert.equal(evilHostStatus, 403, "foreign Host (DNS-rebinding) refused");
  } finally {
    delete process.env.FORGE_AUTHOR;
    server.close();
  }
});

test("serve: /api/impact traces blast radius once an atlas exists", async () => {
  const root = tmp();
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.js"), "export function core() { return 1; }\n");
  writeFileSync(join(root, "src", "b.js"), 'import { core } from "./a.js";\ncore();\n');
  const { build } = await import("../src/atlas.js");
  build({ root });
  const server = serve(root, { port: 0 });
  await new Promise((resolve) => server.on("listening", resolve));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  try {
    const base = `http://127.0.0.1:${addr.port}`;
    const { cookie } = await dashSession(server, base);
    const res = await fetch(`${base}/api/impact?target=core`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const r = await res.json();
    assert.equal(r.found, true);
    assert.ok(r.impactedFiles.includes("src/b.js"), "dependent file is in the radius");
  } finally {
    server.close();
  }
});

// --- dash v2 lenses --------------------------------------------------------

const DAY_MS = 86400000;

test("historyData: metrics bucketed by day×stage, saved summed", () => {
  const { root } = fixture();
  const h = historyData(root, { nowDay: NOW });
  assert.equal(h.totals.events, 2, "two metric lines");
  assert.equal(h.stages.cache.saved, 1200);
  assert.equal(h.stages.gate.byOutcome.pass, 1);
  assert.ok(h.buckets.length >= 1, "at least one day bucket");
  assert.ok(Array.isArray(h.stages.cache.series), "per-stage daily series for sparklines");
  assert.equal(h.window, 90);
});

test("historyData: events older than the cap window are dropped", () => {
  const root = tmp();
  mkdirSync(join(root, ".forge"), { recursive: true });
  const now = 20000; // a day number
  writeFileSync(
    join(root, ".forge", "metrics.jsonl"),
    `${JSON.stringify({ t: (now - 5) * DAY_MS, stage: "gate", outcome: "pass" })}\n` +
      `${JSON.stringify({ t: (now - 200) * DAY_MS, stage: "gate", outcome: "fail" })}\n`,
  );
  const h = historyData(root, { nowDay: now, capDays: 90 });
  assert.equal(h.totals.events, 1, "only the in-window event survives");
  assert.equal(h.stages.gate.byOutcome.pass, 1);
  assert.equal(h.stages.gate.byOutcome.fail, undefined);
});

test("historyData: corrupt/missing metrics degrade to an empty payload", () => {
  const empty = historyData(tmp(), { nowDay: NOW });
  assert.deepEqual(empty.buckets, []);
  assert.deepEqual(empty.stages, {});
  assert.equal(empty.totals.events, 0);
});

test("claimsData: no query ranks live claims by val, with fresh + confidence", () => {
  const { root } = fixture();
  const m = claimsData(root, { nowDay: NOW });
  assert.equal(m.total, 3);
  assert.ok(m.rows.length >= 2, "tombstoned claim is excluded, live ones shown");
  assert.ok(!m.rows.some((r) => r.tombstoned), "no-query browse shows only live claims");
  for (const r of m.rows) {
    assert.equal(typeof r.val, "number");
    assert.equal(typeof r.fresh, "number");
    assert.equal(r.score, null, "no score without a query");
    assert.equal(r.id8.length, 8);
  }
});

test("claimsData: a query ranks via retrieve (scores present) and kind filters", () => {
  const { root, contested } = fixture();
  const m = claimsData(root, { q: "dev server port 4242", nowDay: NOW });
  assert.ok(
    m.rows.some((r) => r.id8 === contested.id.slice(0, 8)),
    "the matching claim surfaces",
  );
  assert.ok(
    m.rows.every((r) => typeof r.score === "number"),
    "query rows carry a retrieval score",
  );
  const miss = claimsData(root, { q: "xylophonically-unmatched", nowDay: NOW });
  assert.deepEqual(miss.rows, []);
  assert.equal(miss.count, 0);
  assert.ok(miss.total > 0, "a search miss is distinct from an empty ledger");
  const facts = claimsData(root, { kind: "fact", nowDay: NOW });
  assert.ok(facts.rows.every((r) => r.kind === "fact"));
  const none = claimsData(root, { kind: "nonexistent", nowDay: NOW });
  assert.deepEqual(none.rows, []);
});

test("radarData: reads the cache, tolerates shape drift, degrades when absent", () => {
  assert.deepEqual(radarData(tmp()), {
    present: false,
    t: null,
    deps: [],
    counts: {},
  });

  const root = tmp();
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(join(root, ".forge", "radar.json"), "{ not json");
  assert.equal(radarData(root).present, false, "unparseable cache → empty panel");

  writeFileSync(
    join(root, ".forge", "radar.json"),
    JSON.stringify({
      t: 1700000000000,
      deps: {
        // real radar.js shape: `installed` + `reasons`, not `version`/`evidence`
        left: {
          ring: "hold",
          score: 0.9,
          installed: "1.0.0",
          latest: "3.0.0",
          reasons: ["marked deprecated by its maintainer"],
        },
        // legacy shape still tolerated
        old: { ring: "trial", score: 0.4, version: "2.0.0", latest: "2.5.0" },
        mid: { ring: "trial", score: 0.4 },
        weird: { ring: "??", score: "nope" }, // drift: bad ring, non-numeric score
      },
    }),
  );
  const r = radarData(root);
  assert.equal(r.present, true);
  assert.equal(r.deps.length, 4);
  assert.equal(r.deps[0].ring, "hold", "hold sorts first");
  assert.equal(r.deps[0].version, "1.0.0", "version reads radar's `installed` field");
  assert.deepEqual(
    r.deps[0].reasons,
    ["marked deprecated by its maintainer"],
    "reasons carry radar's evidence strings",
  );
  const old = r.deps.find((d) => d.name === "old");
  assert.equal(old.version, "2.0.0", "legacy `version` field still tolerated");
  assert.equal(r.counts.hold, 1);
  assert.equal(r.counts.trial, 2);
  assert.equal(r.counts.assess, 1, "drifted ring falls back to assess");
  const weird = r.deps.find((d) => d.name === "weird");
  assert.equal(weird.score, null, "non-numeric score → null, never NaN");
});

test("timelineData: durable mint + tombstone events, newest first", () => {
  const { root, retracted } = fixture();
  const t = timelineData(root);
  assert.ok(t.events.length >= 4, "3 mints + 1 tombstone");
  assert.ok(
    t.events.some((e) => e.type === "retract" && e.id8 === retracted.id.slice(0, 8)),
    "the tombstone shows as a retract event",
  );
  for (let i = 1; i < t.events.length; i++)
    assert.ok(t.events[i - 1].day >= t.events[i].day, "newest first");
});

test("timelineData: broken ledger degrades to no events", () => {
  assert.deepEqual(timelineData(tmp()), { count: 0, events: [] });
});

test("serve: v2 endpoints answer 200 with their payloads", async () => {
  const { root } = fixture();
  writeFileSync(
    join(root, ".forge", "radar.json"),
    JSON.stringify({ t: 1, deps: { foo: { ring: "adopt", score: 0.1 } } }),
  );
  const server = serve(root, { port: 0 });
  await new Promise((resolve) => server.on("listening", resolve));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const auth = { headers: { cookie: (await dashSession(server, base)).cookie } };
    const hist = await (await fetch(`${base}/api/history`, auth)).json();
    assert.equal(hist.totals.events, 2);

    const radar = await (await fetch(`${base}/api/radar`, auth)).json();
    assert.equal(radar.present, true);
    assert.equal(radar.deps[0].name, "foo");

    const tl = await (await fetch(`${base}/api/timeline`, auth)).json();
    assert.ok(tl.events.length >= 3);

    const mem = await (await fetch(`${base}/api/claims?q=port`, auth)).json();
    assert.equal(mem.q, "port");
    assert.ok(mem.rows.every((r) => typeof r.score === "number"));

    const memAll = await (await fetch(`${base}/api/claims`, auth)).json();
    assert.equal(memAll.total, 3);
  } finally {
    server.close();
  }
});

// Review 2026-09-26 — F13: every route checks Host; writes need the session token and the
// EXACT origin (another localhost port is another site).
const rawRequest = (port, { method = "GET", path = "/api/data", headers = {}, body } = {}) =>
  new Promise((resolve) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let data = "";
      res.on("data", (c) => {
        data += c;
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on("error", () => resolve({ status: -1 }));
    r.end(body);
  });

test("F13: read routes refuse a foreign Host (DNS rebinding) and a wrong port", async () => {
  const { root } = fixture();
  const server = serve(root, { port: 0 });
  await new Promise((resolve) => server.on("listening", resolve));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  try {
    const { cookie } = await dashSession(server, `http://127.0.0.1:${port}`);
    for (const path of ["/api/data", "/api/claims", "/api/timeline", "/"]) {
      const evil = await rawRequest(port, {
        path,
        headers: { host: "attacker.invalid", origin: "http://attacker.invalid" },
      });
      assert.equal(evil.status, 403, `${path}: foreign Host must not read the ledger`);
      assert.doesNotMatch(evil.body, /stats|ledger/i);
    }
    assert.equal(
      (await rawRequest(port, { headers: { host: `localhost:${port + 1}` } })).status,
      403,
    );
    assert.equal(
      (await rawRequest(port, { headers: { host: `127.0.0.1:${port}`, cookie } })).status,
      200,
    );
    assert.equal(
      (await rawRequest(port, { headers: { host: `localhost:${port}`, cookie } })).status,
      200,
    );
    const page = await rawRequest(port, { path: "/", headers: { host: `127.0.0.1:${port}` } });
    assert.equal(
      page.headers["x-frame-options"],
      "DENY",
      "the token-bearing page cannot be framed",
    );
  } finally {
    server.close();
  }
});

test("F13: writes need the session token AND this exact origin", async () => {
  const { root, trusted } = fixture();
  const server = serve(root, { port: 0 });
  await new Promise((resolve) => server.on("listening", resolve));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const { token, cookie } = await dashSession(server, `http://127.0.0.1:${port}`);
  const write = (headers) =>
    rawRequest(port, {
      method: "POST",
      path: "/api/ratify",
      headers: {
        host: `127.0.0.1:${port}`,
        "content-type": "application/json",
        cookie,
        ...headers,
      },
      body: JSON.stringify({ id: trusted.id.slice(0, 8) }),
    });
  try {
    assert.equal((await write({})).status, 403, "no token → refused");
    assert.equal((await write({ "x-forge-token": "0".repeat(48) })).status, 403, "wrong token");
    assert.equal(
      (await write({ "x-forge-token": token, origin: `http://localhost:${port + 1}` })).status,
      403,
      "an unrelated localhost origin/port cannot mutate claims",
    );
    assert.equal(
      (await write({ "x-forge-token": token, origin: `https://127.0.0.1:${port}` })).status,
      403,
      "scheme is part of the origin",
    );
    assert.equal(
      (await write({ "x-forge-token": token, "sec-fetch-site": "cross-site" })).status,
      403,
    );
    const ok = await write({ "x-forge-token": token, origin: `http://127.0.0.1:${port}` });
    assert.equal(ok.status, 200, `normal same-origin dashboard use still works: ${ok.body}`);
  } finally {
    server.close();
  }
});

test("page policy: only the page's own nonce-tagged script runs, and nothing loads from elsewhere", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-dash-csp-"));
  const server = serve(root, { port: 0 });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  try {
    const page = await fetch(`${base}/`);
    const csp = page.headers.get("content-security-policy") ?? "";
    const html = await page.text();
    const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
    assert.ok(nonce, csp);
    assert.ok(html.includes(`<script nonce="${nonce}">`), "the page's script carries the nonce");
    assert.equal((html.match(/<script\b/g) ?? []).length, 1, "one script, the page's own");
    assert.ok(!html.includes("__FORGE_DASH_NONCE__"), "the placeholder is filled");
    for (const directive of [
      "default-src 'none'",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ])
      assert.ok(csp.includes(directive), `${directive} in ${csp}`);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    const { cookie } = await dashSession(server, base);
    const data = await fetch(`${base}/api/data`, { headers: { cookie } });
    assert.equal(data.headers.get("x-content-type-options"), "nosniff");
    // A second server gets a different nonce: it is per start, not a constant.
    const other = serve(root, { port: 0 });
    await new Promise((r) => other.once("listening", r));
    const otherCsp =
      (await fetch(`http://127.0.0.1:${/** @type {any} */ (other.address()).port}/`)).headers.get(
        "content-security-policy",
      ) ?? "";
    other.close();
    assert.notEqual(otherCsp, csp);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

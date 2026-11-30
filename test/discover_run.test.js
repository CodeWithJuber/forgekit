// discover-audit's runner: the extra checks it adds to audit(), the field-data option and the
// `metrics` subcommand. The network is never used: CrUX goes through an injected fetch.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { audit, readFolder } from "../src/discover_audit.js";
import { CRUX_KEY_ENV, discoverExtras, printMetrics } from "../src/discover_run.js";

const FAKE_KEY = ["fake", "crux", "test", "value", "0123456789"].join("-");

test("extras: the link, page and near-duplicate checks always run, and their findings reach the audit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-discover-run-"));
  writeFileSync(
    join(dir, "index.html"),
    '<!doctype html><html lang="en"><head><title>Home</title></head><body><h1>Home</h1><a href="/missing/">x</a><img src="a.png"></body></html>',
  );
  const extra = await discoverExtras({ target: dir });
  assert.deepEqual(
    extra.map((e) => e.name),
    ["links", "page", "dupes"],
  );
  const r = audit(readFolder(dir), { extra });
  assert.ok(
    r.findings.some((f) => f.check.startsWith("link-broken")),
    "a broken link is found",
  );
  assert.ok(
    r.findings.some((f) => f.check === "images"),
    "an image without alt is found",
  );
  assert.ok(r.extra.links && r.extra.page && r.extra.dupes, "each extra keeps its summary");
  assert.ok(
    r.findings.some((f) => f.check === "near-duplicates" && f.level === "info"),
    "the near-duplicate check says what it compared",
  );
});

test("--crux: needs a URL and the key variable; --form-factor needs --crux", async () => {
  await assert.rejects(discoverExtras({ target: "./site", crux: true, key: FAKE_KEY }), /site URL/);
  await assert.rejects(
    discoverExtras({ target: "https://example.com", crux: true, key: "" }),
    new RegExp(CRUX_KEY_ENV),
  );
  await assert.rejects(
    discoverExtras({ target: "https://example.com", formFactor: "PHONE" }),
    /--form-factor needs --crux/,
  );
});

test("--crux: field data for the site's origin is queried once and joins the SXO findings", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return {
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }),
    };
  };
  const extra = await discoverExtras({
    target: "https://example.com/blog/post",
    crux: true,
    key: FAKE_KEY,
    fetch,
  });
  assert.deepEqual(
    extra.map((e) => e.name),
    ["links", "page", "dupes", "crux"],
  );
  assert.equal(calls.length, 1, "one request, before audit() runs");
  assert.equal(calls[0].body.origin, "https://example.com", "the origin, not the page");
  const crux = extra[3].run();
  assert.equal(crux.summary.status, "no data");
  assert.ok(crux.findings.every((f) => f.pillar === "sxo"));
  assert.ok(!JSON.stringify(crux).includes(FAKE_KEY), "the key never appears in the result");
});

test("metrics: one export is required; --previous compares two; --json prints the report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-discover-metrics-"));
  const now = join(dir, "now.csv");
  const before = join(dir, "before.csv");
  writeFileSync(
    now,
    "Top pages,Clicks,Impressions,CTR,Position\nhttps://example.com/,30,1000,3%,4.0\n",
  );
  writeFileSync(
    before,
    "Top pages,Clicks,Impressions,CTR,Position\nhttps://example.com/,20,800,2.5%,5.0\n",
  );
  await assert.rejects(printMetrics([], {}), /one CSV export/);
  await assert.rejects(printMetrics([now, before], {}), /one CSV export/);

  const lines = [];
  await printMetrics([now], { previous: before }, (l) => lines.push(l));
  assert.ok(lines.length > 0);
  assert.match(lines.join("\n"), /30/);

  const json = [];
  await printMetrics([now], { json: true }, (l) => json.push(l));
  const report = JSON.parse(json.join("\n"));
  assert.equal(report.kind, "gsc-pages");
});

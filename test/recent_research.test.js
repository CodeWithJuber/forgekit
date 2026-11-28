// The evidence-weighed recent research engine (src/recent_research.js). No network: items are
// built here, and the Hacker News source is tested with a fake fetch.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  fetchHackerNews,
  readReliability,
  recordOutcome,
  reliabilityOf,
  researchRecent,
} from "../src/recent_research.js";

const now = Date.parse("2026-11-28T12:00:00Z");
const ago = (days) => new Date(now - days * 86400000).toISOString();
const RELEASE =
  "Acme releases Widget 2 with a new streaming engine and lower latency for edge deployments";
const LEAK =
  "Rumor Widget 3 leaked internal roadmap shows quantum features coming next quarter for everyone";
const item = (url, text, extra = {}) => ({
  url,
  title: text.split(" ").slice(0, 6).join(" "),
  text,
  publishedAt: ago(2),
  kind: "news",
  ...extra,
});
const run = (items, opts = {}) => researchRecent("Widget", items, { now, ...opts });
const find = (r, re) => r.brief.find((s) => re.test(s.title));

test("an undated report cannot be placed in the window: excluded and counted, never kept", () => {
  const r = run([
    item("https://a.com/1", RELEASE),
    { url: "https://b.com/x", title: "Widget", text: RELEASE },
    item("https://c.com/old", RELEASE, { publishedAt: ago(45) }),
  ]);
  assert.deepEqual([r.counted.inWindow, r.counted.undated, r.counted.outside], [1, 1, 1]);
});

test("copies of one origin are one chain: a hundred reposts are one report, whatever their reach", () => {
  const reposts = Array.from({ length: 100 }, (_, i) =>
    item(`https://social.example/p${i}`, LEAK, {
      author: "leaker",
      kind: "social",
      engagement: 50000,
    }),
  );
  const s = find(run(reposts), /Rumor/);
  assert.equal(s.chains.length, 1);
  assert.equal(s.chains[0].copies, 100);
  assert.equal(s.status, "unverified", "one chain: verify before relaying");
  assert.ok(run(reposts).verifyFirst.some((v) => /Rumor/.test(v.title)));
  // Popularity is not evidence: the same story with no engagement has the same support.
  const quiet = find(run(reposts.map((x) => ({ ...x, engagement: 0 }))), /Rumor/);
  assert.equal(quiet.support, s.support);
});

test("independent corroboration: support is the noisy-OR over chains, so a second origin raises it", () => {
  const one = find(run([item("https://a.com/1", RELEASE)]), /Acme/);
  const two = find(
    run([
      item("https://a.com/1", RELEASE),
      item(
        "https://b.org/2",
        `${RELEASE} with benchmarks and a migration guide for current users`,
        { kind: "official" },
      ),
    ]),
    /Acme/,
  );
  assert.equal(one.chains.length, 1);
  assert.equal(two.chains.length, 2);
  const [p1, p2] = two.chains.map((c) => c.p * c.r);
  assert.ok(Math.abs(two.support - (1 - (1 - p1) * (1 - p2))) < 0.01, "1 − Π(1 − p·r)");
  assert.ok(two.support > one.support);
  assert.equal(two.status, "corroborated");
});

test("a fair hearing: a disputed story is contested with both sides named", () => {
  const r = run([
    item("https://a.com/1", LEAK, { kind: "social", author: "x" }),
    item("https://forum.example/t", `${LEAK} — this is false and was debunked`, { kind: "forum" }),
  ]);
  const s = find(r, /Rumor/);
  assert.equal(s.status, "contested");
  assert.deepEqual(s.sides.disputing, ["forum.example"]);
  assert.deepEqual(s.sides.affirming, ["a.com (x)"]);
});

test("the later word supersedes: a correction after the reports marks the story superseded", () => {
  const r = run([
    item("https://a.com/1", RELEASE, { publishedAt: ago(5) }),
    item("https://a.com/2", `Correction: ${RELEASE} ships next month, not today`, {
      publishedAt: ago(1),
    }),
  ]);
  const s = r.brief[0];
  assert.equal(s.status, "superseded");
  assert.equal(s.superseding, "https://a.com/2");
});

test("reliability is earned: the Beta posterior moves with recorded outcomes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "forge-research-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(reliabilityOf("news.example", "news"), 6 / 9, "prior Beta(6, 3)");
  for (let i = 0; i < 4; i++) recordOutcome(root, "news.example", false);
  const table = readReliability(root);
  assert.equal(reliabilityOf("news.example", "news", table), 6 / 13);
  const before = find(run([item("https://news.example/a", RELEASE)]), /Acme/).support;
  const after = find(
    run([item("https://news.example/a", RELEASE)], { reliability: table }),
    /Acme/,
  ).support;
  assert.ok(after < before, "a source caught wrong four times is believed less");
});

test("no single origin dominates the brief, and off-topic stories are dropped", () => {
  const stories = Array.from({ length: 6 }, (_, i) =>
    item(
      `https://one.example/${i}`,
      `Widget topic number ${i} ${"lorem ipsum dolor ".repeat(i + 1)} unique${i}`,
      { author: "same" },
    ),
  );
  const r = run([
    ...stories,
    item("https://other.example/x", "Completely unrelated gardening tips for spring tomatoes"),
  ]);
  assert.ok(
    r.brief.filter((s) => s.chains.some((c) => c.origin === "one.example (same)")).length <= 2,
  );
  assert.ok(!r.brief.some((s) => /gardening/.test(s.title)));
});

test("the keyless Hacker News source maps stories with their date and engagement", async () => {
  let asked = "";
  const fetchImpl = async (url) => {
    asked = url;
    return {
      ok: true,
      json: async () => ({
        hits: [
          {
            objectID: "1",
            title: "Show HN: Widget",
            url: "https://w.example",
            author: "pg",
            created_at: ago(1),
            points: 10,
            num_comments: 3,
          },
        ],
      }),
    };
  };
  const items = await fetchHackerNews("widget", { now, days: 7, fetchImpl });
  assert.match(asked, /created_at_i>\d+/);
  assert.deepEqual(items[0], {
    url: "https://w.example",
    title: "Show HN: Widget",
    text: "",
    author: "",
    kind: "forum",
    publishedAt: ago(1),
    engagement: 13,
  });
  await assert.rejects(
    fetchHackerNews("x", { fetchImpl: async () => ({ ok: false, status: 503 }) }),
    /503/,
  );
});

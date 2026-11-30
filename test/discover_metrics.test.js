import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareExports,
  parseCsv,
  readExport,
  readExportFile,
  renderMetrics,
} from "../src/discover_metrics.js";

const GSC_Q = [
  "Top queries,Clicks,Impressions,CTR,Position",
  "example widgets,120,2000,6%,3.5",
  '"buy, widgets",30,1000,3%,8.0',
].join("\n");
const GSC_Q_OLD = [
  "Top queries,Clicks,Impressions,CTR,Position",
  "example widgets,100,2000,5%,4.0",
  '"buy, widgets",50,1000,5%,6.0',
  "gone query,10,100,10%,2.0",
].join("\n");

test("parseCsv: quotes, escaped quotes, newline in quotes, CRLF, BOM, blank lines", () => {
  const text = '﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n"multi\nline",z\r\n';
  assert.deepEqual(parseCsv(text), [
    ["a", "b"],
    ["x, y", 'say "hi"'],
    ["multi\nline", "z"],
  ]);
});

test("parseCsv: last row without a final newline, empty cells and a quoted empty row", () => {
  assert.deepEqual(parseCsv('a,,c\n""'), [["a", "", "c"], [""]]);
});

test("parseCsv: unterminated quote names its line", () => {
  assert.throws(() => parseCsv('a,b\n"open,1\n'), /unterminated quote opened on line 2/);
});

test("readExport: Search Console queries, percent to fraction", () => {
  const e = readExport(GSC_Q);
  assert.equal(e.kind, "gsc-queries");
  assert.equal(e.rows.length, 2);
  assert.deepEqual(e.rows[1], {
    key: "buy, widgets",
    clicks: 30,
    impressions: 1000,
    ctr: 0.03,
    position: 8,
  });
});

test("readExport: Search Console pages with BOM and CRLF", () => {
  const text = `﻿Top pages,Clicks,Impressions,CTR,Position\r\nhttps://example.com/a,1,10,10%,1.2\r\n`;
  const e = readExport(text);
  assert.equal(e.kind, "gsc-pages");
  assert.equal(e.rows[0].key, "https://example.com/a");
  assert.equal(e.rows[0].ctr, 0.1);
});

test("readExport: thousands separators in quoted cells", () => {
  const e = readExport(
    'Top queries,Clicks,Impressions,CTR,Position\nwidgets,"1,234","12,345",10%,2.5',
  );
  assert.equal(e.rows[0].clicks, 1234);
  assert.equal(e.rows[0].impressions, 12345);
});

test("readExport: Bing uses Avg Impression Position as position", () => {
  const e = readExport(
    "Query,Clicks,Impressions,CTR,Avg Impression Position,Avg Click Position\nwidgets,5,100,5%,7.2,6.1",
  );
  assert.equal(e.kind, "bing");
  assert.equal(e.rows[0].position, 7.2);
});

test("readExport: GA4 landing pages skip # comment lines and keep them", () => {
  const text = [
    "# ----------------------------------------",
    "# Landing page + query string",
    "# Start date: 20261101",
    "# End date: 20261130",
    "# ----------------------------------------",
    "",
    "Landing page + query string,Sessions,Key events,Total revenue",
    '/pricing,"1,000",40,"2,500.50"',
    "/,300,0,0",
  ].join("\n");
  const e = readExport(text);
  assert.equal(e.kind, "ga4-landing");
  assert.ok(e.comments.includes("Start date: 20261101"));
  assert.deepEqual(e.rows[0], {
    key: "/pricing",
    sessions: 1000,
    engagedSessions: null,
    keyEvents: 40,
    revenue: 2500.5,
  });
});

test("readExport: GA4 older Conversions column counts as key events", () => {
  const e = readExport("Landing page,Sessions,Conversions\n/a,10,2");
  assert.equal(e.rows[0].keyEvents, 2);
  assert.equal(e.rows[0].revenue, null);
});

test("readExport: a bad number names its line and column", () => {
  assert.throws(
    () => readExport("Top queries,Clicks,Impressions,CTR,Position\nok,1,10,1%,1\nbad,n/a,10,1%,1"),
    /line 3, column "Clicks".*not a number/,
  );
});

test("readExport: line numbers count the skipped comment lines", () => {
  assert.throws(() => readExport("# c\nLanding page,Sessions\n/a,xx"), /line 3, column "Sessions"/);
});

test("readExport: unknown header lists the expected headers of each kind", () => {
  assert.throws(
    () => readExport("Date,Visits\n2026-11-01,5"),
    (err) => {
      const m = /** @type {Error} */ (err).message;
      assert.match(m, /headers are \[Date, Visits\]/);
      for (const k of ["gsc-queries", "gsc-pages", "bing", "ga4-landing"]) assert.ok(m.includes(k));
      assert.match(m, /Avg Impression Position/);
      return true;
    },
  );
});

test("readExport: right key column but a missing metric is named", () => {
  assert.throws(() => readExport("Top queries,Clicks,Impressions\nx,1,2"), /missing CTR, Position/);
});

test("readExport: empty file is an error", () => {
  assert.throws(() => readExport("# only a comment\n"), /no header row/);
});

test("compareExports: totals, weighted position, deltas and ordering", () => {
  const r = compareExports(readExport(GSC_Q), readExport(GSC_Q_OLD));
  assert.equal(r.pillar, "SEO");
  const c = r.totals.current;
  assert.equal(c.clicks, 150);
  assert.equal(c.impressions, 3000);
  assert.equal(c.ctr, 0.05);
  // (3.5*2000 + 8*1000) / 3000 = 5
  assert.equal(c.position, 5);
  assert.equal(r.totals.previous?.clicks, 160);
  assert.equal(r.totals.delta?.clicks, -10);
  assert.ok(
    Math.abs((r.totals.delta?.position ?? 0) - (5 - (4 * 2000 + 6 * 1000 + 2 * 100) / 3100)) < 1e-9,
  );
  assert.deepEqual(
    r.changes.map((x) => [x.key, x.delta]),
    // equal size changes sort by key
    [
      ["buy, widgets", -20],
      ["example widgets", 20],
      ["gone query", -10],
    ],
  );
  assert.equal(r.top.rows[0].key, "example widgets");
  assert.match(r.note, /lower position is better/);
});

test("compareExports: without a previous period there are no changes", () => {
  const r = compareExports(readExport(GSC_Q));
  assert.equal(r.totals.previous, null);
  assert.deepEqual(r.changes, []);
});

test("compareExports: kind mismatch throws naming both kinds", () => {
  assert.throws(
    () =>
      compareExports(
        readExport(GSC_Q),
        readExport("Top pages,Clicks,Impressions,CTR,Position\n/a,1,2,50%,1"),
      ),
    /gsc-queries export with a gsc-pages export/,
  );
});

test("compareExports: a repeated key in one export throws", () => {
  const dup = readExport("Top queries,Clicks,Impressions,CTR,Position\na,1,2,50%,1\na,1,2,50%,1");
  assert.throws(() => compareExports(dup, dup), /"a" appears more than once/);
});

test("compareExports: GA4 SXO totals use key events and revenue per session", () => {
  const now = readExport(
    "Landing page,Sessions,Key events,Total revenue\n/a,100,10,200\n/b,100,0,0",
  );
  const before = readExport(
    "Landing page,Sessions,Key events,Total revenue\n/a,100,4,100\n/c,50,1,10",
  );
  const r = compareExports(now, before);
  assert.equal(r.pillar, "SXO");
  assert.equal(r.metric, "keyEvents");
  assert.equal(r.totals.current.revenuePerSession, 1);
  assert.equal(r.totals.delta?.keyEvents, 5);
  assert.deepEqual(r.changes[0], {
    key: "/a",
    metric: "keyEvents",
    before: 4,
    after: 10,
    delta: 6,
  });
});

test("renderMetrics: SEO lines show deltas and say lower position is better", () => {
  const lines = renderMetrics(compareExports(readExport(GSC_Q), readExport(GSC_Q_OLD)));
  const text = lines.join("\n");
  assert.ok(Array.isArray(lines) && lines.every((l) => typeof l === "string"));
  assert.match(text, /SEO \(gsc-queries\)/);
  assert.match(text, /clicks\s+150\s+\(-10, -6\.3%\)/);
  assert.match(text, /average position\s+5\.0/);
  assert.match(text, /lower is better/);
  assert.match(text, /biggest changes in clicks/);
});

test("renderMetrics: GA4 shows the SXO figures", () => {
  const e = readExport(
    "# Start date: 20261101\nLanding page,Sessions,Key events,Total revenue\n/a,100,10,200",
  );
  const text = renderMetrics(compareExports(e)).join("\n");
  assert.match(text, /SXO \(ga4-landing\)/);
  assert.match(text, /current: Start date: 20261101/);
  assert.match(text, /revenue\/session\s+2\.00/);
  assert.match(text, /no previous period given/);
});

test("readExportFile: a missing file error names the path", () => {
  assert.throws(
    () => readExportFile("/nonexistent/example.com-queries.csv"),
    /cannot read \/nonexistent\/example\.com-queries\.csv/,
  );
});

const SEO_HEAD = "Top queries,Clicks,Impressions,CTR,Position";

test("readExport: decimal commas and malformed grouping are rejected, not misread", () => {
  for (const bad of ["1.234,5", "0,5", "1,2", "1,2,3", "12,34", "1,2345"])
    assert.throws(
      () => readExport(`${SEO_HEAD}\nx,"${bad}",10,1%,1`),
      /line 2, column "Clicks"/,
      bad,
    );
  const ok = readExport(`${SEO_HEAD}\nx,"1,234,567","12,345.5",1%,1`);
  assert.equal(ok.rows[0].clicks, 1234567);
  assert.equal(ok.rows[0].impressions, 12345.5);
});

test("readExport: a short row throws with its line; empty cells stay 0; extra cells are ignored", () => {
  assert.throws(() => readExport(`${SEO_HEAD}\na,5`), /line 2: row has 2 cells, the header has 5/);
  const e = readExport(`${SEO_HEAD}\na,,,,\nb,1,2,3%,4,extra`);
  assert.equal(e.rows[0].clicks, 0);
  assert.equal(e.rows[1].clicks, 1);
});

test("compareExports: a column in only one GA4 export is never counted as zero", () => {
  const withEvents = readExport("Landing page,Sessions,Key events,Total revenue\n/a,100,10,50");
  const without = readExport("Landing page,Sessions\n/a,80");
  const r = compareExports(withEvents, without);
  assert.equal(r.metric, "sessions");
  assert.equal(r.totals.delta?.keyEvents, undefined);
  assert.equal(r.totals.delta?.revenue, undefined);
  assert.deepEqual(r.changes, [
    { key: "/a", metric: "sessions", before: 80, after: 100, delta: 20 },
  ]);
  const r2 = compareExports(without, withEvents);
  assert.equal(r2.metric, "sessions");
  assert.equal(r2.totals.current.keyEvents, null);
});

test("renderMetrics: absent GA4 columns print 'not in export', not zero", () => {
  const text = renderMetrics(compareExports(readExport("Landing page,Sessions\n/a,80"))).join("\n");
  assert.match(text, /key events\s+not in export/);
  assert.match(text, /revenue\s+not in export/);
  assert.match(text, /revenue\/session\s+not in export/);
  assert.doesNotMatch(text, /0\.00/);
});

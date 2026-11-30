// discover-audit page checks: text before JavaScript (aio), data tables without header cells or
// caption (aio), images without alt (seo), and a missing or zoom-disabling viewport (sxo).
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_WORDS, pageFacts, pageFindings } from "../src/discover_page.js";

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const doc = ({ head = VIEWPORT, body = "" } = {}) =>
  `<!doctype html><html lang="en"><head><title>A title with several words in it</title>${head}</head><body>${body}</body></html>`;
const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
/** The site object readFolder() and readUrl() return, from [where, html] pairs. */
const site = (...pages) => ({
  mode: "folder",
  robots: null,
  sitemaps: [],
  llms: null,
  pages: pages.map(([where, html]) => ({ where, html })),
  totalPages: pages.length,
});
const one = (html) => pageFindings(site(["/", html]));
const checks = (r, check) => r.findings.filter((f) => f.check === check);
const SHELL = '<div id="root"></div><script type="module" src="/assets/app.js"></script>';

test("text before JavaScript: an empty app root, a script and 49 words is flagged; 50 is not", () => {
  assert.equal(MIN_WORDS, 50);
  const r = one(doc({ body: `${SHELL}<p>${words(MIN_WORDS - 1)}</p>` }));
  const [f] = checks(r, "text before JavaScript");
  assert.ok(f, "a shell page under the threshold is flagged");
  assert.equal(f.level, "warn");
  assert.equal(f.pillar, "aio");
  assert.deepEqual(f.where, ["/ (49 words)"]);
  assert.match(f.message, /a crawler that does not run JavaScript sees only that text/);
  assert.match(
    f.source,
    /^https:\/\/developers\.google\.com\/search\/docs\/crawling-indexing\/javascript\//,
  );
  assert.equal(r.summary.jsOnly, 1);

  const ok = one(doc({ body: `${SHELL}<p>${words(MIN_WORDS)}</p>` }));
  assert.equal(checks(ok, "text before JavaScript").length, 0, "50 words is enough");
  assert.equal(ok.summary.jsOnly, 0);
});

test("text before JavaScript: no script, a filled root, or JSON-LD only is not flagged", () => {
  const noScript = one(doc({ body: '<div id="root"></div><p>hi</p>' }));
  assert.equal(noScript.summary.jsOnly, 0);
  const filled = one(
    doc({ body: '<div id="root"><p>Server text</p></div><script src="a.js"></script>' }),
  );
  assert.equal(filled.summary.jsOnly, 0, "a server-rendered root is not empty");
  const ldOnly = one(
    doc({
      body: '<div id="app"></div><script type="application/ld+json">{"@type":"Thing"}</script>',
    }),
  );
  assert.equal(ldOnly.summary.jsOnly, 0, "structured data is not JavaScript");
  const otherId = one(doc({ body: '<div id="main"></div><script src="a.js"></script>' }));
  assert.equal(otherId.summary.jsOnly, 0, "only the listed app root ids count");
});

test("text before JavaScript: noscript, template, script, style, comments and head text do not count", () => {
  const body = [
    '<div id="__next">\n   <!-- mounted later -->\n</div>',
    `<noscript>${words(80)}</noscript>`,
    `<template><p>${words(80)}</p></template>`,
    `<script>const s = "${words(80)}";</script>`,
    `<style>/* ${words(80)} */</style>`,
    `<!-- ${words(80)} -->`,
    "<p>Loading&hellip; please &amp; wait</p>",
  ].join("");
  const facts = pageFacts(doc({ body }));
  assert.equal(facts.emptyRoot, "__next");
  assert.equal(facts.scripts, 1);
  assert.equal(facts.words, 3, "Loading, please, wait: an entity alone is not a word");
  const r = one(doc({ body }));
  assert.deepEqual(checks(r, "text before JavaScript")[0].where, ["/ (3 words)"]);
});

test("text before JavaScript: words are counted in <body> only, and in the whole page without one", () => {
  assert.equal(pageFacts(doc({ body: "<p>one two three</p>" })).words, 3);
  assert.equal(pageFacts("<p>one two</p><p>three</p>").words, 3);
});

test("tables: a data table without <th> or <caption> is reported; layout tables are not", () => {
  const data =
    "<table><tr><td>Plan</td><td>Price</td></tr><tr><td>Basic</td><td>10</td></tr></table>";
  const r = one(doc({ body: data }));
  const tables = checks(r, "tables");
  assert.equal(tables.length, 2, "one finding for header cells, one for the caption");
  for (const f of tables) {
    assert.equal(f.level, "info");
    assert.equal(f.pillar, "aio");
    assert.equal(f.source, "https://www.w3.org/WAI/tutorials/tables/");
    assert.deepEqual(f.where, ["/ (1)"]);
  }
  assert.ok(tables.some((f) => /<th>/.test(f.message)));
  assert.ok(tables.some((f) => /<caption>/.test(f.message)));
  assert.equal(r.summary.tablesWithoutHeaders, 1);

  const good = one(
    doc({
      body: "<table><caption>Plans</caption><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>10</td></tr></table>",
    }),
  );
  assert.equal(checks(good, "tables").length, 0);
  const layout = one(
    doc({
      body: '<table role="presentation"><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>',
    }),
  );
  assert.equal(checks(layout, "tables").length, 0, "role=presentation is a layout table");
  const oneRow = one(doc({ body: "<table><tr><td>a</td><td>b</td></tr></table>" }));
  assert.equal(checks(oneRow, "tables").length, 0, "one row is not a data table");
  const oneCol = one(doc({ body: "<table><tr><td>a</td></tr><tr><td>b</td></tr></table>" }));
  assert.equal(checks(oneCol, "tables").length, 0, "one column is not a data table");
});

test("tables: a nested table is judged on its own cells", () => {
  const inner = "<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>";
  const nested = one(
    doc({
      body: `<table><caption>Outer</caption><tr><th>A</th><th>B</th></tr><tr><td>${inner}</td><td>x</td></tr></table>`,
    }),
  );
  assert.equal(
    nested.summary.tablesWithoutHeaders,
    1,
    "the inner table has no <th>; the outer has",
  );
  const inLayout = one(
    doc({ body: `<table role="none"><tr><td>${inner}</td><td>side</td></tr></table>` }),
  );
  assert.equal(inLayout.summary.tablesWithoutHeaders, 1, "a data table inside a layout table");
  const inTemplate = one(doc({ body: `<template>${inner}</template>` }));
  assert.equal(inTemplate.summary.tablesWithoutHeaders, 0, "a template is never rendered");
});

test('images: an <img> without alt is counted; alt="" marks a decorative image', () => {
  const r = one(
    doc({
      body: '<img src="a.png"><img src="b.png" alt=""><img src="c.png" alt="Dalmatian puppy playing fetch"><IMG SRC=d.png><img src="e.png" alt>',
    }),
  );
  const [f] = checks(r, "images");
  assert.equal(f.level, "warn");
  assert.equal(f.pillar, "seo");
  assert.equal(f.source, "https://developers.google.com/search/docs/appearance/google-images");
  assert.deepEqual(f.where, ["/ (2)"]);
  assert.equal(r.summary.imagesWithoutAlt, 2);
  const ok = one(doc({ body: '<img src="b.png" alt=""><img src="c.png" alt="A chart">' }));
  assert.equal(checks(ok, "images").length, 0);
});

test("viewport: a missing tag and one that blocks zoom are flagged; 2x zoom is allowed", () => {
  const missing = one(doc({ head: "" }));
  const [m] = checks(missing, "viewport");
  assert.equal(m.level, "warn");
  assert.equal(m.pillar, "sxo");
  assert.equal(m.source, "https://web.dev/articles/responsive-web-design-basics");
  assert.match(m.message, /980px/);
  assert.equal(missing.summary.noViewport, 1);

  const zoom = (content) =>
    checks(one(doc({ head: `<meta name="viewport" content="${content}">` })), "viewport");
  const [noZoom] = zoom("width=device-width, user-scalable = NO");
  assert.equal(noZoom.level, "warn");
  assert.equal(noZoom.pillar, "sxo");
  assert.match(noZoom.source, /^https:\/\/developer\.mozilla\.org\/.*\/viewport$/);
  assert.deepEqual(noZoom.where, ["/ (user-scalable=no)"]);
  // Browsers read user-scalable=0 as no zoom too.
  assert.deepEqual(zoom("width=device-width, user-scalable=0")[0].where, ["/ (user-scalable=0)"]);
  assert.deepEqual(zoom("width=device-width; maximum-scale=1.9")[0].where, [
    "/ (maximum-scale=1.9)",
  ]);
  assert.deepEqual(zoom("width=device-width, maximum-scale=1.0")[0].where, [
    "/ (maximum-scale=1.0)",
  ]);
  assert.equal(zoom("width=device-width, maximum-scale=2").length, 0, "2x is WCAG's floor");
  assert.equal(zoom("width=device-width, initial-scale=1").length, 0);
  assert.equal(zoom("width=device-width, user-scalable=yes").length, 0);
  assert.equal(one(doc()).summary.noViewport, 0);
});

test("findings and summary keep the contract; an empty site gives none", () => {
  const r = pageFindings(
    site(
      ["/", doc({ head: "", body: `${SHELL}<img src="x.png">` })],
      [
        "/plans",
        doc({ body: "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>" }),
      ],
    ),
  );
  assert.deepEqual(Object.keys(r.summary).sort(), [
    "imagesWithoutAlt",
    "jsOnly",
    "noViewport",
    "pages",
    "tablesWithoutHeaders",
  ]);
  assert.deepEqual(r.summary, {
    pages: 2,
    jsOnly: 1,
    tablesWithoutHeaders: 1,
    imagesWithoutAlt: 1,
    noViewport: 1,
  });
  const order = { error: 0, warn: 1, info: 2 };
  for (const f of r.findings) {
    assert.ok(["error", "warn", "info"].includes(f.level));
    assert.ok(["seo", "aeo", "geo", "aio", "sxo"].includes(f.pillar));
    assert.equal(typeof f.check, "string");
    assert.equal(typeof f.message, "string");
    assert.match(f.source, /^https:\/\//);
    assert.ok(Array.isArray(f.where) && f.where.length);
  }
  const levels = r.findings.map((f) => order[f.level]);
  assert.deepEqual(
    levels,
    [...levels].sort((a, b) => a - b),
    "errors, then warnings, then notes",
  );
  assert.deepEqual(
    checks(r, "tables").map((f) => f.where),
    [["/plans (1)"], ["/plans (1)"]],
  );

  const empty = pageFindings(site());
  assert.deepEqual(empty, {
    findings: [],
    summary: { pages: 0, jsOnly: 0, tablesWithoutHeaders: 0, imagesWithoutAlt: 0, noViewport: 0 },
  });
});

test("hostile HTML: unclosed tables, comments and scripts do not throw", () => {
  const html = `${"<table><tr><td>x".repeat(20_000)}<!-- open${"<script>".repeat(5)}`;
  const facts = pageFacts(html);
  assert.equal(facts.tablesWithoutHeaders, 0, "no row has two cells in one table");
  assert.doesNotThrow(() => pageFindings(site(["/", html], ["/null", null])));
});

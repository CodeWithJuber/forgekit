// discover-audit near-duplicates: page text without the site's shared frame, word shingles,
// MinHash with LSH banding for candidates, exact Jaccard to confirm, union-find for groups.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { audit } from "../src/discover_audit.js";
import {
  BOILERPLATE_MIN_PAGES,
  BOILERPLATE_SHARE,
  candidateProbability,
  DEFAULT_SEED,
  dupeFindings,
  exactJaccard,
  LIST_MAX,
  laneSeeds,
  lshBuckets,
  lshParams,
  MAX_CHECKS,
  MAX_PAGES,
  MAX_SHINGLES,
  MAX_TEXT_CHARS,
  pageBlocks,
  pathKey,
  removeBoilerplate,
  SHINGLE_WORDS,
  SIMILARITY,
  shingleSet,
  signature,
} from "../src/discover_dupes.js";
import { mulberry32 } from "../src/mathcore/sample.js";

// ── Fixtures ────────────────────────────────────────────────────────────────

/** The site object readFolder() and readUrl() return, from [where, html] pairs. */
const site = (pages, extra = {}) => ({
  mode: "folder",
  robots: null,
  sitemaps: [],
  llms: null,
  pages: pages.map(([where, html]) => ({ where, html })),
  totalPages: pages.length,
  ...extra,
});

const NAV =
  '<nav><ul><li><a href="/">Home</a></li><li><a href="/services/">Services and prices</a></li><li><a href="/about/">About our company and team</a></li><li><a href="/blog/">Blog, guides and news</a></li><li><a href="/contact/">Contact us and opening hours</a></li></ul></nav>';
const FOOTER =
  "<footer><p>Acme Plumbing and Heating Services LLC, Office 12, Business Bay, Dubai, United Arab Emirates. Licensed by the Department of Economy and Tourism, trade licence 123456.</p><p>Copyright 2026 Acme. All rights reserved. Prices include value added tax unless stated otherwise. Emergency call-out charges apply between midnight and six in the morning.</p></footer>";
const page = (body, { head = "", nav = NAV, footer = FOOTER } = {}) =>
  `<!doctype html><html lang="en"><head><title>Acme</title>${head}</head><body>${nav}<main>${body}</main>${footer}</body></html>`;

/** Seeded made-up prose: a page of `n` words that shares almost nothing with another seed. */
const SYLLABLES = "ka lo mi ne ru sa te vo zi pa da fe gu ho ji ku la mo".split(" ");
const prose = (seed, n) => {
  const rand = mulberry32(seed);
  const pick = () => SYLLABLES[Math.floor(rand() * SYLLABLES.length)];
  return Array.from({ length: n }, () => `${pick()}${pick()}${pick()}`).join(" ");
};
const paragraphs = (seed, n) =>
  Array.from({ length: n }, (_, i) => `<p>${prose(seed * 100 + i, 40)}</p>`).join("");

const CITIES = ["Dubai", "Sharjah", "Ajman", "Fujairah", "Muscat"];
const template = (city) =>
  [
    `<h1>Emergency plumbers in ${city}</h1>`,
    `<p>Need a plumber in ${city} tonight? Our licensed team answers every call within the hour, fixes burst pipes, blocked drains and broken water heaters, and cleans up before leaving.</p>`,
    "<p>Every job starts with a free inspection and a written price, so there are no surprises on the bill. We carry common parts in each van, which means most repairs are finished on the first visit.</p>",
    "<p>Our engineers hold current trade licences, carry full insurance and wear protective covers on their shoes inside your home. They explain what failed, what they replaced and how to stop it happening again.</p>",
    "<p>We work with landlords, property managers and homeowners, and we can send photographs and a short report after each visit for your records or for your insurer.</p>",
    `<p>Call our ${city} desk any time, day or night, and a dispatcher will give you an arrival window before you hang up.</p>`,
  ].join("");
const cityPath = (city) => `/plumbers/${city.toLowerCase()}/`;
const OTHERS = [
  ["/", page(`<h1>Acme</h1>${paragraphs(1, 3)}`)],
  ["/about/", page(`<h1>About</h1>${paragraphs(2, 3)}`)],
  ["/contact/", page(`<h1>Contact</h1>${paragraphs(3, 2)}`)],
  ["/blog/pipes/", page(`<h1>Pipes</h1>${paragraphs(4, 4)}`)],
  ["/blog/heaters/", page(`<h1>Heaters</h1>${paragraphs(5, 4)}`)],
];
const cityPages = (head = () => "") =>
  CITIES.map((c) => [cityPath(c), page(template(c), { head: head(c) })]);
const warns = (r) => r.findings.filter((f) => f.level === "warn");
const infos = (r) => r.findings.filter((f) => f.level === "info");

// ── Page text (FR-001) ──────────────────────────────────────────────────────

test("pageBlocks: visible body text by block, hidden elements skipped, landmarks marked", () => {
  const html = `<!doctype html><html><head><title>Head title</title><style>.a{color:red}</style>
    <link rel="stylesheet" href="/a.css"><link rel="canonical" href="https://example.com/a/"></head>
    <body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
    <p>Hello &amp; welcome<br>second <b>line</b></p><script>var hidden = 1;</script>
    <noscript>no script</noscript><template><p>template text</p></template>
    <svg><title>icon title</title><text>svg text</text></svg><!-- a comment -->
    <footer>© 2026 Acme</footer>
    <div role="navigation"><div><a>Inner</a></div><span>side</span></div><p>after</p></body></html>`;
  const { blocks, canonical, cut } = pageBlocks(html);
  assert.deepEqual(
    blocks.map((b) => [b.text, b.chrome]),
    [
      ["Home About", true],
      ["Hello & welcome", false],
      ["second line", false],
      ["© 2026 Acme", true],
      ["Inner", true],
      ["side", true],
      ["after", false],
    ],
  );
  assert.equal(canonical, "https://example.com/a/");
  assert.equal(cut, false);
  assert.equal(blocks[1].key, "hello & welcome", "the key is lowercased");
});

test("pageBlocks: fragments, declarations, self-closing tags, landmark roles and the text cap", () => {
  assert.deepEqual(
    pageBlocks("<!doctype html><p>one <!-- hidden --> two</p><p>three</p>").blocks.map(
      (b) => b.text,
    ),
    ["one two", "three"],
    "without <body> the whole page is the body; comments and <!doctype> are not text",
  );
  assert.deepEqual(
    pageBlocks("<body><p>a<svg/>b</p><p>c</p></body>").blocks.map((b) => b.text),
    ["ab", "c"],
    "a self-closing svg hides nothing after it",
  );
  const role = pageBlocks(
    '<body><div role="contentinfo">frame</div><aside>side</aside><header>top</header><p>own</p></body>',
  ).blocks;
  assert.deepEqual(
    role.map((b) => b.chrome),
    [true, true, true, false],
  );
  const capped = pageBlocks(`<body><p>${"word ".repeat(100)}</p><p>more text</p></body>`, {
    maxChars: 50,
  });
  assert.equal(capped.cut, true);
  assert.equal(capped.blocks.length, 1);
  assert.ok(capped.blocks[0].text.length <= 50);
  assert.equal(pageBlocks(null).blocks.length, 0);
  assert.equal(pageBlocks("<p>no canonical</p>").canonical, null);
  assert.equal(MAX_TEXT_CHARS, 50_000);
});

// ── Boilerplate (FR-002) ────────────────────────────────────────────────────

test("removeBoilerplate: shared blocks go at the edges and in landmarks, template text stays", () => {
  const b = (text, chrome = false) => ({ text, key: text.toLowerCase(), chrome });
  const lists = [1, 2, 3, 4, 5].map((i) => [
    b("menu"),
    b(`own start ${i}`),
    b("shared middle"),
    b("shared aside", true),
    b(`own end ${i}`),
    b("shared footer"),
  ]);
  lists.push([b("menu", true), b("shared middle")]); // nothing of its own
  const r = removeBoilerplate(lists);
  assert.equal(BOILERPLATE_SHARE, 0.8);
  assert.equal(BOILERPLATE_MIN_PAGES, 3);
  assert.equal(r.sharedMin, 5, "max(3, ceil(0.8 x 6))");
  assert.equal(r.sharedBlocks, 4);
  assert.equal(r.texts[0], "own start 1\nshared middle\nown end 1");
  assert.equal(r.texts[5], "shared middle", "a page with no own block keeps its non-landmark text");
  const small = removeBoilerplate(lists.slice(0, 2));
  assert.equal(small.sharedBlocks, 0, "with fewer than 3 pages nothing is shared");
  assert.match(small.texts[0], /^menu\n/);
});

// ── Shingles, exact Jaccard, MinHash (FR-003, FR-004) ───────────────────────

test("exactJaccard counts the shared shingles; shingleSet cuts at the cap", () => {
  assert.equal(exactJaccard(new Set(["a", "b", "c"]), new Set(["b", "c", "d"])), 0.5);
  assert.equal(exactJaccard(new Set(["a"]), new Set(["a"])), 1);
  assert.equal(exactJaccard(new Set(), new Set()), 0, "empty sets share nothing");
  assert.equal(exactJaccard(new Set(["a"]), new Set()), 0);
  assert.equal(SHINGLE_WORDS, 4);
  const s = shingleSet("one two three four five six");
  assert.deepEqual(
    [...s.set],
    ["one two three four", "two three four five", "three four five six"],
  );
  assert.equal(s.cut, false);
  const c = shingleSet(prose(9, 100), { max: 10 });
  assert.equal(c.set.size, 10);
  assert.equal(c.cut, true);
  assert.equal(MAX_SHINGLES, 2000);
});

test("MinHash: the share of agreeing lanes estimates the exact Jaccard", () => {
  const seeds = laneSeeds(DEFAULT_SEED, 125);
  assert.equal(seeds.length, 125);
  assert.deepEqual(laneSeeds(DEFAULT_SEED, 125), seeds, "the same seed gives the same lanes");
  const words = prose(11, 300).split(" ");
  const base = shingleSet(words.join(" ")).set;
  for (const swaps of [5, 20, 60]) {
    const other = [...words];
    for (let i = 0; i < swaps; i++) other[i * 5] = `swap${i}`;
    const set = shingleSet(other.join(" ")).set;
    const a = signature(base, seeds);
    const b = signature(set, seeds);
    const agree = a.filter((v, i) => v === b[i]).length / a.length;
    const exact = exactJaccard(base, set);
    assert.ok(Math.abs(agree - exact) < 0.15, `estimate ${agree} vs exact ${exact}`);
  }
});

// ── Bands and rows (FR-005) ─────────────────────────────────────────────────

test("lshParams bounds the miss chance at the threshold; the S-curve matches the book's table", () => {
  assert.equal(SIMILARITY, 0.8);
  const p = lshParams(0.8);
  assert.equal(p.bands, 25);
  assert.equal(p.rows, 5);
  assert.ok(p.miss < 0.001);
  assert.ok(Math.abs(p.curve - 0.525) < 0.001, "(1/25)^(1/5)");
  assert.deepEqual([lshParams(0.9).bands, lshParams(0.9).rows], [16, 8]);
  assert.deepEqual([lshParams(1).bands, lshParams(1).rows], [1, 128]);
  // Mining of Massive Datasets, Figure 3.8 (b = 20, r = 5) and Example 3.11.
  const table = { 0.2: 0.006, 0.3: 0.047, 0.4: 0.186, 0.5: 0.47, 0.6: 0.802, 0.7: 0.975 };
  for (const [s, want] of Object.entries(table))
    assert.ok(Math.abs(candidateProbability(Number(s), 20, 5) - want) < 0.001, `s = ${s}`);
  assert.ok(Math.abs(candidateProbability(0.8, 20, 5) - 0.99965) < 0.0001);
  // Putting the curve's threshold at t instead loses about a quarter of the pairs at t.
  assert.ok(candidateProbability(0.8, 12, 10) < 0.75);
});

// ── LSH candidates against brute force (FR-006) ─────────────────────────────

test("LSH candidates hold every pair a brute-force comparison finds above the threshold", () => {
  // 48 pages: four base texts, each copied with 0 to 9 words swapped, plus unrelated pages.
  // Each swap changes 4 shingles, so two copies with k1 + k2 swaps between them score about
  // (217 - 4(k1 + k2)) / (217 + 4(k1 + k2)): many pairs land just above or below 0.8.
  const pages = [];
  for (let g = 0; g < 4; g++) {
    const words = prose(100 + g, 220).split(" ");
    for (let k = 0; k < 10; k++) {
      const w = [...words];
      const rand = mulberry32(1000 * g + k);
      for (let s = 0; s < k; s++)
        w[Math.floor(rand() * w.length)] = `x${g}${k}${s}${SYLLABLES[s % SYLLABLES.length]}`;
      pages.push([`/g${g}/p${k}`, page(`<p>${w.join(" ")}</p>`)]);
    }
  }
  for (let i = 0; i < 8; i++) pages.push([`/other/${i}`, page(paragraphs(500 + i, 5))]);

  const blocks = pages.map(([, html]) => pageBlocks(html).blocks);
  const sets = removeBoilerplate(blocks).texts.map((t) => shingleSet(t).set);
  const above = [];
  for (let a = 0; a < sets.length; a++)
    for (let b = a + 1; b < sets.length; b++)
      if (exactJaccard(sets[a], sets[b]) >= SIMILARITY) above.push([a, b]);
  const near = above.filter(([a, b]) => exactJaccard(sets[a], sets[b]) < 0.85).length;
  assert.ok(above.length >= 40, `the fixture has ${above.length} pairs above the threshold`);
  assert.ok(near >= 5, `${near} pairs sit between 0.80 and 0.85`);

  const { bands, rows } = lshParams(SIMILARITY);
  const seeds = laneSeeds(DEFAULT_SEED, bands * rows);
  const buckets = lshBuckets(
    sets.map((s) => signature(s, seeds)),
    { bands, rows },
  );
  const together = new Set();
  for (const bucket of buckets)
    for (let i = 0; i < bucket.length; i++)
      for (let j = i + 1; j < bucket.length; j++) together.add(`${bucket[i]},${bucket[j]}`);
  const missed = above.filter(([a, b]) => !together.has(`${a},${b}`));
  assert.deepEqual(missed, [], "every pair above the threshold is a candidate");

  // The groups equal the connected components of the brute-force graph.
  const parent = sets.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const [a, b] of above) parent[find(a)] = find(b);
  const byRoot = new Map();
  for (let i = 0; i < sets.length; i++)
    byRoot.set(find(i), [...(byRoot.get(find(i)) ?? []), pages[i][0]]);
  const brute = [...byRoot.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.join(" "))
    .sort();
  const r = dupeFindings(site(pages));
  assert.deepEqual(r.summary.groups.map((g) => g.pages.join(" ")).sort(), brute);
  assert.ok(r.summary.checks < (sets.length * (sets.length - 1)) / 2);
});

// ── Findings (FR-008) ───────────────────────────────────────────────────────

test("a template site where 5 pages differ by one city name gives one group", () => {
  const r = dupeFindings(site([...OTHERS, ...cityPages()]));
  const w = warns(r);
  assert.equal(w.length, 1, JSON.stringify(r.findings, null, 1));
  const [f] = w;
  assert.equal(f.check, "near-duplicates");
  assert.equal(f.pillar, "seo");
  assert.deepEqual(f.where, CITIES.map(cityPath));
  assert.match(f.message, /^5 pages have nearly the same main text/);
  assert.match(f.message, /rel="canonical"/);
  assert.match(f.message, /scaled content abuse/);
  assert.match(f.source, /^https:\/\/developers\.google\.com\/search\/docs\/crawling-indexing\//);
  const [g] = r.summary.groups;
  assert.deepEqual(g.pages, CITIES.map(cityPath));
  assert.ok(g.min >= SIMILARITY && g.max <= 1 && g.min <= g.max);
  // The info line says what was compared.
  const [i] = infos(r);
  assert.match(i.message, /^compared 10 of 10 page\(s\) for near-duplicates/);
  assert.match(i.message, /25 bands of 5 rows/);
  assert.match(i.message, /left out/);
  assert.equal(r.summary.compared, 10);
});

test("a site made only of template pages is still flagged", () => {
  const r = dupeFindings(site(cityPages()));
  assert.equal(warns(r).length, 1);
  assert.equal(r.summary.groups[0].pages.length, 5);
  assert.ok(r.summary.sharedBlocks > 0, "the frame and the template's fixed text are shared");
});

test("genuinely different pages give no warning, only the info line", () => {
  const pages = Array.from({ length: 8 }, (_, i) => [`/p${i}`, page(paragraphs(40 + i, 3))]);
  const r = dupeFindings(site(pages));
  assert.equal(warns(r).length, 0);
  assert.equal(infos(r).length, 1);
  assert.deepEqual(r.summary.groups, []);
});

test("shared navigation and footer alone do not make pages duplicates", () => {
  // A big frame around a short body: compared whole, the pages would score above 0.8.
  const bigNav = `<nav>${paragraphs(70, 6)}</nav>`;
  const bigFooter = `<footer>${paragraphs(71, 6)}</footer>`;
  const divNav = `<div class="menu">${paragraphs(70, 6)}</div>`;
  const divFooter = `<div class="bottom">${paragraphs(71, 6)}</div>`;
  for (const [nav, footer] of [
    [bigNav, bigFooter],
    [divNav, divFooter],
  ]) {
    const pages = Array.from({ length: 6 }, (_, i) => [
      `/p${i}`,
      page(`<p>${prose(80 + i, 30)}</p>`, { nav, footer }),
    ]);
    const r = dupeFindings(site(pages));
    assert.equal(warns(r).length, 0, nav.slice(0, 20));
    const raw = dupeFindings(site(pages), { minPages: 1000 });
    assert.equal(warns(raw).length, 1, "without removing the frame they would be flagged");
  }
});

// ── Canonicals (FR-007) ─────────────────────────────────────────────────────

test("a canonical pointing to the original suppresses the pair", () => {
  const original = cityPath("Dubai");
  const abs = `https://example.com${original}`;
  const pair = [
    [original, page(template("Dubai"))],
    [
      cityPath("Sharjah"),
      page(template("Sharjah"), { head: `<link rel="canonical" href="${abs}">` }),
    ],
  ];
  assert.equal(warns(dupeFindings(site([...OTHERS, ...pair]))).length, 0);
  // Relative, and without the trailing slash, names the same page.
  const rel = [
    pair[0],
    [
      cityPath("Ajman"),
      page(template("Ajman"), { head: '<link rel="canonical" href="../dubai">' }),
    ],
  ];
  const r = dupeFindings(site([...OTHERS, ...rel]));
  assert.equal(warns(r).length, 0);
  assert.equal(r.summary.canonicalized, 1);
  assert.match(infos(r)[0].message, /1 page\(s\) name another page as canonical/);
  // All copies naming one original: no warning.
  const all = cityPages((c) => (c === "Dubai" ? "" : `<link rel="canonical" href="${abs}">`));
  assert.equal(warns(dupeFindings(site([...OTHERS, ...all]))).length, 0);
  // Both naming the same address outside the pages read is exempt too.
  const outside = cityPages(() => '<link rel="canonical" href="https://example.com/plumbers/">');
  assert.equal(warns(dupeFindings(site([...OTHERS, ...outside]))).length, 0);
  // A third copy with no canonical still groups with both.
  const third = [...pair, [cityPath("Ajman"), page(template("Ajman"))]];
  const t = dupeFindings(site([...OTHERS, ...third]));
  assert.equal(warns(t).length, 1);
  assert.equal(t.summary.groups[0].pages.length, 3);
});

test("pathKey folds index.html, .html, a trailing slash, the query and escapes", () => {
  assert.equal(pathKey("/a/index.html"), "/a");
  assert.equal(pathKey("/a/"), "/a");
  assert.equal(pathKey("/a.html?x=1#top"), "/a");
  assert.equal(pathKey("/caf%C3%A9/"), "/café");
  assert.equal(pathKey("/bad%E0%A4%A"), "/bad%E0%A4%A");
  assert.equal(pathKey(""), "/");
  assert.equal(pathKey("/index.html"), "/");
  assert.equal(pathKey(`/${"/".repeat(50_000)}`), "/", "a long run of slashes is linear");
});

// ── Summary and caps (FR-009, FR-010) ───────────────────────────────────────

test("the summary has exactly its keys; a repeated where is read once", () => {
  const pages = [...OTHERS, ...cityPages(), OTHERS[0]];
  const r = dupeFindings(site(pages));
  assert.deepEqual(Object.keys(r.summary).sort(), [
    "bands",
    "canonicalized",
    "capped",
    "checks",
    "compared",
    "empty",
    "groups",
    "pages",
    "pairs",
    "repeated",
    "rows",
    "seed",
    "sharedBlocks",
    "sharedMin",
    "shingleWords",
    "threshold",
  ]);
  assert.deepEqual(r.summary.capped, { pages: 0, text: 0, shingles: 0, checks: false });
  assert.equal(r.summary.pages, 10);
  assert.equal(r.summary.repeated, 1);
  assert.equal(r.summary.seed, DEFAULT_SEED);
  assert.ok(r.summary.pairs >= 4, "at least 4 pairs link 5 pages");
  assert.equal(infos(r).length, 1, "no cap note when nothing was cut");
});

test("every cap that cuts the input is reported", () => {
  const pages = [...OTHERS, ...cityPages()];
  assert.equal(MAX_PAGES, 2000);
  assert.equal(MAX_CHECKS, 50_000);
  const few = dupeFindings(site(pages), { maxPages: 4 });
  assert.equal(few.summary.capped.pages, 6);
  assert.equal(few.summary.compared, 4);
  const note = (r) => infos(r).find((f) => /cut short/.test(f.message));
  assert.match(note(few).message, /only the first 4 of 10 pages were compared/);
  const text = dupeFindings(site(pages), { maxTextChars: 200 });
  assert.equal(text.summary.capped.text, 10);
  assert.match(note(text).message, /text was cut at 200 characters on 10 page\(s\)/);
  const sh = dupeFindings(site(pages), { maxShingles: 20 });
  assert.equal(sh.summary.capped.shingles, 10);
  assert.match(note(sh).message, /only the first 20 shingles were used on 10 page\(s\)/);
  const checks = dupeFindings(site(pages), { maxChecks: 1 });
  assert.equal(checks.summary.capped.checks, true);
  assert.equal(checks.summary.checks, 1);
  assert.match(note(checks).message, /exact checks stopped at 1/);
  // A site with more pages than were read says so.
  const sample = dupeFindings({ ...site(pages), totalPages: 500 });
  assert.match(infos(sample)[0].message, /Only 10 of 500 pages of the site were read/);
});

// ── Options and determinism (FR-011) ────────────────────────────────────────

test("the same seed gives the same result; another seed finds the same groups", () => {
  const pages = [...OTHERS, ...cityPages()];
  const a = dupeFindings(site(pages), { seed: 7 });
  const b = dupeFindings(site(pages), { seed: 7 });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.summary.seed, 7);
  const c = dupeFindings(site(pages), { seed: 8 });
  assert.deepEqual(
    c.summary.groups.map((g) => g.pages),
    a.summary.groups.map((g) => g.pages),
  );
});

test("bad options are refused and named", () => {
  const s = site(OTHERS);
  for (const threshold of [0, -1, 1.5, Number.NaN, "0.8"])
    assert.throws(() => dupeFindings(s, { threshold }), /threshold/);
  assert.throws(() => dupeFindings(s, { seed: Number.POSITIVE_INFINITY }), /seed/);
  assert.throws(() => dupeFindings(s, { share: 0 }), /share/);
  assert.throws(() => dupeFindings(s, { minPages: 1 }), /minPages/);
  assert.throws(() => dupeFindings(s, { maxChecks: 0 }), /maxChecks/);
  assert.throws(() => dupeFindings(s, { maxPages: 1.5 }), /maxPages/);
  assert.doesNotThrow(() => dupeFindings(s, { threshold: 1 }));
  assert.doesNotThrow(() => dupeFindings(s, null));
});

// ── Hostile and large input (FR-012) ────────────────────────────────────────

test("empty, null and script-only pages, unclosed tags and __proto__ are handled", () => {
  const before = Object.getOwnPropertyNames(Object.prototype).sort();
  const copy = page(`<p>__proto__ constructor ${prose(3, 80)}</p><p>__proto__</p>`);
  const pages = [
    ["/empty", ""],
    ["/null", null],
    ["/undefined", undefined],
    ["/script", "<script>document.write('x')</script>"],
    ["/body", "<html><body></body></html>"],
    ["/unclosed", "<div><p>text <nav>never closed <script>never closed either"],
    ["/__proto__", copy],
    ["/__proto__/copy", copy],
    [
      "/constructor",
      page("<p>__proto__</p>", { head: '<link rel="canonical" href="/__proto__">' }),
    ],
  ];
  const r = dupeFindings(site(pages));
  assert.equal(r.summary.empty, 5);
  assert.deepEqual(r.summary.groups[0].pages, ["/__proto__", "/__proto__/copy"]);
  assert.equal(r.summary.canonicalized, 1);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
  assert.equal(/** @type {any} */ ({}).constructor, Object);
  assert.deepEqual(dupeFindings(site([])).findings, []);
  assert.deepEqual(dupeFindings(/** @type {any} */ (null)).findings, []);
  assert.deepEqual(dupeFindings(/** @type {any} */ ({ pages: "nope" })).findings, []);
});

test("a 2,000-page site finishes quickly and never checks every pair", () => {
  const pages = [];
  for (let i = 0; i < 1990; i++) pages.push([`/p/${i}`, page(`<p>${prose(9000 + i, 120)}</p>`)]);
  for (const c of CITIES) pages.push([`/a${cityPath(c)}`, page(template(c))]);
  // A second template that shares nothing with the first.
  const other = (c) => `<h1>${c}</h1><p>${prose(77, 80)} ${c}.</p><p>${prose(78, 60)}</p>`;
  for (const c of CITIES) pages.push([`/b${cityPath(c)}`, page(other(c))]);
  const t0 = performance.now();
  const r = dupeFindings(site(pages));
  const ms = performance.now() - t0;
  assert.equal(r.summary.compared, 2000);
  assert.equal(r.summary.groups.length, 2, JSON.stringify(r.summary.groups.map((g) => g.pages)));
  assert.ok(r.summary.checks < 1000, `${r.summary.checks} exact checks of 1,999,000 pairs`);
  assert.ok(ms < 20_000, `took ${Math.round(ms)} ms`);
});

test("2,000 identical pages form one group without walking every pair", () => {
  const html = page(`<p>${prose(5, 150)}</p>`);
  const pages = Array.from({ length: 2000 }, (_, i) => [`/same/${i}`, html]);
  const t0 = performance.now();
  const r = dupeFindings(site(pages));
  const ms = performance.now() - t0;
  assert.equal(r.summary.groups.length, 1);
  assert.equal(r.summary.groups[0].pages.length, 2000);
  assert.equal(r.summary.checks, 1999, "one check per page joined");
  const [w] = warns(r);
  assert.equal(w.where.length, LIST_MAX);
  assert.match(w.message, /^2000 pages .* The first 8 are listed\./);
  assert.ok(ms < 20_000, `took ${Math.round(ms)} ms`);
});

// ── The audit() contract (FR-013) ───────────────────────────────────────────

test("audit() runs the check as an extra and keeps its summary", () => {
  const s = site([...OTHERS, ...cityPages()]);
  const r = audit(s, { extra: [{ name: "dupes", run: dupeFindings }] });
  const mine = r.findings.filter((f) => f.check === "near-duplicates");
  assert.equal(mine.filter((f) => f.level === "warn").length, 1);
  assert.equal(r.pillars.seo.warn >= 1, true);
  assert.deepEqual(r.extra.dupes, dupeFindings(s).summary);
});

// ── Review notes applied at integration (wave 6) ────────────────────────────

test("the shingle cap says a group may be wrongly reported: long pages that begin alike score 1.0", () => {
  // Two pages share their first 2,500 words and then differ for 2,000 more. Only the first
  // MAX_SHINGLES shingles are kept, so both keep the same set and score exactly 1.
  const start = prose(90, 2500);
  const pages = [
    ["/long-a/", page(`<p>${start} ${prose(91, 2000)}</p>`)],
    ["/long-b/", page(`<p>${start} ${prose(92, 2000)}</p>`)],
  ];
  const r = dupeFindings(site(pages));
  assert.equal(r.summary.capped.shingles, 2);
  assert.equal(r.summary.groups.length, 1);
  assert.equal(r.summary.groups[0].max, 1);
  const note = infos(r).find((f) => /cut short/.test(f.message));
  assert.ok(note, "a cut-short note");
  assert.match(note.message, /missing or incomplete, or wrongly reported/);
  assert.match(note.message, /begin with the same text are reported as near-duplicates/);
  // Read whole, the same two pages are far apart.
  const whole = dupeFindings(site(pages), { maxShingles: 10_000 });
  assert.equal(whole.summary.groups.length, 0);
  // A cap that only drops pages cannot report a wrong group, and does not say so.
  const few = dupeFindings(site([...OTHERS, ...cityPages()]), { maxPages: 4 });
  const fewNote = infos(few).find((f) => /cut short/.test(f.message));
  assert.doesNotMatch(fewNote.message, /wrongly/);
});

test("the info line says canonicals are matched by path, ignoring the host", () => {
  // A canonical on another domain with the original's path still settles the pair.
  const pair = [
    [cityPath("Dubai"), page(template("Dubai"))],
    [
      cityPath("Sharjah"),
      page(template("Sharjah"), {
        head: `<link rel="canonical" href="https://another-site.example${cityPath("Dubai")}">`,
      }),
    ],
  ];
  const r = dupeFindings(site([...OTHERS, ...pair]));
  assert.equal(warns(r).length, 0);
  assert.equal(r.summary.canonicalized, 1);
  assert.match(infos(r)[0].message, /matched by path only, ignoring the host/);
});

test("cli: discover-audit on a template site folder reports the near-duplicate group", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-dupes-cli-"));
  for (const [where, html] of [...OTHERS, ...cityPages()]) {
    const folder = join(dir, ...where.split("/").filter(Boolean));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "index.html"), html);
  }
  const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "discover-audit", ".", ...a], { encoding: "utf8", cwd: dir });
  const json = run("--json");
  const r = JSON.parse(json.stdout);
  const dupes = r.findings.filter((f) => f.check === "near-duplicates");
  const warn = dupes.find((f) => f.level === "warn");
  assert.ok(warn, json.stdout.slice(0, 400));
  assert.equal(warn.pillar, "seo");
  // readFolder() reads the files in path order.
  const cities = CITIES.map(cityPath).sort();
  assert.deepEqual(warn.where, cities);
  assert.deepEqual(r.extra.dupes.groups[0].pages, cities);
  assert.ok(dupes.some((f) => f.level === "info" && /^compared 10 of 10 page/.test(f.message)));
  // The text report prints it under SEO, before the AEO heading.
  const text = run();
  assert.match(text.stdout, /5 pages have nearly the same main text/);
  assert.ok(text.stdout.indexOf("near-duplicates") < text.stdout.indexOf("AEO —"));
});

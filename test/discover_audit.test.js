// forge discover-audit: robots.txt per crawler, the sitemap, pages, structured data, NAP,
// answer-ready content, URL reading on loopback, and the visibility log.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  audit,
  CRAWLERS,
  isPrivateAddress,
  isPrivateHost,
  PILLAR_OF,
  PILLARS,
  parseRobots,
  pillarOf,
  pillarReport,
  readFolder,
  readPage,
  readUrl,
  robotsAllows,
  trackAdd,
  trackReport,
  weekOf,
} from "../src/discover_audit.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");
const dir = () => mkdtempSync(join(tmpdir(), "forge-discover-"));

const ORG_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "LocalBusiness",
  name: "Example Hosting",
  url: "https://example.test/",
  telephone: "+971 4 123 4567",
  address: { "@type": "PostalAddress", streetAddress: "1 Main Road", addressLocality: "Dubai" },
  sameAs: ["https://www.linkedin.com/company/example"],
});
const page = ({
  title = "Example Hosting: web hosting",
  desc = "Fast hosting.",
  head = "",
  body = "<h1>Hosting</h1>",
  lang = "en",
} = {}) =>
  `<!doctype html><html${lang ? ` lang="${lang}"` : ""}><head><title>${title}</title>${desc ? `<meta name="description" content="${desc}">` : ""}<link rel="canonical" href="https://example.test/"><meta property="og:title" content="x"><meta property="og:image" content="https://example.test/og.png">${head}</head><body>${body}</body></html>`;

/** A site folder from a map of relative path → content. */
function site(files) {
  const d = dir();
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(d, rel)), { recursive: true });
    writeFileSync(join(d, rel), body);
  }
  return d;
}
const clean = () => ({
  "robots.txt": "User-agent: *\nDisallow:\n\nSitemap: https://example.test/sitemap.xml\n",
  "sitemap.xml":
    '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.test/</loc><lastmod>2026-11-20</lastmod></url></urlset>',
  "llms.txt": "# Example Hosting\n\n> Web hosting in Dubai.\n",
  "index.html": page({ head: `<script type="application/ld+json">${ORG_LD}</script>` }),
});
const checks = (r, check) => r.findings.filter((f) => f.check === check);
const status = (r, token) => r.crawlers.find((c) => c.token === token).status;

test("robots.txt: own group over *, grouped agents, longest match, Allow wins a tie", () => {
  const r = parseRobots(
    [
      "# comment",
      "User-agent: *",
      "Disallow: /private/",
      "",
      "User-agent: GPTBot",
      "user-agent: CCBot  # two agents, one group",
      "Disallow: /",
      "Allow: /blog/",
      "",
      "User-agent: googlebot",
      "Disallow: /*.pdf$",
      "Disallow: /tmp",
      "Allow: /tmp",
      "Sitemap: https://example.test/sitemap.xml",
    ].join("\n"),
  );
  assert.deepEqual(r.sitemaps, ["https://example.test/sitemap.xml"]);
  assert.equal(robotsAllows(r, "GPTBot").allowed, false);
  assert.equal(robotsAllows(r, "ccbot").allowed, false);
  assert.equal(robotsAllows(r, "GPTBot", "/blog/post").allowed, true); // longer Allow wins
  assert.equal(robotsAllows(r, "Googlebot", "/").allowed, true); // token matched case-insensitively
  assert.equal(robotsAllows(r, "Googlebot", "/a/file.pdf").allowed, false); // * and $
  assert.equal(robotsAllows(r, "Googlebot", "/a/file.pdf?x=1").allowed, true);
  assert.equal(robotsAllows(r, "Googlebot", "/tmp").allowed, true); // a tie: Allow
  assert.equal(robotsAllows(r, "Googlebot", "/private/x").allowed, true); // * does not apply
  const star = robotsAllows(r, "ClaudeBot", "/private/x");
  assert.deepEqual([star.allowed, star.group, star.rule], [false, "*", "Disallow: /private/"]);
  assert.equal(robotsAllows(parseRobots("User-agent: *\nDisallow:\n"), "Bingbot").allowed, true); // empty
  assert.equal(robotsAllows(parseRobots(""), "Bingbot").group, "none");
});

test("every crawler cites its vendor's page", () => {
  for (const c of CRAWLERS)
    assert.match(
      c.source,
      /^https:\/\/(?:developers\.google|www\.bing|developers\.openai|support\.claude|docs\.perplexity|support\.apple|commoncrawl)\./,
      c.token,
    );
  assert.deepEqual(
    CRAWLERS.filter((c) => c.kind === "ai-search").map((c) => c.token),
    ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"],
  );
});

test("a clean site: no errors or warnings, every crawler allowed", () => {
  const r = audit(readFolder(site(clean())));
  assert.deepEqual(
    r.findings.filter((f) => f.level !== "info"),
    [],
  );
  assert.ok(r.crawlers.every((c) => c.status === "allowed"));
  assert.equal(r.pages, 1);
  assert.equal(r.sitemapUrls, 1);
});

test("a blocked search crawler is an error; AI search a warning; training a note", () => {
  const files = clean();
  files["robots.txt"] =
    "User-agent: Bingbot\nDisallow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin/\n";
  const r = audit(readFolder(site(files)));
  assert.equal(status(r, "Bingbot"), "blocked");
  assert.equal(status(r, "Googlebot"), "allowed, some paths blocked");
  const byToken = (t) => r.findings.find((f) => f.message.startsWith(t));
  assert.equal(byToken("Bingbot").level, "error");
  assert.equal(byToken("OAI-SearchBot").level, "warn");
  assert.match(byToken("OAI-SearchBot").message, /ChatGPT search results/);
  assert.equal(byToken("ClaudeBot").level, "info");
  assert.match(byToken("ClaudeBot").message, /does not remove you from search/);
  assert.equal(r.counts.error, 1);
});

test("no robots.txt, no sitemap, llms.txt without its H1", () => {
  const r = audit(
    readFolder(site({ "index.html": clean()["index.html"], "llms.txt": "Example\n" })),
  );
  assert.match(checks(r, "robots")[0].message, /no robots\.txt/);
  assert.equal(checks(r, "sitemap")[0].level, "warn");
  assert.equal(checks(r, "llms.txt")[0].level, "warn");
  const none = audit(readFolder(site({ "index.html": clean()["index.html"] })));
  assert.match(checks(none, "llms.txt")[0].message, /a proposal/);
});

test("page checks: title, description, canonical, noindex on the home page, lang, h1", () => {
  const files = clean();
  files["index.html"] = page({
    head: `<meta name="robots" content="noindex"><script type="application/ld+json">${ORG_LD}</script>`,
  });
  files["a.html"] = page({ desc: "", lang: "", body: "<p>no heading</p>" });
  files["b.html"] = page({ title: "x".repeat(80) });
  const r = audit(readFolder(site(files)));
  assert.equal(checks(r, "noindex")[0].level, "error");
  assert.deepEqual(checks(r, "description")[0].where, ["/a.html"]);
  assert.deepEqual(checks(r, "lang")[0].where, ["/a.html"]);
  assert.deepEqual(checks(r, "headings")[0].where, ["/a.html (0)"]);
  assert.deepEqual(checks(r, "title").find((f) => /70 characters/.test(f.message)).where, [
    "/b.html",
  ]);
  assert.deepEqual(checks(r, "title").find((f) => /same <title>/.test(f.message)).where, [
    "/",
    "/a.html",
  ]);
});

test("structured data: broken JSON-LD, no entity, an Article without author and dates, a bad FAQ", () => {
  const files = clean();
  files["index.html"] = page({
    head: '<script type="application/ld+json">{"@type": "Organization",</script>',
  });
  files["post.html"] = page({
    head: '<script type="application/ld+json">{"@graph":[{"@type":"BlogPosting","headline":"Moving"},{"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"Q?"}]}]}</script>',
  });
  const r = audit(readFolder(site(files)));
  const sd = checks(r, "structured data");
  assert.ok(sd.some((f) => f.level === "error" && /do not parse/.test(f.message)));
  assert.ok(sd.some((f) => /no Organization, LocalBusiness or Person/.test(f.message)));
  assert.ok(
    sd.some((f) => /BlogPosting without author, datePublished, dateModified/.test(f.message)),
  );
  assert.ok(sd.some((f) => /FAQPage with 1 question\(s\) missing/.test(f.message)));
});

test("an Organization without a logo, a LocalBusiness without an address or phone", () => {
  const files = clean();
  files["index.html"] = page({
    head: `<script type="application/ld+json">[{"@type":"Organization","name":"Ex","url":"https://example.test/"},{"@type":"Store","name":"Ex shop","url":"https://example.test/shop"}]</script>`,
  });
  const sd = checks(audit(readFolder(site(files))), "structured data").map((f) => f.message);
  assert.ok(sd.includes("Organization without logo."));
  assert.ok(sd.includes("Store without address, telephone."));
  assert.ok(sd.some((m) => /Organization without sameAs/.test(m)));
});

test("NAP: one phone written two ways is one number; a second number is flagged", () => {
  const files = clean();
  files["index.html"] = page({
    head: `<script type="application/ld+json">${ORG_LD}</script>`,
    body: '<h1>x</h1><a href="tel:+97141234567">call</a>',
  });
  assert.deepEqual(checks(audit(readFolder(site(files))), "NAP"), []);
  files["contact.html"] = page({ body: '<h1>c</h1><a href="tel:+97149999999">call</a>' });
  const nap = checks(audit(readFolder(site(files))), "NAP");
  assert.equal(nap.length, 1);
  assert.match(nap[0].message, /2 different phone numbers.*\/contact\.html/);
});

test("answer-ready: a question heading followed by a short direct answer", () => {
  const p = readPage(
    "<h1>t</h1><h2>How fast is setup?</h2><p>Ten minutes. Then more.</p><h2>Do I lose email?</h2><div><p>" +
      "word ".repeat(45) +
      ".</p></div><h2>Pricing</h2><p>x</p>",
  );
  assert.deepEqual(
    p.questions.map((q) => [q.q, q.answered]),
    [
      ["How fast is setup?", true],
      ["Do I lose email?", false],
    ],
  );
});

test("readPage ignores tags inside comments and scripts", () => {
  const p = readPage(
    '<!-- <title>old</title> --><title>new</title><script>var s = "<h1>no</h1>";</script><h1>yes</h1>',
  );
  assert.equal(p.title, "new");
  assert.equal(p.h1, 1);
});

test("readFolder: home first, index.html as its folder, dot folders and node_modules skipped", () => {
  const d = site({
    "z.html": page(),
    "index.html": page(),
    "docs/index.html": page(),
    ".git/x.html": page(),
    "node_modules/y.html": page(),
  });
  assert.deepEqual(
    readFolder(d).pages.map((p) => p.where),
    ["/", "/docs/", "/z.html"],
  );
});

/** A loopback server for a site map of path → [status, body, headers?]. */
async function serve(routes) {
  const server = createServer((req, res) => {
    const r = routes[req.url ?? "/"];
    if (!r) return res.writeHead(404).end("no");
    res.writeHead(r[0], r[2] ?? { "content-type": "text/html" }).end(r[1]);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  return { base: `http://127.0.0.1:${port}`, close: () => server.close() };
}

test("readUrl: robots, sitemap pages on the same origin only, and a refused redirect", async () => {
  const routes = {
    "/": [200, page({ head: `<script type="application/ld+json">${ORG_LD}</script>` })],
    "/robots.txt": [200, "User-agent: *\nDisallow:\n", { "content-type": "text/plain" }],
    "/about": [200, page({ title: "About" })],
    "/moved": [301, "", { location: "https://elsewhere.example/" }],
  };
  const s = await serve(routes);
  // The sitemap names this server's own port, so it is added once the server listens.
  routes["/sitemap.xml"] = [
    200,
    `<urlset><url><loc>${s.base}/about</loc></url><url><loc>https://other.example/x</loc></url><url><loc>${s.base}/moved</loc></url></urlset>`,
    { "content-type": "application/xml" },
  ];
  try {
    const r = await readUrl(`${s.base}/`, { pages: 10, allowHost: (h) => h === "127.0.0.1" });
    assert.deepEqual(
      r.pages.map((p) => p.where),
      ["/", "/about"],
    );
    assert.equal(r.sitemaps.length, 1);
    assert.equal(r.llms, null);
    assert.equal(audit(r).counts.error, 0);
  } finally {
    s.close();
  }
});

test("readUrl: a home page that fails is an error, not an empty audit", async () => {
  const s = await serve({});
  try {
    await assert.rejects(readUrl(`${s.base}/`, { allowHost: () => true }), /answered 404/);
  } finally {
    s.close();
  }
});

test("cli: a folder audit, JSON, exit 1 on an error, and a remote URL refused by default", () => {
  const d = site(clean());
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "discover-audit", ...a], { encoding: "utf8", cwd: d });
  const ok = run(".");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /OAI-SearchBot\s+ai-search\s+allowed/);
  assert.match(ok.stdout, /does not mean it will rank or be cited/);
  const json = JSON.parse(run(".", "--json").stdout);
  assert.equal(json.counts.error, 0);
  writeFileSync(join(d, "robots.txt"), "User-agent: Googlebot\nDisallow: /\n");
  assert.equal(run(".").status, 1);
  const remote = run("https://example.com");
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /refusing non-local URL/);
  assert.equal(run("nope-not-a-folder").status, 1);
  assert.equal(run(".", "--pages", "0").status, 1);
  assert.equal(run().status, 1);
});

test("track: add records, report shows share per surface and week, with the trend", () => {
  const root = dir();
  const add = (date, surface, query, found) => trackAdd(root, { date, surface, query, found });
  add("2026-11-16", "chatgpt", "best hosting dubai", "no");
  add("2026-11-17", "chatgpt", "cheap vps uae", "no");
  add("2026-11-23", "chatgpt", "best hosting dubai", "yes");
  add("2026-11-24", "chatgpt", "cheap vps uae", "no");
  add("2026-11-24", "Google", "best hosting dubai", "yes");
  assert.equal(trackAdd(root, { surface: "myforum", query: "q", found: "no" }).known, false);
  writeFileSync(
    join(root, ".forge", "discovery.jsonl"),
    `${readFileSync(join(root, ".forge", "discovery.jsonl"), "utf8")}not json\n`,
  );
  const r = trackReport(root, { weeks: 4, today: "2026-11-29" });
  assert.equal(r.skipped, 1);
  const chat = r.surfaces.find((s) => s.surface === "chatgpt");
  assert.deepEqual(
    chat.weeks.map((w) => [w.week, w.found, w.checks, w.share]),
    [
      ["2026-11-16", 0, 2, 0],
      ["2026-11-23", 1, 2, 50],
    ],
  );
  assert.equal(chat.trend, "up");
  assert.equal(chat.share, 25);
  assert.deepEqual(chat.neverFound, ["cheap vps uae"]);
  assert.equal(r.surfaces.find((s) => s.surface === "google").trend, "new");
  // Outside the window: not counted.
  assert.equal(
    trackReport(root, { weeks: 1, today: "2026-11-29" }).surfaces.find(
      (s) => s.surface === "chatgpt",
    ).checks,
    2,
  );
});

test("track: bad input is refused and nothing is written", () => {
  const root = dir();
  assert.throws(
    () => trackAdd(root, { surface: "chat gpt", query: "q", found: "no" }),
    /--surface/,
  );
  assert.throws(() => trackAdd(root, { surface: "google", query: " ", found: "no" }), /--query/);
  assert.throws(() => trackAdd(root, { surface: "google", query: "q", found: "maybe" }), /--found/);
  assert.throws(
    () => trackAdd(root, { surface: "google", query: "q", found: "no", date: "2026-13-40" }),
    /--date/,
  );
  assert.equal(trackReport(root, { today: "2026-11-29" }).rows, 0);
});

test("weekOf: the Monday of the ISO week", () => {
  assert.equal(weekOf("2026-11-29"), "2026-11-23"); // Sunday
  assert.equal(weekOf("2026-11-23"), "2026-11-23"); // Monday
  assert.equal(weekOf("2026-11-25"), "2026-11-23");
});

test("cli: track add and report", () => {
  const root = dir();
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "discover-audit", "track", ...a], {
      encoding: "utf8",
      cwd: root,
    });
  const added = run(
    "add",
    "--surface",
    "perplexity",
    "--query",
    "web hosting dubai",
    "--found",
    "yes",
    "--where",
    "cited first",
  );
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /recorded: .* perplexity "web hosting dubai" — found \(cited first\)/);
  const rep = run("report", "--json");
  assert.equal(JSON.parse(rep.stdout).surfaces[0].share, 100);
  assert.match(run("report").stdout, /perplexity\s+100%/);
  assert.equal(run("add", "--surface", "google").status, 1);
  assert.equal(run("nope").status, 1);
});

test("hostile HTML is read in linear time, and a bad entity does not abort the audit", () => {
  const cases = [
    "<script>".repeat(30000),
    "<".repeat(60000),
    "<h2>".repeat(30000),
    "<!--".repeat(30000),
    `${"<".repeat(30000)}>`,
  ];
  for (const html of cases) {
    const t0 = performance.now();
    readPage(html);
    assert.ok(performance.now() - t0 < 1000, `slow on ${html.slice(0, 12)}…`);
  }
  const p = readPage("<title>&#99999999; &#x1F600; &#65;</title>");
  assert.equal(p.title, "&#99999999; 😀 A");
});

test("readPage: the scanner still reads script data, headings and paragraphs in order", () => {
  const p = readPage(
    '<html lang="ar"><script type="application/ld+json">{"@type":"Organization","name":"<b>x</b>"}</script>' +
      "<h2>Is it fast?</h2><p>Yes. Under a second.</p><style>h2{}</style><h3>Why?</h3><div>no paragraph</div>",
  );
  assert.equal(p.lang, "ar");
  assert.deepEqual(JSON.parse(p.ld[0]).name, "<b>x</b>");
  assert.deepEqual(
    p.questions.map((q) => [q.q, q.answered]),
    [
      ["Is it fast?", true],
      ["Why?", false],
    ],
  );
});

test("readUrl reads at most 2 MB of a page, however much the server sends", async () => {
  const big = `<title>t</title>${"x".repeat(5_000_000)}`;
  const s = await serve({ "/": [200, big], "/robots.txt": [404, ""] });
  try {
    const r = await readUrl(`${s.base}/`, { pages: 1, allowHost: () => true });
    assert.ok(r.pages[0].html.length <= 2_000_000, String(r.pages[0].html.length));
    assert.equal(readPage(r.pages[0].html).title, "t");
  } finally {
    s.close();
  }
});

test("isPrivateAddress: loopback, private, link-local and shared ranges", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:10.0.0.1",
    "[::1]",
  ])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "93.184.216.34"])
    assert.equal(isPrivateAddress(ip), false, ip);
});

test("track: the trend compares this week with last week only", () => {
  const root = dir();
  trackAdd(root, { date: "2026-01-05", surface: "claude", query: "q", found: "yes" });
  trackAdd(root, { date: "2026-11-25", surface: "claude", query: "q", found: "no" });
  const r = trackReport(root, { weeks: 52, today: "2026-11-29" });
  assert.equal(r.surfaces[0].trend, "new", "January is not last week");
  trackAdd(root, { date: "2026-11-18", surface: "claude", query: "q", found: "yes" });
  assert.equal(trackReport(root, { weeks: 52, today: "2026-11-29" }).surfaces[0].trend, "down");
  assert.equal(trackReport(root, { weeks: 52, today: "2026-12-09" }).surfaces[0].trend, "stale");
});

test("track: an impossible date is refused", () => {
  assert.throws(
    () => trackAdd(dir(), { surface: "google", query: "q", found: "no", date: "2026-02-31" }),
    /real date/,
  );
});

test("isPrivateHost catches IPv4 carried inside IPv6, as URL hostnames spell it", async () => {
  // new URL("http://[::ffff:169.254.169.254]/").hostname is "[::ffff:a9fe:a9fe]".
  assert.equal(new URL("http://[::ffff:169.254.169.254]/").hostname, "[::ffff:a9fe:a9fe]");
  for (const h of [
    "[::ffff:7f00:1]",
    "[::ffff:a9fe:a9fe]",
    "[::ffff:c0a8:1]",
    "[64:ff9b::7f00:1]",
    "[64:ff9b:1::1]",
    "[::7f00:1]",
    "[2002:a9fe:a9fe::1]",
    "[ff02::1]",
    "[fe80::1%eth0]",
    "[::]",
    "224.0.0.1",
    "198.18.0.1",
    "255.255.255.255",
  ])
    assert.equal(await isPrivateHost(h), true, h);
  for (const h of ["8.8.8.8", "[2606:4700::1111]", "[64:ff9b::808:808]", "[2002:808:808::1]"])
    assert.equal(await isPrivateHost(h), false, h);
});

// ── Five pillars ────────────────────────────────────────────────────────────

const PILLAR_IDS = ["seo", "aeo", "geo", "aio", "sxo"];

/** One page with no robots.txt, sitemap or llms.txt that trips every built-in check. */
const everyCheck = () =>
  site({
    "index.html":
      '<!doctype html><html><head><title></title><meta name="robots" content="noindex"></head><body>' +
      "<p>intro</p><article><p>no date here</p></article><h2>How long does it take?</h2><div>later</div>" +
      '<a href="tel:+97141234567">call</a>' +
      '<script type="application/ld+json">{"@type":"Organization","name":"Ex","telephone":"+97149999999"}</script>' +
      "</body></html>",
  });

test("pillars: one table names the five pillars and places every check in one", () => {
  assert.deepEqual(
    PILLARS.map((p) => p.id),
    PILLAR_IDS,
  );
  for (const p of PILLARS) assert.ok(p.name && p.means, p.id);
  for (const [check, pillar] of Object.entries(PILLAR_OF))
    assert.ok(PILLAR_IDS.includes(pillar), `${check} → ${pillar}`);
  const r = audit(readFolder(everyCheck()));
  assert.deepEqual(
    [...new Set(r.findings.map((f) => f.check))].sort(),
    Object.keys(PILLAR_OF).sort(),
    "the fixture reaches every check in the table",
  );
  for (const f of r.findings) assert.equal(f.pillar, PILLAR_OF[f.check], f.check);
});

test("pillarOf: a known check gives its pillar; an unknown one throws, never a default", () => {
  assert.equal(pillarOf("answers"), "aeo");
  assert.equal(pillarOf("llms.txt"), "aio");
  assert.throws(() => pillarOf("page speed"), /unknown check "page speed": add it to PILLAR_OF/);
  assert.throws(() => pillarOf("toString"), /unknown check/);
});

test("pillars: every check name the source passes to add() is in PILLAR_OF, and no other", () => {
  const src = readFileSync(join(here, "..", "src", "discover_audit.js"), "utf8");
  const used = new Set([...src.matchAll(/\badd\(\s*[^,]+?,\s*"([^"]+)"/g)].map((m) => m[1]));
  assert.ok(used.size >= 14, `found ${used.size} check names`);
  for (const check of used) assert.ok(Object.hasOwn(PILLAR_OF, check), `"${check}" has no pillar`);
  for (const check of Object.keys(PILLAR_OF))
    assert.ok(used.has(check), `PILLAR_OF lists "${check}", which no add() uses`);
});

test("pillars: all five counted, zeros for an empty pillar, and they sum to counts", () => {
  for (const r of [audit(readFolder(site(clean()))), audit(readFolder(everyCheck()))]) {
    assert.deepEqual(Object.keys(r.pillars), PILLAR_IDS);
    for (const level of ["error", "warn", "info"])
      assert.equal(
        PILLAR_IDS.reduce((n, id) => n + r.pillars[id][level], 0),
        r.counts[level],
        level,
      );
    assert.deepEqual(r.pillars.sxo, { error: 0, warn: 0, info: 0 });
    assert.deepEqual(r.extra, {});
  }
  const r = audit(readFolder(everyCheck()));
  assert.equal(r.pillars.seo.error, 2); // no <title>, and the home page is noindex
  assert.equal(r.pillars.aeo.info, 1);
});

/** A valid finding from an extra check, with fields overridden. */
const extraFinding = (o = {}) => ({
  level: "error",
  check: "LCP",
  pillar: "sxo",
  message: "largest contentful paint is 3.1 s at the 75th percentile",
  source: "https://web.dev/articles/vitals",
  where: ["/"],
  ...o,
});

test("extra: findings merged, sorted and counted; summary kept by name; run sees the site", () => {
  const s = readFolder(site(clean()));
  let seen = null;
  const r = audit(s, {
    extra: [
      {
        name: "speed",
        run: (x) => {
          seen = x;
          return {
            findings: [extraFinding(), extraFinding({ level: "info", where: [] })],
            summary: { lcpMs: 3100 },
          };
        },
      },
      { name: "quiet", run: () => ({ findings: [] }) },
    ],
  });
  assert.equal(seen, s);
  assert.deepEqual(r.findings[0], extraFinding());
  assert.equal(r.counts.error, 1);
  assert.deepEqual(r.pillars.sxo, { error: 1, warn: 0, info: 1 });
  assert.ok(!("where" in r.findings.find((f) => f.check === "LCP" && f.level === "info")));
  assert.deepEqual(r.extra, { speed: { lcpMs: 3100 }, quiet: null });
  // The fields every caller already reads are still there.
  for (const k of ["mode", "checked", "pages", "totalPages", "sitemapUrls", "crawlers", "counts"])
    assert.ok(k in r, k);
  // A name is only a key: "__proto__" is kept as data and never becomes the prototype.
  const odd = audit(s, { extra: [{ name: "__proto__", run: () => ({ findings: [] }) }] }).extra;
  assert.ok(Object.hasOwn(odd, "__proto__"));
  assert.equal(Object.getPrototypeOf(odd), Object.prototype);
});

test("extra: a malformed entry, result or finding is an error naming the check, never dropped", () => {
  const s = readFolder(site(clean()));
  const one =
    (run, name = "speed") =>
    () =>
      audit(s, { extra: [{ name, run }] });
  const bad = [
    [one(() => ({ findings: [extraFinding({ pillar: "seoo" })] })), /"speed": finding 0 pillar/],
    [one(() => ({ findings: [extraFinding({ level: "fatal" })] })), /finding 0 level must be/],
    [one(() => ({ findings: [extraFinding({ source: "" })] })), /source must be a non-empty/],
    [one(() => ({ findings: [extraFinding({ where: "/" })] })), /where must be an array/],
    [
      one(() => ({ findings: [extraFinding(), extraFinding({ fix: "x" })] })),
      /finding 1 has unknown field\(s\): fix/,
    ],
    [one(() => ({ findings: [null] })), /finding 0 is not an object/],
    [one(() => ({ findings: "none" })), /run must return \{findings/],
    [one(() => ({ findings: [], summary: [1] })), /summary must be an object/],
    [one(() => Promise.resolve({ findings: [] })), /synchronously/],
    [
      one(() => {
        throw new Error("kaput");
      }),
      /extra check "speed" failed: kaput/,
    ],
    [one(() => ({ findings: [] }), ""), /extra\[0\] needs a non-empty string name/],
    [() => audit(s, { extra: [{ name: "speed", run: "no" }] }), /run must be a function/],
    [() => audit(s, { extra: /** @type {any} */ ({ name: "speed" }) }), /extra must be an array/],
  ];
  for (const [call, re] of bad) assert.throws(call, re);
  const twice = { name: "dup", run: () => ({ findings: [] }) };
  assert.throws(() => audit(s, { extra: [twice, twice] }), /"dup" is given twice/);
});

test("content: llms.txt is ignored by Google; FAQ rich results are gone; Article claims are Google's", () => {
  const none = audit(readFolder(site({ "index.html": clean()["index.html"] })));
  const llms = checks(none, "llms.txt")[0];
  assert.match(llms.message, /a proposal \(llmstxt\.org\)/);
  assert.match(llms.message, /Google Search ignores llms\.txt/);
  assert.match(llms.message, /other AI engines read it is unverified/);
  assert.equal(
    llms.source,
    "https://developers.google.com/search/docs/fundamentals/ai-optimization-guide",
  );
  const files = clean();
  files["post.html"] = page({
    head: '<script type="application/ld+json">{"@graph":[{"@type":"Article","headline":"H"},{"@type":"FAQPage","mainEntity":[]}]}</script>',
  });
  const sd = checks(audit(readFolder(site(files))), "structured data");
  const faq = sd.find((f) => /^FAQPage/.test(f.message));
  assert.match(faq.message, /Google no longer shows FAQ rich results \(from May 7, 2026\)/);
  assert.doesNotMatch(faq.message, /eligible|earns?\b/);
  assert.equal(
    faq.source,
    "https://developers.google.com/search/docs/appearance/structured-data/faqpage",
  );
  const article = sd.find((f) => /^Article without/.test(f.message));
  assert.match(article.message, /Google recommends these properties/);
  assert.match(article.message, /not required for Google's AI features/);
  assert.doesNotMatch(article.message, /answer engines/);
});

test("cli: findings under one heading per pillar, in order, with counts", () => {
  const d = everyCheck();
  const out = spawnSync(process.execPath, [CLI, "discover-audit", "."], {
    encoding: "utf8",
    cwd: d,
  });
  assert.equal(out.status, 1, out.stderr); // the noindex home page is an error
  const heads = [...out.stdout.matchAll(/^ {2}(SEO|AEO|GEO|AIO|SXO) — .+$/gm)].map((m) => m[0]);
  assert.deepEqual(
    heads.map((h) => h.trim().slice(0, 3)),
    ["SEO", "AEO", "GEO", "AIO", "SXO"],
  );
  assert.match(heads[0], /found in search engines: 2 error, \d+ warning, \d+ note$/);
  // No built-in check covers SXO; the page checks the CLI always adds report the missing
  // viewport there (pillarReport's own test covers the empty-pillar line).
  assert.match(heads[4], /: 0 error, [1-9]\d* warning, \d+ note$/);
  // A finding prints under its own pillar: answers sits between the AEO and GEO headings.
  const at = (s) => out.stdout.indexOf(s);
  assert.ok(at("AEO —") < at("answers:") && at("answers:") < at("GEO —"));
  assert.ok(at("AIO —") < at("llms.txt:") && at("llms.txt:") < at("SXO —"));
  assert.ok(at("SXO —") < at("viewport:"), "the page check's finding prints under SXO");
  assert.match(out.stdout, /crawlers \(robots\.txt, for \/\):/);
  assert.match(out.stdout, /does not mean it will rank or be cited/);
});

test("pillarReport: five headings with counts, findings under their pillar, painted by role", () => {
  const many = Array.from({ length: 10 }, (_, i) => `/p${i}`);
  const r = audit(readFolder(site(clean())), {
    extra: [
      {
        name: "speed",
        run: () => ({ findings: [extraFinding({ level: "warn", where: many })] }),
      },
    ],
  });
  const paint = (text, role) => `<${role}>${text}</${role}>`;
  const lines = pillarReport(r, paint);
  const heads = lines.filter((l) => / — /.test(l));
  assert.deepEqual(
    heads.map((h) => h.trim().slice(0, 3)),
    ["SEO", "AEO", "GEO", "AIO", "SXO"],
  );
  assert.equal(
    heads[4],
    "  SXO — search experience (mobile, speed, conversions): 0 error, 1 warning, 0 note",
  );
  const sxo = lines.slice(lines.indexOf(heads[4]) + 1);
  assert.deepEqual(sxo, [
    `    <warn>!</warn> LCP: ${extraFinding().message}`,
    "<dim>        /p0, /p1, /p2, /p3, /p4, /p5, /p6, /p7 and 2 more</dim>",
    "<dim>        https://web.dev/articles/vitals</dim>",
  ]);
  // A pillar the built-in checks reach prints no "not covered" line, even when it is empty.
  assert.ok(!lines.some((l) => /no built-in check/.test(l)));
  // Without a paint function the lines are plain text.
  const plain = pillarReport(audit(readFolder(site(clean()))));
  assert.equal(plain.filter((l) => l === "    no built-in check covers this pillar").length, 1);
});

test("the discovery-visibility skill is written around the five pillars", () => {
  // A Windows checkout may turn LF into CRLF; the frontmatter and line checks expect LF.
  const md = readFileSync(
    join(here, "..", "global", "tools", "discovery-visibility", "SKILL.md"),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const fm = md.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
  assert.match(fm, /^name: discovery-visibility$/m);
  assert.match(fm, /^description: .{40,}$/m);
  assert.ok(md.split("\n").length < 500);
  for (const p of PILLARS) assert.match(md, new RegExp(`^## ${p.name}\\b`, "m"), p.name);
  assert.match(md, /LCP <= 2\.5 s/);
  assert.match(md, /INP <= 200 ms/);
  assert.match(md, /CLS <= 0\.1/);
  assert.match(md, /75th percentile/);
  // Prose wraps at any space, so the phrase may span lines.
  assert.match(md, /Google Search\s+ignores\s+llms\.txt/);
  assert.match(md, /discover-audit track/);
});

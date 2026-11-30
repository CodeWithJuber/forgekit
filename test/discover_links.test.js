// forge discover-audit link checks: click depth, orphans, broken links, generic anchors.
// Sites are built in memory; nothing here touches the network or the disk.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkFindings, MAX_CLICKS } from "../src/discover_links.js";

const a = (href, text = "page", rel = "") =>
  `<a href="${href}"${rel ? ` rel="${rel}"` : ""}>${text}</a>`;
const doc = (...links) => `<!doctype html><html><body>${links.join(" ")}</body></html>`;
/** A folder-mode site from `{ "/path": html }`, home first. */
const folder = (pages, extra = {}) => ({
  mode: "folder",
  robots: null,
  sitemaps: [],
  llms: null,
  pages: Object.entries(pages).map(([where, html]) => ({ where, html })),
  totalPages: Object.keys(pages).length,
  ...extra,
});
const checks = (r, check) => r.findings.filter((f) => f.check === check);

test("a chain deeper than the threshold is a depth warning", () => {
  // / -> /p1/ -> /p2/ -> /p3/ -> /p4/ -> /p5/: p4 is 4 clicks away, p5 is 5.
  const pages = { "/": doc(a("/p1/")) };
  for (let i = 1; i <= MAX_CLICKS + 2; i++)
    pages[`/p${i}/`] = i <= MAX_CLICKS + 1 ? doc(a(`/p${i + 1}/`)) : doc();
  const r = linkFindings(folder(pages));
  const [f] = checks(r, "link-depth");
  assert.equal(f.level, "warn");
  assert.equal(f.pillar, "seo");
  assert.deepEqual(f.where, ["/p4/ (4 clicks)", "/p5/ (5 clicks)"]);
  assert.equal(r.summary.maxDepth, 5);
});

test("a page exactly at the threshold is fine", () => {
  const r = linkFindings(
    folder({ "/": doc(a("/a")), "/a": doc(a("/b")), "/b": doc(a("/c")), "/c": doc() }),
  );
  assert.equal(r.summary.maxDepth, 3);
  assert.equal(checks(r, "link-depth").length, 0);
});

test("a page nobody links to is an orphan, even if it links out or to itself", () => {
  const r = linkFindings(
    folder({
      "/": doc(a("/a")),
      "/a": doc(),
      "/lonely": doc(a("/a"), a("/lonely")),
    }),
  );
  const [f] = checks(r, "link-orphan");
  assert.deepEqual(f.where, ["/lonely"]);
  assert.equal(r.summary.orphans, 1);
  assert.equal(r.summary.unreachable, 1);
});

test("orphans listed in a sitemap say so", () => {
  const r = linkFindings(
    folder(
      { "/": doc(), "/lonely": doc() },
      {
        sitemaps: [
          {
            where: "sitemap.xml",
            body: "<urlset><url><loc>https://x.test/lonely</loc></url></urlset>",
          },
        ],
      },
    ),
  );
  assert.match(checks(r, "link-orphan")[0].message, /1 of them listed in a sitemap/);
});

test("a page reached only through another unreachable page is unreachable, not an orphan", () => {
  const r = linkFindings(folder({ "/": doc(), "/x": doc(a("/y")), "/y": doc() }));
  assert.deepEqual(checks(r, "link-orphan")[0].where, ["/x"]);
  assert.deepEqual(checks(r, "link-unreachable")[0].where, ["/y"]);
});

test("nofollow links do not make a page reachable but still count as links", () => {
  const r = linkFindings(folder({ "/": doc(a("/a", "a", "nofollow noopener")), "/a": doc() }));
  assert.equal(r.summary.orphans, 1);
  assert.equal(r.summary.internalLinks, 1);
});

test("broken internal links are reported in folder mode", () => {
  const r = linkFindings(
    folder({ "/": doc(a("/gone"), a("/gone"), a("/a")), "/a": doc(a("/nope/")) }),
  );
  const [f] = checks(r, "link-broken");
  assert.equal(f.level, "warn");
  assert.equal(r.summary.broken, 3);
  assert.deepEqual(f.where, ["/", "/a"]);
});

test("x, x/, x/index.html and x.html all find their page", () => {
  const r = linkFindings(
    folder({
      "/": doc(a("/blog"), a("/blog/index.html"), a("/about"), a("/team/"), a("/team/index.html")),
      "/blog/": doc(),
      "/about.html": doc(),
      "/team/": doc(),
    }),
  );
  assert.equal(r.summary.broken, 0);
  assert.equal(r.summary.orphans, 0);
});

test("links to files that are not pages (pdf, css, images) are not called broken", () => {
  const r = linkFindings(folder({ "/": doc(a("/menu.pdf"), a("/s.css"), a("/logo.png")) }));
  assert.equal(r.summary.broken, 0);
});

test("url mode says nothing about unknown targets", () => {
  const r = linkFindings(
    folder(
      { "https://x.test/": doc(a("/not-read"), a("/a")), "https://x.test/a": doc() },
      { mode: "url" },
    ),
  );
  assert.equal(r.summary.broken, 0);
  assert.equal(checks(r, "link-broken").length, 0);
  assert.equal(r.summary.orphans, 0);
});

test("url mode: absolute same-host links are internal, other hosts and protocols are not", () => {
  const r = linkFindings(
    folder(
      {
        "https://x.test/": doc(
          a("https://x.test/a"),
          a("https://other.test/b"),
          a("//other.test/c"),
        ),
        "https://x.test/a": doc(),
        "https://x.test/b": doc(),
      },
      { mode: "url" },
    ),
  );
  assert.equal(r.summary.internalLinks, 1);
  assert.deepEqual(checks(r, "link-orphan")[0].where, ["https://x.test/b"]);
});

test("generic anchor text is counted per phrase and ignores punctuation and case", () => {
  const r = linkFindings(
    folder({
      "/": doc(
        a("/a", "Click here"),
        a("/a", "Read more &raquo;"),
        a("/a", "read more..."),
        a("/a", "Hosting plans"),
      ),
      "/a": doc(a("/", "<b>here</b>")),
    }),
  );
  const [f] = checks(r, "link-anchor-generic");
  assert.equal(f.level, "info");
  assert.match(f.message, /4 internal link/);
  assert.match(f.message, /"read more" x2/);
  assert.deepEqual(f.where, ["/", "/a"]);
});

test("external generic anchors and a link around only an image are not generic", () => {
  const r = linkFindings(
    folder({
      "/": doc(a("https://elsewhere.test/", "click here"), a("/a", '<img src="x.png" alt="">')),
      "/a": doc(),
    }),
  );
  assert.equal(checks(r, "link-anchor-generic").length, 0);
});

test("fragments, mailto, tel, javascript and query-only links are ignored", () => {
  const r = linkFindings(
    folder({
      "/": doc(
        a("#top"),
        a("mailto:a@b.test"),
        a("tel:+97141234567"),
        a("javascript:void(0)"),
        a("?page=2"),
        a(""),
      ),
    }),
  );
  assert.equal(r.summary.internalLinks, 0);
  assert.equal(r.summary.broken, 0);
});

test("query strings and fragments are stripped, and percent-escapes are decoded", () => {
  const r = linkFindings(
    folder({
      "/": doc(a("/a?utm=1#x"), a("/caf%C3%A9"), a("/bad%E0%A4%A")),
      "/a": doc(),
      "/café": doc(),
    }),
  );
  assert.equal(r.summary.orphans, 0);
  assert.equal(r.summary.broken, 1); // only the malformed escape: kept as written, no such page
});

test("relative links resolve against the page's own path", () => {
  const r = linkFindings(
    folder({
      "/": doc(a("docs/")),
      "/docs/": doc(a("guide.html"), a("../about.html"), a("./")),
      "/docs/guide.html": doc(a("../docs/")),
      "/about.html": doc(),
    }),
  );
  assert.equal(r.summary.broken, 0);
  assert.equal(r.summary.orphans, 0);
});

test("a ../ that leaves the site is ignored, not clamped to the root", () => {
  const r = linkFindings(folder({ "/": doc(a("../../a"), a("/b")), "/a": doc(), "/b": doc() }));
  assert.equal(r.summary.internalLinks, 1);
  assert.deepEqual(checks(r, "link-orphan")[0].where, ["/a"]);
});

test("a page linking to itself adds no inbound link and no depth", () => {
  const r = linkFindings(
    folder({ "/": doc(a("/"), a("/index.html"), a("/a")), "/a": doc(a("/a")) }),
  );
  assert.equal(r.summary.maxDepth, 1);
  assert.equal(r.summary.orphans, 0);
  assert.equal(r.summary.internalLinks, 4);
});

test("a site cut short by the page cap reports its checks as info with the reason", () => {
  const r = linkFindings(folder({ "/": doc(a("/gone")), "/lonely": doc() }, { totalPages: 90 }));
  for (const c of ["link-orphan", "link-broken"]) {
    assert.equal(checks(r, c)[0].level, "info");
    assert.match(checks(r, c)[0].message, /2 of 90 pages/);
  }
});

test("an empty site and a one-page site give an empty report", () => {
  assert.deepEqual(linkFindings(folder({})).summary, {
    pages: 0,
    internalLinks: 0,
    maxDepth: 0,
    unreachable: 0,
    orphans: 0,
    broken: 0,
  });
  const one = linkFindings(folder({ "/": doc() }));
  assert.deepEqual(one.findings, []);
  assert.equal(one.summary.pages, 1);
});

test("every finding has the shape discover-audit uses and a Google source", () => {
  const r = linkFindings(folder({ "/": doc(a("/x", "here"), a("/gone")), "/lonely": doc() }));
  assert.ok(r.findings.length >= 3);
  for (const f of r.findings) {
    assert.ok(["error", "warn", "info"].includes(f.level));
    assert.equal(f.pillar, "seo");
    assert.match(f.source, /^https:\/\/developers\.google\.com\//);
    assert.equal(typeof f.message, "string");
    assert.ok(Array.isArray(f.where));
  }
});

test("a slash link finds a url-mode page stored without the slash", () => {
  const r = linkFindings(
    folder({ "/": doc(a("/about/")), "/about": doc(a("/team/")), "/team": doc() }, { mode: "url" }),
  );
  assert.equal(r.summary.orphans, 0);
  assert.equal(r.summary.unreachable, 0);
  assert.equal(r.summary.maxDepth, 2);
});

test("a folder-mode href with a slash finds about.html", () => {
  const r = linkFindings(folder({ "/": doc(a("/about/")), "/about.html": doc() }));
  assert.equal(r.summary.broken, 0);
  assert.equal(r.summary.orphans, 0);
});

test("with an unknown site host, unclassified absolute links make the findings info", () => {
  const r = linkFindings(folder({ "/": doc(a("https://x.test/a")), "/a": doc() }));
  const [f] = checks(r, "link-orphan");
  assert.equal(f.level, "info");
  assert.match(f.message, /1 absolute link\(s\) could not be classified/);
});

test("www.host and host are the same site", () => {
  const r = linkFindings(
    folder(
      { "https://x.test/": doc(a("https://www.x.test/a")), "https://x.test/a": doc() },
      { mode: "url" },
    ),
  );
  assert.equal(r.summary.internalLinks, 1);
  assert.equal(r.summary.orphans, 0);
});

test("a folder without a root index reports that and skips depth and orphans", () => {
  const r = linkFindings(folder({ "/a": doc(a("/b")), "/b": doc(), "/c": doc() }));
  assert.deepEqual(
    r.findings.map((f) => f.check),
    ["link-home-missing"],
  );
  assert.equal(r.findings[0].level, "info");
  assert.equal(r.summary.orphans, 0);
  assert.equal(r.summary.maxDepth, 0);
});

test("sources match what they say", () => {
  const r = linkFindings(folder({ "/": doc(a("/gone")), "/x": doc(a("/y")), "/y": doc() }));
  assert.match(checks(r, "link-unreachable")[0].source, /seo-starter-guide$/);
  assert.match(checks(r, "link-broken")[0].message, /own check/);
});

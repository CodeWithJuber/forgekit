// Internal-link checks for `forge discover-audit`: click depth, orphan pages, broken internal
// links and generic anchor text. Pure: it works on the pages already read, never on the network
// or the file system.
import { attrs, readPage, scan } from "./discover_audit.js";

const SRC = {
  crawlable: "https://developers.google.com/search/docs/crawling-indexing/links-crawlable",
  starter: "https://developers.google.com/search/docs/fundamentals/seo-starter-guide",
};
// For findings no search-engine page documents (home page not found).
const OWN = "forgekit: own check, no search-engine source";

// Hand-set, not calibrated: no search engine documents a click-depth limit. The starter guide
// only says Google "primarily finds pages through links from other pages it already crawled",
// so a page that needs more clicks than a visitor will make is the one at risk. A page deeper
// than this many clicks from the home page gets a warning.
export const MAX_CLICKS = 3;

// Link texts that say nothing about the target. Google's links page names "Click here" and
// "Read more" as too generic; "here", "learn more" and "more" are the same kind of text.
const GENERIC = new Set(["click here", "here", "read more", "learn more", "more"]);

// A list of pages in a message or `where` stops here, so one bad site does not print 500 paths.
const LIST_MAX = 20;

/** Non-HTML files (images, PDFs, CSS) are not read, so a link to one cannot be called broken. */
const isHtmlish = (path) => {
  const last = path.slice(path.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  return dot < 0 || /^\.html?$/i.test(last.slice(dot));
};

/** Percent-decode; a malformed escape (`%E0%A4%A`) keeps the text as written rather than throwing. */
const decodePath = (s) => {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    if (e instanceof URIError) return s;
    throw e;
  }
};

/** A page's own path as a key: decoded, no query or fragment, `index.html` folded into its folder. */
function pageKey(where) {
  let p = String(where);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
    }
  }
  p = decodePath(p.replace(/[?#].*$/s, ""));
  if (!p.startsWith("/")) p = `/${p}`;
  return p.replace(/\/index\.html?$/i, "/");
}

/** The host of an absolute URL, or null. */
function hostOf(u) {
  try {
    // www.example.com and example.com are one site for link purposes (the usual redirect pair).
    return new URL(u).host.toLowerCase().replace(/^www\./, "");
  } catch (e) {
    if (e instanceof TypeError) return null;
    throw e;
  }
}

/**
 * The host this site is served from, so an absolute link to it counts as internal. Taken from the
 * first source that has one: an absolute page address, the home page's canonical link, a sitemap
 * address or the first sitemap entry. With none of these every absolute link is external.
 */
function siteHost(site) {
  const home = site.pages[0];
  const sources = [
    home?.where,
    home ? readPage(home.html).canonical : null,
    ...site.sitemaps.map((s) => s.where),
    ...site.sitemaps.map((s) => /<loc>\s*([^<\s]+)\s*<\/loc>/i.exec(s.body ?? "")?.[1]),
  ];
  for (const s of sources) {
    const h = s ? hostOf(String(s)) : null;
    if (h) return h;
  }
  return null;
}

/**
 * Where an href leads, as a decoded site path, or why it is not an internal page link:
 * `{ path }` for a page of this site, `{ skip: true }` for anything outside the check.
 * Relative hrefs resolve against the page's own path. A `../` that would climb above the site
 * root is skipped instead of being clamped to the root, because it points at no page of this site.
 */
function resolve(href, fromKey, host) {
  const h = String(href).trim();
  if (!h || h.startsWith("#")) return { skip: true }; // a fragment-only link stays on the page
  let rest = h;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(h);
  if (scheme || h.startsWith("//")) {
    // mailto:, tel:, javascript:, data: and the like are not pages; http(s) only if same host.
    if (scheme && !/^https?$/i.test(scheme[1])) return { skip: true };
    const abs = hostOf(h.startsWith("//") ? `https:${h}` : h);
    // With no known site host an absolute link cannot be told apart; the caller counts these.
    if (!host) return { skip: true, unclassified: true };
    if (abs !== host) return { skip: true };
    const m = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*(.*)$/is.exec(h);
    rest = m ? m[1] : "";
  }
  rest = rest.replace(/[?#].*$/s, "");
  if (!rest) {
    // "https://host" is the home page; a bare "?q=1" is the current page.
    return scheme || h.startsWith("//") ? { path: "/" } : { skip: true };
  }
  rest = decodePath(rest);
  const base = fromKey.endsWith("/") ? fromKey : fromKey.slice(0, fromKey.lastIndexOf("/") + 1);
  const joined = rest.startsWith("/") ? rest : base + rest;
  const out = [];
  const segs = joined.split("/");
  for (let i = 1; i < segs.length; i++) {
    const s = segs[i];
    if (s === "." || (s === "" && i < segs.length - 1)) continue;
    if (s === "..") {
      if (!out.length) return { skip: true };
      out.pop();
      if (i === segs.length - 1) out.push("");
      continue;
    }
    out.push(s);
  }
  const path = `/${out.join("/")}`;
  return { path: path.replace(/\/index\.html?$/i, "/") };
}

/** The keys a link target could be stored under: `x`, `x/` and `x.html` (`x/index.html` is `x/`). */
const candidates = (p) => {
  if (p === "/") return [p];
  // Symmetric: readUrl() keeps the raw URL path ("/about") while a nav link may say "/about/".
  if (p.endsWith("/")) return [p, p.slice(0, -1), `${p.slice(0, -1)}.html`];
  return [p, `${p}/`, `${p}.html`];
};

/** Anchor text lowercased with surrounding punctuation and arrows removed: "Read more »" is "read more". */
const normAnchor = (t) =>
  t
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/\s+/g, " ");

/** Every `<a href>` of a page: its href, whether it is nofollow, and its visible text. */
function anchors(html) {
  const { tags } = scan(html);
  const out = [];
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    if (t.name !== "a" || t.close) continue;
    const a = attrs(t.inside);
    if (a.href == null) continue;
    let end = html.length;
    for (let j = i + 1; j < tags.length; j++)
      if (tags[j].name === "a") {
        end = tags[j].start;
        break;
      }
    const inner = html.slice(t.end, end).replace(/<[^>]*>|&#?\w+;/g, " "); // entities (&raquo;, &nbsp;) are decoration, not words
    out.push({
      href: a.href,
      nofollow: (a.rel ?? "").toLowerCase().split(/\s+/).includes("nofollow"),
      text: normAnchor(inner),
    });
  }
  return out;
}

const list = (items) =>
  items.length > LIST_MAX
    ? [...items.slice(0, LIST_MAX), `and ${items.length - LIST_MAX} more`]
    : items;

/**
 * Link findings for a site read by readFolder or readUrl.
 * `nofollow` links are left out of the click-depth and orphan graph: Google says such links "will
 * generally not be followed", so they do not make a page reachable. They still count as
 * internal links, as broken-link candidates and for anchor text.
 * @param {{mode: string, sitemaps: {where: string, body: string}[], pages: {where: string, html: string}[], totalPages?: number}} site
 * @returns {{findings: {level: "error"|"warn"|"info", check: string, message: string, source: string, where?: string[], pillar: "seo"}[], summary: {pages: number, internalLinks: number, maxDepth: number, unreachable: number, orphans: number, broken: number}}}
 */
export function linkFindings(site) {
  const findings = [];
  const add = (level, check, message, source, where) =>
    findings.push({ level, check, message, source, ...(where ? { where } : {}), pillar: "seo" });

  // One node per distinct page; a second file that maps to the same address is an alias.
  const nodes = [];
  const byKey = new Map();
  for (const p of site.pages) {
    const key = pageKey(p.where);
    if (byKey.has(key)) continue;
    byKey.set(key, nodes.length);
    nodes.push({ where: p.where, key, html: p.html, out: new Set(), inbound: 0 });
  }
  const find = (path) => {
    for (const c of candidates(path)) if (byKey.has(c)) return byKey.get(c);
    return -1;
  };

  const host = siteHost(site);
  const generic = new Map(); // phrase -> count
  const genericPages = new Set();
  const brokenPages = new Set();
  const brokenExamples = [];
  let internalLinks = 0;
  let broken = 0;
  let unclassified = 0;
  // Only folder mode knows every file, so only there is an unknown target a broken link; and
  // only when every page was read (the cap in readFolder leaves some files unread).
  const truncated = (site.totalPages ?? nodes.length) > site.pages.length;
  const canJudgeTargets = site.mode === "folder";

  nodes.forEach((n, from) => {
    for (const a of anchors(n.html)) {
      const r = resolve(a.href, n.key, host);
      if (r.skip) {
        if (r.unclassified) unclassified++;
        continue;
      }
      internalLinks++;
      const to = find(r.path);
      if (to < 0) {
        if (canJudgeTargets && isHtmlish(r.path)) {
          broken++;
          brokenPages.add(n.where);
          if (brokenExamples.length < 3) brokenExamples.push(`${n.where} -> ${a.href}`);
        }
      } else if (to !== from && !a.nofollow) {
        n.out.add(to);
        nodes[to].inbound++;
      }
      if (GENERIC.has(a.text)) {
        generic.set(a.text, (generic.get(a.text) ?? 0) + 1);
        genericPages.add(n.where);
      }
    }
  });

  // The home page: the first page read in url mode (readUrl puts it first). A folder is sorted
  // with index.html first only when there is one; without it the first file is arbitrary, so
  // depth and orphans would be measured from the wrong page and are skipped.
  const home = site.mode === "folder" ? (byKey.get("/") ?? -1) : nodes.length ? 0 : -1;
  const noHome = nodes.length > 0 && home < 0;
  const depth = new Array(nodes.length).fill(-1);
  if (home >= 0) {
    depth[home] = 0;
    const queue = [home];
    for (let q = 0; q < queue.length; q++)
      for (const to of nodes[queue[q]].out)
        if (depth[to] < 0) {
          depth[to] = depth[queue[q]] + 1;
          queue.push(to);
        }
  }
  const maxDepth = Math.max(0, ...depth);
  const unreachable = noHome ? [] : nodes.filter((_, i) => depth[i] < 0);
  const orphans = noHome ? [] : nodes.filter((n, i) => i !== home && n.inbound === 0);
  const orphanSet = new Set(orphans);
  const mapped = new Set(
    site.sitemaps.flatMap((s) =>
      [...String(s.body ?? "").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => pageKey(m[1])),
    ),
  );
  const inSitemap = (n) => mapped.has(n.key);

  // When some pages were not read, a "missing" link may sit on a page we never saw, so these
  // checks are reported as information with the reason instead of as a warning.
  const cutShort = truncated
    ? ` Only ${site.pages.length} of ${site.totalPages} pages were read, so this may be wrong.`
    : "";
  // Likewise when the site's own host is unknown: absolute links to the site itself were taken
  // as external, so a page may look unlinked only because they were not followed.
  const blind =
    host === null && unclassified > 0
      ? ` ${unclassified} absolute link(s) could not be classified as internal or external because the site's host is unknown, so this may be wrong.`
      : "";
  const lvl = truncated || blind ? "info" : "warn";
  const why = cutShort + blind;
  const lvlBroken = truncated ? "info" : "warn";

  if (noHome)
    add(
      "info",
      "link-home-missing",
      "No home page (index.html at the folder root) was found, so click depth and orphan pages were not checked.",
      OWN,
    );

  const deep = nodes.filter((_, i) => depth[i] > MAX_CLICKS);
  if (deep.length)
    add(
      lvl,
      "link-depth",
      `${deep.length} page(s) are more than ${MAX_CLICKS} clicks from the home page (deepest: ${maxDepth}). Link them from a page nearer the top.${why}`,
      SRC.starter,
      list(deep.map((n) => `${n.where} (${depth[nodes.indexOf(n)]} clicks)`)),
    );

  if (orphans.length) {
    const listed = orphans.filter(inSitemap).length;
    add(
      lvl,
      "link-orphan",
      `${orphans.length} page(s) have no link from another page${listed ? `, ${listed} of them listed in a sitemap` : ""}. Google "primarily finds pages through links from other pages it already crawled".${why}`,
      SRC.starter,
      list(orphans.map((n) => n.where)),
    );
  }

  const cut = unreachable.filter((n) => !orphanSet.has(n));
  if (cut.length)
    add(
      lvl,
      "link-unreachable",
      `${cut.length} page(s) are linked only from pages that cannot be reached from the home page (or only through nofollow links).${why}`,
      SRC.starter,
      list(cut.map((n) => n.where)),
    );

  if (broken)
    add(
      lvlBroken,
      "link-broken",
      `${broken} internal link(s) on ${brokenPages.size} page(s) point to no page in the folder (for example ${brokenExamples.join("; ")}). This is this tool's own check; the cited page covers crawlable links, not broken ones.${cutShort}`,
      SRC.crawlable,
      list([...brokenPages]),
    );

  const genericTotal = [...generic.values()].reduce((a, b) => a + b, 0);
  if (genericTotal)
    add(
      "info",
      "link-anchor-generic",
      `${genericTotal} internal link(s) use generic anchor text (${[...generic].map(([t, c]) => `"${t}" x${c}`).join(", ")}). Describe the target page instead.`,
      SRC.crawlable,
      list([...genericPages]),
    );

  return {
    findings,
    summary: {
      pages: nodes.length,
      internalLinks,
      maxDepth,
      unreachable: unreachable.length,
      orphans: orphans.length,
      broken,
    },
  };
}

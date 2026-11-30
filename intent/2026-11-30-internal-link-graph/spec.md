# Spec: Internal link graph

## Requirements

- **FR-001**: `linkFindings(site)` in `src/discover_links.js` takes a site as returned by `readFolder()` or `readUrl()` and returns `{ findings, summary }`. Each finding is `{ level, check, message, source, where?, pillar: "seo" }`; `source` is a Google Search Central URL. `summary` is `{ pages, internalLinks, maxDepth, unreachable, orphans, broken }`. It reads no file and makes no request.
- **FR-002**: Click depth: a breadth-first walk from the home page (`pages[0]`) over internal `<a href>` links among the pages read. A page more than 3 clicks away gets one `link-depth` warning listing the pages and their depths. The 3 is hand-set (`MAX_CLICKS`), labelled so in the code.
- **FR-003**: Orphans and unreachable pages: a page other than the home page that no other page links to gets a `link-orphan` warning, and says how many of them a sitemap lists. In folder mode the home page is `/` (root index.html); with none, one `link-home-missing` info finding says so and the depth, orphan and unreachable checks are skipped, because the first file is not a home page. A page that is linked only from pages the home page cannot reach gets a `link-unreachable` warning. A page's link to itself does not count.
- **FR-004**: Broken links, folder mode only: an internal link that resolves to no page read (tried as `x`, `x/` and `x.html`; a link `x/` is tried as `x/`, `x` and `x.html`; `x/index.html` is `x/`) gets a `link-broken` warning with the number of links, the pages that hold them and up to 3 examples. A target with a non-HTML extension (pdf, css, png) is not judged, because only HTML files are read. In url mode a link to a page not read is not reported.
- **FR-005**: Generic anchor text: internal links whose text is "click here", "here", "read more", "learn more" or "more" (case, punctuation, arrows and entities ignored) give one `link-anchor-generic` info finding with the count per phrase. A link around only an image has no text and is not counted.
- **FR-006**: What is not a link to a page: external links, `mailto:`, `tel:`, `javascript:` and other schemes, fragment-only links, and a bare query (`?page=2`) are ignored. `rel="nofollow"` links count as internal links, as broken-link candidates and for anchor text, but are left out of the depth and orphan graph.
- **FR-007**: Resolving an href: a relative path against the page's own path, a `/` path against the site root, query and fragment removed, percent-escapes decoded (a malformed escape is kept as written), and a `../` that would leave the site root is ignored. In url mode only the site's own host is internal; absolute links to it are internal in both modes.
- **FR-008**: When the site host is unknown and absolute http(s) links were skipped as external, the depth, orphan and unreachable findings are `info` and the message gives how many links could not be classified. When the site was read only in part (`totalPages` greater than the pages given), the depth, orphan, unreachable and broken findings are `info`, not `warn`, and say how many pages were read, because the missing page may hold the link.

## Design

One module, `src/discover_links.js`, no change to any other file. It reuses `scan`, `attrs` and `readPage` from `src/discover_audit.js`: `scan` gives the tags and offsets, `attrs` the `href` and `rel`, `readPage` the home page's canonical link.

**Page identity.** Each page's `where` becomes a key: an absolute URL is cut to its path, query and fragment go, percent-escapes are decoded, and `index.html` folds into its folder (`/about/index.html` is `/about/`). `readFolder()` already gives `/about/` for `about/index.html`; `readUrl()` gives the URL path. Two pages with one key are one page. A link target is looked up as `x`, `x/`, `x.html`.

**The site's host** is taken from the first of: an absolute `where`, the home page's canonical link, a sitemap address, a sitemap entry. With none, every absolute link is external, so the module under-reports instead of calling an outside link internal.

**Graph.** One edge per distinct followed link between two different pages. Depth is the length of the shortest path from the home page. `unreachable` counts every page with no path from home, so it includes the orphans.

**Hand-set labels.** `MAX_CLICKS = 3` and the generic phrases are hand-set. No search engine documents a click-depth limit; the cited pages say links are how pages are found and name "Click here" and "Read more" as too generic.

## Sources read on 2026-11-30

- Links crawlable: https://developers.google.com/search/docs/crawling-indexing/links-crawlable. Google generally follows only `<a>` with an `href`; "Every page you care about should have a link from at least one other page on your site"; "Click here" and "Read more" are too generic. Used for anchor text. It does not cover broken links: `link-broken` is this tool's own check and its message says so.
- SEO starter guide: https://developers.google.com/search/docs/fundamentals/seo-starter-guide. Google "primarily finds pages through links from other pages it already crawled". Used for depth, orphans and unreachable pages. It does not mention click depth.
- Qualify outbound links: https://developers.google.com/search/docs/crawling-indexing/qualify-outbound-links. Links with these `rel` values "will generally not be followed", yet the pages "may still be crawled" through sitemaps or other sites. Used for the nofollow rule only (nofollow links are left out of the graph); no finding cites it.

## Areas of concern

- **`where` in the two readers.** In the current `src/discover_audit.js`, `readFolder()` gives `where` as a root path with a leading `/` (`/about/`), and `readUrl()` gives the URL path (`/about`), not an absolute URL. The module accepts a root path, a relative path or an absolute URL, so it works with either.
- **Not every link is seen.** Links added by JavaScript, `<base href>`, and links inside `<area>` or forms are not read. A page reached only through such links shows as an orphan.
- **Folder mode and files that are not pages.** A page generated at build time or served by a rewrite rule has no file, so a link to it is reported broken. The message says "in the folder".
- **Orphans and the page cap.** `readFolder()` stops at 50 pages and `readUrl()` at 20, so on a large site most findings are `info` (FR-008). The summary numbers are still computed on the pages read.
- **Hosts.** Same-host comparison ignores `http` against `https` and treats `www.host` and `host` as one site, so a site moving to HTTPS or behind the usual www redirect is not seen as all-external.

## Clarifications

- 2026-11-30: Q is a nofollow link internal → A yes for counts, broken links and anchor text; no for reachability, since Google says such links "will generally not be followed".
- 2026-11-30: Q does a sitemap entry make a page reachable → A no. A sitemap page is a read page already; the sitemap only adds a count to the orphan message.

### Added

- **`forge crawl <url>`, a polite best-first crawler** that returns each page's main content as Markdown with provenance. It has no runtime dependencies.
  - **robots.txt:** the most specific `User-agent` group applies (`forgekit-crawl`, else `*`). Within it, the longest matching `Allow`/`Disallow` rule decides, `Allow` wins a tie, and `*` and `$` wildcards work. A disallowed URL is never requested and is counted. Redirect targets are checked again. A 5xx robots.txt means disallow all; a 4xx means no rules.
  - **Politeness:** requests to one host are at least max(`Crawl-delay`, `--delay-ms`) apart, timed from the end of the previous response. The default gap is 1000 ms.
  - **Best-first frontier:** the next page is the link with the highest BM25 score of `--goal` against its anchor text (from every inbound link) and URL path, × 0.8^depth. Ties go in discovery order. Without a goal the crawl is breadth-first.
  - **Budgets:** `--max-pages` (default 50), `--max-depth` (default 3), 2 MB per page and a total time limit. The crawl stays on one origin unless `--external` is given.
  - **One fetch per URL:** before dedupe, URLs are normalized. The scheme and host are lower-cased; default ports, fragments, `utm_*`, `fbclid` and `gclid` are dropped; query parameters are sorted; duplicate slashes are collapsed. Redirects are followed by hand, at most 5.
  - **Main content by text density, not a CSS blocklist:** each block scores `textLen − 2·linkTextLen − 20`. The main region is the contiguous run of blocks with the largest sum, plus the heading above it. `confidence` is the share of the page's text that the region keeps. It produces Markdown headings, lists, code fences, quotes, tables, links, emphasis and images.
  - **Near-duplicates:** a page whose extracted text is within Hamming distance 3 of a kept page (64-bit SimHash over word 3-shingles) is marked `duplicateOf`, and its links are not followed.
  - **Provenance per page:** `url`, `finalUrl`, `fetchedAt`, `status`, `contentType`, `bytes`, the SHA-256 of the body bytes, `depth`, `priority`, `robots` and extraction `confidence`.
  - **Untrusted content:** page text is always labelled as untrusted data. Instruction-like spans are flagged with an excerpt: "ignore previous instructions", "you are now…", requests for the system prompt, "do not tell the user", and tool-call-shaped JSON.
  - **Sitemaps:** sitemaps listed in robots.txt and `/sitemap.xml` (urlset or sitemap index, up to 3 levels and 500 URLs) seed the frontier at depth 1.
  - **Output:** `--out <dir>` writes one `.md` file per page with a provenance front-matter block, plus `pages.jsonl`. `--json` prints the whole result.

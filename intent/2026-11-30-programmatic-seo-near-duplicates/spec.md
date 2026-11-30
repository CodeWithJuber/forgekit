# Spec: Near-duplicate pages for discover-audit

## Requirements

- **FR-001**: Page text. `pageBlocks(html)` reads one page with `scan()` from `src/discover_audit.js` and returns its visible text as blocks, in source order. Text inside `<body>` counts (the whole page when there is no `<body>` tag); text inside `script`, `style`, `noscript`, `template`, `svg` and `title` does not, and comments and `<!…>` declarations are removed. Block-level tags (`p`, `div`, `li`, `h1`–`h6`, `td`, `br`, `section`, `nav`, `footer` and the rest of the list in the code) end a block; inline tags (`a`, `span`, `strong`…) do not. Entities are decoded with `decodeEntities` from `src/crawl.js`, whitespace is collapsed, and a block without a letter or digit is dropped. A block is marked `chrome` when any of its text sits inside `nav`, `header`, `footer` or `aside`, or inside an element whose `role` is `navigation`, `banner`, `contentinfo`, `complementary` or `search`. A self-closing tag (`<svg/>`) opens nothing. The first `<link rel="canonical">` gives `canonical` (its `href`, or null). At most `MAX_TEXT_CHARS` (50,000, hand-set) characters of block text are read per page; `cut` says when the cap was reached.
- **FR-002**: Boilerplate. Among the n pages that have at least one block, a block (compared by its text, NFKC, lowercased, whitespace collapsed) is shared when it appears on at least max(`BOILERPLATE_MIN_PAGES`, ⌈`BOILERPLATE_SHARE` × n⌉) pages (3 and 0.8, hand-set); with fewer pages nothing is shared. Other blocks are the page's own. A shared block is dropped when it is marked `chrome`, sits before the page's first own block, or sits after its last own block; a shared block between two own blocks stays, because it is the page's template text, not the site's frame. A page with no own block keeps its shared blocks that are not `chrome`. `removeBoilerplate(blockLists, { share, minPages })` returns each page's kept text and the number of distinct shared blocks.
- **FR-003**: Shingles and exact similarity. A page's kept text becomes a set of word shingles with `shingles(text, SHINGLE_WORDS)` from `src/ledger.js` (4 words, hand-set; NFKC, lowercased, Unicode letters, digits and marks), cut to the first `MAX_SHINGLES` (2,000, hand-set) in reading order. `exactJaccard(a, b)` is |A ∩ B| / |A ∪ B| on the shingle strings, 0 when either set is empty. A page with no shingles is not compared and is counted as empty.
- **FR-004**: MinHash. Each compared page gets a signature of `bands × rows` 32-bit lanes. Lane i of a page is the minimum over its shingles of mix(hash(shingle) XOR seed_i), where hash is 32-bit FNV-1a followed by mix, mix is a 32-bit avalanche (a bijection, so each lane is a permutation of the hash space), and seed_i is the i-th draw of `mulberry32(seed)` from `src/mathcore/sample.js` scaled to 32 bits. The default seed is `DEFAULT_SEED` (20261130, hand-set).
- **FR-005**: Bands and rows. `lshParams(t, { lanes, maxMiss })` picks rows r and bands b = ⌊lanes / r⌋ for the similarity threshold t: among the choices whose miss chance at t, (1 − t^r)^b, is at most `LSH_MAX_MISS` (0.001, hand-set), the one with the highest S-curve threshold (1/b)^(1/r), ties to the larger r; with `LSH_LANES` = 128 (hand-set) and t = 0.8 that is b = 25, r = 5. When no choice meets `maxMiss`, the one with the smallest miss chance. `candidateProbability(s, b, r)` = 1 − (1 − s^r)^b.
- **FR-006**: Candidates without all pairs. `lshBuckets(signatures, { bands, rows })` puts pages into one bucket map per band, keyed by the band's exact lane values, and returns every bucket with two or more pages. Pages in one bucket are candidate pairs. `dupeFindings` walks each bucket's pairs, skips a pair whose pages are already in one group, a pair exempt by FR-007 and a pair already checked, checks the rest with `exactJaccard`, and joins a pair at or above the threshold with union-find. It stops a bucket once all its pages are in one group, and stops all checking after `MAX_CHECKS` (50,000, hand-set) exact checks. No list or set of all page pairs is built.
- **FR-007**: Canonicals. A page's canonical is resolved against its own address and compared by path (query and fragment removed, percent-decoded, `index.html`, `.html` and a trailing slash folded). It names page j when its path matches page j's, otherwise an address outside the pages read. A pair (A, B) is exempt when A's canonical names B, B's names A, or both name the same page or address. A canonical that names its own page counts as none. Within a bucket, pages are grouped by what their canonical names, and pairs inside one such group are skipped without being listed.
- **FR-008**: Findings (`check` "near-duplicates", `pillar` "seo"). One `warn` per group of two or more pages linked by pairs at or above `SIMILARITY` (0.8, hand-set): the message gives the page count, the lowest and highest similarity of the pairs that linked the group, the shingle size, what Google's canonicalization page and spam policies say, and the fixes (merge, give each page its own content, or a `rel="canonical"` to the original); `where` lists the first `LIST_MAX` (8) pages and the message says when more exist; the source is Google's canonicalization page. One `info` whenever at least one page was given: pages compared of pages given, pages without text, shared blocks removed and the share that defined them, pages whose canonical names another page, bands × rows and seed, exact checks made, and "only N of M pages were read" when the site has more pages than were read. One more `info` when a cap of FR-010 cut the input, naming each cap that did. A site with no pages gives no finding. Groups are ordered by size, then by first page.
- **FR-009**: Summary. `dupeFindings` returns `{ findings, summary }`; `summary` is `{ pages, repeated, compared, empty, sharedBlocks, sharedMin, canonicalized, threshold, shingleWords, bands, rows, seed, checks, pairs, groups, capped }`. `groups` is `[{ pages: string[], min, max }]` with every page of each group; `capped` is `{ pages, text, shingles, checks }` (pages dropped by the page cap, pages whose text or shingles were cut, and whether the check cap was hit). A `where` given twice is read once and counted in `repeated`.
- **FR-010**: Caps. `MAX_PAGES` (2,000), `MAX_TEXT_CHARS`, `MAX_SHINGLES` and `MAX_CHECKS` are exported and can be lowered or raised per call (`opts.maxPages`, `opts.maxTextChars`, `opts.maxShingles`, `opts.maxChecks`). Pages past the page cap are not read; the cut is reported (FR-008, FR-009).
- **FR-011**: Options and determinism. `opts.threshold` (default `SIMILARITY`) must be a number in (0, 1]; `opts.seed` a finite number; `opts.share` a number in (0, 1] and `opts.minPages` a whole number ≥ 2, else a `RangeError` or `TypeError` names the option. The same site, options and seed give the same result, byte for byte.
- **FR-012**: Hostile and large input. Empty, null and script-only pages, unclosed tags, a page `where` of `/__proto__`, block text `__proto__` and canonical `/__proto__` neither throw nor touch `Object.prototype` (all lookups are `Map`s). A 2,000-page site finishes in a few seconds, and its exact checks stay far below the n(n − 1)/2 pairs.
- **FR-013**: The result passes `audit()`'s extra-check contract: `audit(site, { extra: [{ name: "dupes", run: dupeFindings }] })` runs without error and carries the findings and the summary under `extra.dupes`.

## Design

**Files.** `src/discover_dupes.js` (feature layer) and `test/discover_dupes.test.js`. It imports
`scan`, `attrs` (`src/discover_audit.js`), `decodeEntities` (`src/crawl.js`), `shingles`
(`src/ledger.js`, engine layer) and `mulberry32` (`src/mathcore/sample.js`, core layer): all the
same layer or lower.

**Reuse, checked.** `src/discover_page.js` exports `pageFacts`, which counts words but returns no
text, so it cannot be reused; the block walk follows its pattern (one `scan()`, a hidden-element
counter). `src/crawl.js` exports `extractMain`, which keeps one page's densest run of blocks;
that is a single-page guess, while boilerplate here is decided across pages, as the brief asks.
`shingles` from `src/ledger.js` fits (text in, `Set` of n-word strings out) and is used.
`jaccard` from `src/ledger.js` does not fit: it compares two MinHash sketches (the share of
agreeing lanes), an estimate, while FR-003 needs the exact Jaccard of two shingle sets, so
`exactJaccard` is new. `mulberry32` gives the lane seeds.

**Sources, read on 2026-11-30.**

| Fact | Source | What it says |
| --- | --- | --- |
| Google groups very similar pages | https://developers.google.com/search/docs/crawling-indexing/canonicalization | "If Google finds multiple pages that seem to be the same or the primary content very similar, it clusters them together"; "Some duplicate content on a site is normal and it's not a violation of Google's spam policies." |
| Scaled content abuse | https://developers.google.com/search/docs/essentials/spam-policies#scaled-content | "when many pages are generated for the primary purpose of manipulating search rankings and not helping users" |
| Doorway abuse | https://developers.google.com/search/docs/essentials/spam-policies | examples include "Having multiple domain names or pages targeted at specific regions or cities that funnel users to one page" and "Creating substantially similar pages that are closer to search results than a clearly defined, browseable hierarchy" |
| Canonical as the fix | https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls | `rel="canonical"` is "A strong signal that the specified URL should become canonical"; Google decides duplicates "based on similarity of content" |
| MinHash agreement and banding | Leskovec, Rajaraman and Ullman, "Mining of Massive Datasets", ch. 3 "Finding Similar Items", §3.4.2–3.4.3 | the chance two signatures agree in one row is the Jaccard similarity s; a pair becomes a candidate with chance 1 − (1 − s^r)^b; "An approximation to the threshold is (1/b)^(1/r)"; "If avoidance of false negatives is important, you may wish to select b and r to produce a threshold lower than t" |

The book's site (www.mmds.org) and the chapter PDF on infolab.stanford.edu could not be loaded
on 2026-11-30 (a certificate mismatch and a refused HTTPS connection). §3.4.2–3.4.3 were read in
the Rajaraman–Ullman draft of the same book
(https://personal.utdallas.edu/~mxk055100/courses/cloud11f_files/large-scale-data-mining.pdf);
its table for b = 20, r = 5 (0.470 at s = 0.5, 0.9996 at s = 0.8) is checked by a test.

**The banding maths.** With b bands of r rows, two pages of Jaccard similarity s agree on one
band with chance s^r, miss a band with chance 1 − s^r, miss every band with chance
(1 − s^r)^b, and become a candidate with chance P(s) = 1 − (1 − s^r)^b. P rises steepest near
s* ≈ (1/b)^(1/r). Putting s* at the threshold t, as the brief's "(1/b)^(1/r) ≈ t" reads, loses
many true pairs: with 128 lanes, r = 10 and b = 12 give s* = 0.78 ≈ 0.8, but
P(0.8) = 1 − (1 − 0.8^10)^12 = 0.744, so about one pair in four at the threshold is never
checked. The book's own advice is to move s* below t when false negatives matter, and every
candidate is checked exactly anyway, so a lower s* costs only time. `lshParams` therefore
bounds the miss chance at t and then takes the highest s*:

| r | b = ⌊128 / r⌋ | miss at t = 0.8: (1 − 0.8^r)^b | s* = (1/b)^(1/r) |
| --- | --- | --- | --- |
| 4 | 32 | 4.7 × 10⁻⁸ | 0.420 |
| 5 | 25 | 4.9 × 10⁻⁵ | 0.525 |
| 6 | 21 | 1.7 × 10⁻³ (over 0.001) | 0.602 |
| 10 | 12 | 0.256 | 0.780 |

So t = 0.8 uses b = 25, r = 5 (125 lanes): a pair at exactly 0.8 is missed about once in
20,000; a pair at 0.5 becomes a candidate with chance 0.55, one at 0.3 with 0.06, one at 0.1
with under 0.001. For t = 0.9 the same rule gives b = 16, r = 8.

**Why 0.8 and 4-word shingles.** If a page of N words has a w-word name swapped k times, and the
places are more than n words apart, each place changes n + w − 1 of its n-word shingles. With
S = N − n + 1 shingles per page and c = k(n + w − 1) changed on each side,
J = (S − c) / (S + c). A 300-word page with a one-word city 5 times gives J = 277/317 = 0.87; a
500-word page with a two-word city 10 times gives J = 447/547 = 0.82. A threshold of 0.9 would
miss both, which are plain template copies; 0.8 catches them. Two pages with their own text
share few 4-word runs, so they sit far below 0.8. Both numbers are hand-set; 4 is the default
of `shingles()` already used across the repo.

**Pipeline.** Pages (deduplicated by `where`, cut to `MAX_PAGES`) → `pageBlocks` → block
frequency `Map` → `removeBoilerplate` → `shingles` → signatures → `lshBuckets` → per bucket:
group by canonical, walk cross-group pairs, union-find on exact checks → groups → findings.

## Areas of concern

- **Template text versus site frame.** Frequency alone cannot tell a site's navigation from a
  template body when template pages are 80 % or more of the pages read. The position rule
  (shared blocks between two own blocks stay) and the landmark rule keep template text in most
  layouts. A template whose only varying text is its first line loses the identical blocks
  after it on such a site, and its pages may then score below the threshold.
- **Small sites.** With fewer than 3 pages nothing is removed, so two short pages under a large
  shared header and footer can score as near-duplicates.
- **Thin pages.** A page with no text of its own keeps its shared non-landmark text, so two such
  pages (for example two pages that are nothing but a `div`-built menu and footer) are reported
  as near-duplicates. They are: their visible text is the same.
- **Sample, not site.** `discover-audit` reads 50 pages from a folder and 20 from a URL by
  default. A programmatic section of thousands of pages is judged on the pages read; the info
  line says how many of how many.
- **Canonical hosts.** Canonicals are matched by path only, so a cross-site canonical whose path
  equals a page read here is taken as naming that page.
- **Probabilistic recall.** A pair at the threshold is missed by LSH about once in 20,000 at the
  defaults; pairs above it less often. Reported similarities are exact; only discovery is
  probabilistic. Groups use single linkage, so two pages in one group can be less similar to
  each other than the threshold when a third page links them.
- **Caps.** Cut text or shingles change the similarity of long pages (the first 2,000 shingles
  decide); hitting `MAX_CHECKS` can leave a group split or missing. Each is reported.

## Clarifications

- 2026-11-30: Q which threshold → A 0.8, not the brief's example 0.9: the arithmetic above shows plain template copies of 300–500 words fall between 0.8 and 0.9.
- 2026-11-30: Q bands from (1/b)^(1/r) = t → A no: that loses a quarter of the pairs at t; the book's §3.4.3 advice (a lower threshold when false negatives matter) is followed, with the miss chance at t bounded.
- 2026-11-30: Q both canonicals naming the same third page → A exempt too: both pages declare one original, which is the documented fix.
- 2026-11-30: Q include the `<title>` → A no: titles are checked by audit()'s own title check, and the comparison is about body text.
- 2026-11-30: Q which source on the warning → A Google's canonicalization page, which says what happens to very similar pages; the spam policies are named in the message and cited in the spec, since near-duplicates alone are not a policy violation.

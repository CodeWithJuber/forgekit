---
title: Near-duplicate pages for discover-audit
source: idea
status: draft
date: 2026-11-30
---

# Near-duplicate pages for discover-audit

## Problem
Programmatic SEO makes many pages from one template with a few words swapped: "Plumbers in
Dubai", "Plumbers in Sharjah", "Plumbers in Ajman". `forge discover-audit` already flags pages
that share a `<title>` or a meta description, but not pages whose body text is nearly the same.
That is the case that matters:

- Google's canonicalization page (read 2026-11-30): "If Google finds multiple pages that seem to
  be the same or the primary content very similar, it clusters them together" and picks one to
  show. It also says "Some duplicate content on a site is normal and it's not a violation of
  Google's spam policies."
  (https://developers.google.com/search/docs/crawling-indexing/canonicalization)
- Google's spam policies (read 2026-11-30) define scaled content abuse as "when many pages are
  generated for the primary purpose of manipulating search rankings and not helping users", and
  list as doorway abuse "Having multiple domain names or pages targeted at specific regions or
  cities that funnel users to one page" and "Creating substantially similar pages that are
  closer to search results than a clearly defined, browseable hierarchy".
  (https://developers.google.com/search/docs/essentials/spam-policies#scaled-content)
- The documented fix for pages that are meant to be one is a `rel="canonical"` link, which
  Google calls "A strong signal that the specified URL should become canonical"
  (https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls, read
  2026-11-30).

A site owner needs to see which pages are near-copies of each other before Google groups them.

## Proposed outcome
`src/discover_dupes.js` exports `dupeFindings(site, opts)`, an extra check for
`audit(site, { extra })`. It compares the main text of every page read (shared navigation and
footer removed), finds near-duplicate pairs with MinHash and LSH banding (Leskovec, Rajaraman
and Ullman, "Mining of Massive Datasets", ch. 3), confirms each pair with exact Jaccard
similarity on word shingles, groups them with union-find, and gives one SEO warning per group
plus one note on how many pages were compared. A pair where one page's canonical points at the
other is not reported.

Measured by `test/discover_dupes.test.js`: 5 template pages that differ by a city name form one
group; different pages, shared navigation and footer alone, and canonicalised copies give no
warning; the same seed gives the same result; LSH candidates hold every pair a brute-force
comparison finds above the threshold; a 2,000-page site finishes in seconds.

## Affected users and systems
Site owners and agents who run `forge discover-audit`. Code: one new module and its test. No
existing file changes; the coordinator adds `{ name: "dupes", run: dupeFindings }` to
`src/discover_run.js` in a later change.

## Constraints
- Zero runtime dependencies. HTML is read with `scan` and `attrs` from `src/discover_audit.js`,
  entities with `decodeEntities` from `src/crawl.js`, shingles with `shingles` from
  `src/ledger.js`, seeds with `mulberry32` from `src/mathcore/sample.js`.
- Bounded work: capped pages, text and shingles per page, and exact checks; the full set of
  page pairs is never built. Every cap that cuts the input is reported.
- Deterministic: a seed fixes the result; no `Math.random`.
- Every threshold and cap is a named, exported, hand-set constant.
- Offline tests; no new empty `catch {}`, no `readJson`, no directory walker.

## Open questions
none

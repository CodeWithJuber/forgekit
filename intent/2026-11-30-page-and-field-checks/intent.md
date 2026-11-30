---
title: Page and field checks for discover-audit
source: idea
status: draft
date: 2026-11-30
---

# Page and field checks for discover-audit

## Problem
`forge discover-audit` (`src/discover_audit.js`) checks what search and answer engines read from
a site's own files: robots.txt per crawler, the sitemap, llms.txt, titles, descriptions,
canonicals, structured data and answer-ready headings. Every finding is SEO, AEO or GEO. It says
nothing about two other questions a site owner asks:

- **AIO (can a machine read the page at all?)** A single-page app that ships an empty
  `<div id="root"></div>` and a script shows a crawler that does not run JavaScript almost no
  text. Google's JavaScript SEO page says "not all bots can run JavaScript"
  (https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics).
  Data tables without header cells lose their meaning for any reader that is not looking at the
  layout (W3C WAI tables tutorial, https://www.w3.org/WAI/tutorials/tables/). Images without an
  `alt` attribute give Google nothing to read about the image
  (https://developers.google.com/search/docs/appearance/google-images).
- **SXO (is the page usable for the people search sends there?)** A page without a viewport meta
  tag is rendered at a desktop width on phones
  (https://web.dev/articles/responsive-web-design-basics); one with `user-scalable=no` blocks the
  zoom people with low vision need (MDN viewport page). And only field data says how fast real
  visitors find the page: the Chrome UX Report API gives the 75th percentile of LCP, INP and CLS
  for an origin or URL (https://developer.chrome.com/docs/crux/api).

## Proposed outcome
Two modules the coordinator plugs into `audit()` and the CLI later:

- `src/discover_page.js` exports `pageFindings(site)`, which reads the same `site` object that
  `readFolder()` and `readUrl()` return and gives `{ findings, summary }` for four checks: text
  before JavaScript (aio), data tables without header cells or caption (aio), images without
  `alt` (seo), and a missing or zoom-disabling viewport (sxo).
- `src/discover_crux.js` exports `cruxFindings({ target, formFactor, key, fetch })`, which asks
  the Chrome UX Report API for an origin or URL and rates p75 LCP, INP and CLS against the web.dev
  thresholds.

Measured by `test/discover_page.test.js` and `test/discover_crux.test.js`: each check fires on a
page that breaks it and stays quiet on one that does not, thresholds hold at their boundary, and
the API key appears in no result or error.

## Affected users and systems
Site owners and agents who run `forge discover-audit`. Code: two new modules and their tests. No
existing file changes; the coordinator wires the modules into `audit()` and the CLI in a later
change.

## Constraints
- Zero runtime dependencies; Node built-ins only. The HTML is read with the exported `scan` and
  `attrs` of `src/discover_audit.js`; no new parser.
- Each finding cites a primary source that was read on 2026-11-30, and says only what the
  source says. No claim about which AI crawlers run JavaScript.
- The Chrome UX Report key comes from the caller. It is sent only to
  `chromeuxreport.googleapis.com` over HTTPS, and never appears in a finding, summary, error or
  log.
- Tests run in memory: an injected `fetch`, never the network.
- No new empty `catch {}`, no new directory walker, no new `readJson` (`test/ratchet.test.js`).

## Open questions
none

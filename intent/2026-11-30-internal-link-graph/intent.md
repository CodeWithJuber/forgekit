---
title: Internal link graph
source: idea
status: draft
date: 2026-11-30
---

# Internal link graph

## Problem
`forge discover-audit` (`src/discover_audit.js`) checks robots.txt, the sitemap, structured data and
per-page content, but it never looks at how the pages link to each other. For search engines that is
how pages are found: Google's SEO starter guide says "the vast majority of the new pages Google
finds every day are through links" and "primarily finds pages through links from other pages it
already crawled". So a page nothing links to, a page buried many clicks from the home page, a link
that points at a missing file, and link text such as "click here" all cost visibility, and the audit
says nothing about them.

## Proposed outcome
A pure module, `src/discover_links.js`, exports `linkFindings(site)` and returns
`{ findings, summary }` for a site read by `readFolder()` or `readUrl()`. It reports deep pages,
orphan pages, broken internal links (folder mode only) and generic anchor text, each as a finding in
the shape `discover-audit` already uses. A separate change plugs it into `audit()`. Measured by
`test/discover_links.test.js`, which builds small sites in memory.

## Affected users and systems
Anyone who runs `forge discover-audit` on a folder or a URL. Code: `src/discover_links.js` and its
test only; the hook in `src/discover_audit.js` is another change.

## Constraints
- Zero runtime dependencies; Node built-ins only. Pure: no network, no file reads.
- Reuse `scan`, `attrs` and `readPage` helpers exported by `src/discover_audit.js`; no second HTML parser.
- Findings keep the shape `{ level, check, message, source, where?, pillar: "seo" }`.
- No empty `catch {}`.
- A hand-set threshold is labelled hand-set in the code.

## Open questions
none

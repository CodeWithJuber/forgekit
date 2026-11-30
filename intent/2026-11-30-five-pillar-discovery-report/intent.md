---
title: Five-pillar discovery report
source: idea
status: draft
date: 2026-11-30
---

# Five-pillar discovery report

## Problem
`forge discover-audit` (`src/discover_audit.js`) prints one flat list of findings sorted by
level. A site owner cannot see which kind of visibility a finding affects: being found in search
engines, being the answer, being cited or recommended by AI and other people, being readable by
AI systems, or the search experience itself. Other modules that want to add checks (for example
page speed or mobile) have no way in: `audit(site)` takes no options.

Two findings also say more than the sources support, checked on Google's own pages on 2026-11-30:

- The llms.txt note says it is cheap to add and may not change citations. Google's AI
  optimization guide says more: "You don't need to create new machine readable files, AI text
  files, markup, or Markdown to appear in Google Search", and Google Search ignores them
  (https://developers.google.com/search/docs/fundamentals/ai-optimization-guide).
- The Article note says answer engines use author and dates "to judge and cite" an article. Google
  lists them as recommended properties that help it show date information
  (https://developers.google.com/search/docs/appearance/structured-data/article), and the AI guide
  says structured data is not required for generative AI search. What other answer engines do is
  not documented.
- FAQ rich results are no longer shown in Google Search, from May 7, 2026
  (https://developers.google.com/search/docs/appearance/structured-data/faqpage). The FAQPage
  check must not suggest a Google rich result.

The `discovery-visibility` skill (`global/tools/discovery-visibility/SKILL.md`) is organised as a
loop, not by these five pillars, and repeats the llms.txt wording.

## Proposed outcome
Every finding carries a `pillar`: `seo`, `aeo`, `geo`, `aio` or `sxo`, taken from one exported
table keyed by check name. The result has `pillars` with error, warn and info counts for all
five. `audit(site, { extra })` runs extra checks given by other modules and merges their findings,
rejecting a malformed one with an error. The CLI prints findings under one heading per pillar
with that pillar's counts. The llms.txt, Article and FAQPage messages match Google's pages. The
skill is organised by pillar. Measured by `test/discover_audit.test.js`.

## Affected users and systems
People and agents who run `forge discover-audit` or read its `--json` output, and the modules
that will add checks through `extra`. Code: `src/discover_audit.js`, the discover-audit handler
in `src/cli/labs.js`, `test/discover_audit.test.js`, and
`global/tools/discovery-visibility/SKILL.md`.

## Constraints
- Zero runtime dependencies; Node built-ins only.
- The existing JSON fields (`mode`, `checked`, `pages`, `totalPages`, `sitemapUrls`, `crawlers`,
  `findings`, `counts`) and every existing check name stay as they are; `pillar`, `pillars` and
  `extra` are added.
- The `extra` contract is fixed, because other units build against it:
  `audit(site, { extra = [] } = {})`, each entry `{ name, run(site) → { findings, summary? } }`.
- No new CLI flag; the exit status rule (1 on any error-level finding) is unchanged.
- Brand strings come from `src/brand.js`.
- Every statement about a search engine cites that engine's own page; what is not documented is
  labelled unverified.

## Open questions
none

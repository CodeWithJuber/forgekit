---
title: Search metrics import
source: idea
status: draft
date: 2026-11-30
---

# Search metrics import

## Problem
`forge discover-audit` checks whether a site can be found and read, and `discover-audit track`
records by hand whether a query surfaces the site. Neither shows how many people actually
arrive. The numbers exist in Google Search Console, Bing Webmaster Tools and Google Analytics 4,
but reading them through an API needs a credential and a Google Cloud or Bing API key, which
this tool does not hold or ask for. A person can still export each report as a CSV file with
one click.

## Proposed outcome
A pure module, `src/discover_metrics.js`, that reads those CSV exports and reports the numbers:
totals, the top rows, and the change from a previous period's export of the same kind. No
network, no credential, no file write. Search Console and Bing rows count toward the SEO pillar
(clicks, impressions, click-through rate, average position); GA4 landing pages count toward the
SXO pillar (sessions, key events, revenue per landing page when the export has them). Measured
by `test/discover_metrics.test.js`, which parses inline CSV for every supported kind and checks
the totals and the deltas.

## Affected users and systems
People who run `forge discover-audit` and want numbers next to the audit. Code: the new module
and its test. The CLI subcommand that calls the module is added separately by the coordinator.

## Constraints
- Zero runtime dependencies; Node built-ins only.
- No API calls and no credentials: the input is a file the person exported.
- English column headers only (see the limit in the spec).
- The kind of a file is detected from its header row by exact column names, never guessed from
  the file name.
- Tests use inline CSV strings, `example.com` and invented numbers; no fixture files, no
  customer data, no network.

## Open questions
none

### Added

- **`forge discover-audit` reports under five pillars.** Every finding is grouped under SEO
  (found in search engines), AEO (being the answer), GEO (cited or recommended by AI and by
  people), AIO (machine-readable for AI systems) or SXO (the search experience), each with its
  error, warning and note counts. `--json` adds `pillars` and a `pillar` on every finding.
- **Internal links.** Pages more than 3 clicks from the home page (a hand-set limit), pages no
  other page links to, links to files the site folder does not have, and generic anchor text.
- **Page markup.** A page whose text needs JavaScript, data tables without header cells or a
  caption, images without alt text, and a missing or zoom-blocking viewport.
- **Field data with `--crux`.** p75 LCP, INP and CLS for the site's public origin from the Chrome
  UX Report API, rated against web.dev's thresholds, optionally for one device type with
  `--form-factor`. It needs `CRUX_API_KEY`; the key goes only to `chromeuxreport.googleapis.com`
  and never appears in any output.
- **`forge discover-audit metrics <export.csv> [--previous <export.csv>]`** reads a Search
  Console (pages or queries), Bing Webmaster Tools or GA4 landing-page CSV export and compares
  two periods. No API is called and no credential is stored. The vendors do not publish the
  export column names, so the module accepts the names those exports commonly carry and refuses
  any other file, listing the headers it expected.

### Changed

- The `discovery-visibility` skill is rewritten around the five pillars, with what the audit
  checks and what a person has to do for each.
- The llms.txt note now says what Google's AI optimization guide says: such files are not
  needed and Google Search ignores them. Whether other AI engines read llms.txt is unverified.
- The FAQPage finding no longer suggests a Google rich result: Google stopped showing FAQ rich
  results on May 7, 2026. The markup is still checked.

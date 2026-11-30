# Spec: Page and field checks for discover-audit

## Requirements

- **FR-001**: Text before JavaScript (pillar aio, level warn). A page is flagged when its HTML has an empty app root (an element whose `id` is `root`, `app`, `__next`, `__nuxt` or `___gatsby` with only whitespace inside), at least 1 JavaScript `<script>` tag (no `type`, `module`, or a JavaScript MIME type), and fewer than 50 words of text in `<body>` outside `script`, `style`, `noscript` and `template`. The finding names each page with its word count and says only: a crawler that does not run JavaScript sees only that text. A page with 50 words or more, no empty app root, or no JavaScript script is not flagged. The 50-word threshold is hand-set.
- **FR-002**: Data tables (pillar aio, level info). A `<table>` without `role="presentation"` or `role="none"` that has at least 2 rows and at least 2 cells in one row is a data table. A data table with no `<th>` cell gives one finding; a data table with no `<caption>` gives another. Tables nested in a table are counted on their own. A layout table (role presentation or none, or under 2 rows or 2 columns) gives no finding.
- **FR-003**: Images (pillar seo, level warn). An `<img>` with no `alt` attribute is flagged, with the count per page. `alt=""` is the HTML mark of a decorative image and is not flagged.
- **FR-004**: Viewport (pillar sxo, level warn). A page with no `<meta name="viewport">` gives one finding. A page whose viewport `content` has `user-scalable=no` or `maximum-scale` < 2 gives another (the 2 comes from MDN: WCAG requires at least 2× scaling).
- **FR-005**: `pageFindings(site)` takes the object `readFolder()` and `readUrl()` return and returns `{ findings, summary }`. Each finding is `{ level, check, message, source, where?, pillar }` with `level` in error, warn, info and `pillar` in seo, aeo, geo, aio, sxo; `where` lists the pages. `summary` is exactly `{ pages, jsOnly, tablesWithoutHeaders, imagesWithoutAlt, noViewport }`: pages read, pages flagged by FR-001, data tables without `<th>`, images without `alt`, pages without a viewport meta tag. A site with 0 pages gives 0 findings.
- **FR-006**: `cruxFindings({ target, formFactor, key, fetch })` sends one POST to `https://chromeuxreport.googleapis.com/v1/records:queryRecord` with the key in the `key` query parameter and a JSON body of `origin` (a target whose path is `/` with no query) or `url` (any other target), `formFactor` when given (`PHONE`, `DESKTOP` or `TABLET`), and `metrics` = `largest_contentful_paint`, `interaction_to_next_paint`, `cumulative_layout_shift`. It returns `{ findings, summary }`.
- **FR-007**: Each metric's `percentiles.p75` is rated good at or below 2500 ms (LCP), 200 ms (INP) or 0.1 (CLS); poor above 4000 ms, 500 ms or 0.25; needs improvement in between. A metric that is not good gives a warn finding (pillar sxo) that names the value, the band and both thresholds. A metric missing from the record gives an info finding. The summary carries each metric's p75 and rating and the collection period.
- **FR-008**: The API's documented no-data answer (HTTP 404 with `error.status` `NOT_FOUND`) gives 1 info finding and `summary.status` `"no data"`, not an error.
- **FR-009**: Any other HTTP status gives 1 error finding that names the HTTP status and the API's `error.status` word; a network failure gives 1 error finding that names the error's name or code; no answer within `timeoutMs` (default 10000 ms, through an AbortController and a timer that keeps the process alive until it fires; `AbortSignal.timeout` was replaced because its unref'd timer let a stalled request end the process on Node 22) gives 1 error finding that names the timeout. A body that is not JSON or has no `record` gives 1 error finding.
- **FR-010**: The key appears in no finding, summary, thrown error or log line, in every path of FR-006 to FR-009 and FR-011 (a test checks `JSON.stringify` of each result and each error, and the error's message and stack). The key is sent only to `https://chromeuxreport.googleapis.com`: an `endpoint` with any other host or protocol is refused before `fetch` is called, and redirects are not followed (`redirect: "error"`).
- **FR-011**: Bad input is refused with an error before any request: no key, a target that is not an `http:` or `https:` URL, a target on `localhost`, a host without a dot, or a private IP address, and a form factor other than `PHONE`, `DESKTOP` or `TABLET` (any case).

## Design

**Files.** `src/discover_page.js` (page checks) and `src/discover_crux.js` (field data). Both are
in the feature layer and import only `src/discover_audit.js` (`scan`, `attrs`,
`isPrivateAddress`). Neither changes an existing file.

**Sources, read on 2026-11-30.**

| Check | Source | What it says |
| --- | --- | --- |
| Text before JavaScript | https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics | server-side or pre-rendering helps users and crawlers, and "not all bots can run JavaScript"; in the app shell model "the initial HTML does not contain the actual content" |
| Tables | https://www.w3.org/WAI/tutorials/tables/ | "Header cells must be marked up with `<th>`, and data cells with `<td>` to make tables accessible"; "A caption identifies the overall topic of a table and is useful in most situations"; the guidance "does not apply to tables used for layout" |
| Images | https://developers.google.com/search/docs/appearance/google-images | "Google uses alt text along with computer vision algorithms and the contents of the page" to understand an image; alt text also helps people who cannot see images |
| Decorative images | https://www.w3.org/WAI/tutorials/images/decorative/ | a decorative image gets a null `alt=""` so assistive technology ignores it |
| No viewport | https://web.dev/articles/responsive-web-design-basics | without it, mobile browsers render the page at a desktop width, usually about 980px |
| Zoom disabled | https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport | `user-scalable=no` stops people with low vision from zooming; "WCAG requires a minimum of 2× scaling" |
| CrUX API | https://developer.chrome.com/docs/crux/api and https://developer.chrome.com/docs/crux/guides/crux-api | the endpoint, the `key` query parameter, the body (`origin` or `url`, `formFactor`, `metrics`), `record.metrics.<name>.percentiles.p75` (integer, or a string for CLS), `collectionPeriod`, and the no-data answer `{"error":{"code":404,"message":"chrome ux report data not found","status":"NOT_FOUND"}}`; 150 queries per minute per Google Cloud project |
| Good thresholds | https://web.dev/articles/vitals | LCP within 2.5 s, INP 200 ms or less, CLS 0.1 or less, at the 75th percentile |
| Poor thresholds | https://web.dev/articles/lcp, https://web.dev/articles/inp, https://web.dev/articles/cls | poor is over 4.0 s, over 500 ms, over 0.25 |

**Page checks.** One `scan()` per page gives its tags in order with offsets. The word count takes
the source text between consecutive tags inside `<body>` (the whole page when there is no
`<body>` tag), skips text while inside `script`, `style`, `noscript` or `template`, removes
comments and entities, and counts whitespace-separated tokens that hold a letter or a digit. An
app root is empty when the tag after its open tag is its own close tag and only whitespace lies
between. Tables are read with a stack, so a nested table's rows and cells count for the inner
table only. Findings are grouped per check, with the pages in `where` (`"/ (3 words)"`,
`"/blog (2)"`), as `audit()` does, and sorted error, warn, info.

**Field data.** The endpoint URL is built from `endpoint` (default the documented one), checked
for `https:` and the host `chromeuxreport.googleapis.com`, and only then gets the key. `fetch`
is called with `method: "POST"`, `redirect: "error"`, `signal` from an AbortController aborted by a cleared-on-settle `setTimeout(timeoutMs)`
and a JSON body that holds no key. The answer is read with `text()` and parsed. No message
built from a failure includes the request URL, the server's free-text message or an exception's
message; only the HTTP status, the API's upper-case `error.status` word, and an error's name or
upper-case code. As a last guard, every string in the result passes through a function that
replaces the key with `[key]`. `collectionPeriod` is read from `firstDate` and `lastDate` (the
JSON examples), falling back to `endDate` (the prose).

**Summary of field data.** `{ target, scope: "origin"|"url", formFactor, status: "ok"|"no data"|"failed", metrics: { lcp, inp, cls }, period }`, each metric `{ p75, rating }` or `null`.

## Areas of concern

- **Heuristics, stated.** The app root ids, the 50-word threshold, and "2 rows and 2 cells" for a data table are hand-set. A server-rendered Next.js page fills `__next`, so it is not flagged; a client-only app with another root id is missed. The word count splits on whitespace, so text in scripts written without spaces (Chinese, Japanese, Thai) counts as few words.
- **What the JavaScript finding may say.** It states the fact (N words before JavaScript runs) and Google's general statement. It names no AI crawler, because no vendor page read for this change says which of them run JavaScript.
- **The key in the query string.** The CrUX docs pass the key as `key=`. The URL with the key is built after the host check, used once for `fetch`, and never returned, thrown or logged; redirects are refused so the request never lands on another host.
- **Rate limit.** 150 queries per minute per Google Cloud project, and no paid increase. The module sends 1 query per call; the caller decides how many targets to ask for.
- **Docs disagree on one field.** The CrUX API page's prose names `endDate`, its JSON example `lastDate`; the module reads `lastDate` first.
- **Private targets.** CrUX holds only public data; a local or private host is refused, so internal host names are not sent to Google.

## Clarifications

- 2026-11-30: Q are thresholds "good / not good" or three bands → A three bands, because the web.dev metric pages (LCP, INP, CLS) state the poor thresholds in their text or figure captions, which were read for this change.
- 2026-11-30: Q is a needs-improvement metric a warning → A yes; a metric passes only when its p75 is within the good threshold (web.dev vitals page), so both other bands are warnings, and the message names the band.
- 2026-11-30: Q what does `noViewport` count → A pages with no viewport meta tag only; pages whose viewport disables zoom are listed in their own finding.
- 2026-11-30: Q thrown error or error finding → A input errors (FR-011, wrong host) throw before any request; network and HTTP failures return an error finding, so an audit carries on.

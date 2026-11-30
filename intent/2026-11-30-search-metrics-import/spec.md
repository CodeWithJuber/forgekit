# Spec: Search metrics import

## Requirements

- **FR-001**: `parseCsv(text)` reads RFC 4180 CSV into an array of rows of strings: quoted fields, a doubled quote inside a quoted field, commas and line breaks inside quotes, CRLF or LF line ends, and a leading byte-order mark. Blank lines are dropped. An unterminated quote throws an error that names the line it opened on.
- **FR-002**: `readExport(text)` skips the leading `#` comment lines (GA4 writes them before the header), finds the header row, detects the kind from exact column names, and returns `{ kind, keyName, comments, rows }` where `kind` is `gsc-queries`, `gsc-pages`, `bing` or `ga4-landing`. Numbers are parsed: `12.5%` becomes `0.125`, `1,234` becomes `1234`, an empty cell becomes `0`. A cell that is none of these throws an error that names the line and column.
- **FR-003**: A file whose header matches no kind throws an error that lists the headers it saw and the headers expected for each kind. A header that matches two kinds is never accepted silently: the kind rules below are exclusive.
- **FR-004**: `compareExports(current, previous?)` returns `{ kind, pillar, totals, changes, top, note }`. `previous` must be the same kind as `current`, else it throws an error naming both kinds. `totals` holds the sums for the current period, the sums for the previous period (or `null`) and their differences. `changes` lists every key in either period with `{ key, metric, before, after, delta }` for the kind's main metric, largest absolute change first; a key missing from one period counts as `0` there. `top` holds the five rows with the most of the main metric in the current period. A repeated key within one export throws, so no row is silently dropped.
- **FR-005**: Search Console and Bing exports report the SEO pillar with clicks, impressions, CTR (clicks divided by impressions, not an average of row CTRs) and average position (weighted by impressions). The report says that a lower position is better, so a negative position delta is an improvement. GA4 landing-page exports report the SXO pillar with sessions and, when the export has the columns, key events (or conversions) and total revenue, plus revenue per session.
- **FR-006**: `renderMetrics(report)` returns an array of plain text lines in the style of the `discover-audit` output (two-space indent, no colour codes), showing the totals, the change against the previous period, the top rows and the largest movers.
- **FR-007**: `readExportFile(path)` is the only function that touches the file system. It reads the file as UTF-8 and calls `readExport`; a missing or unreadable file throws an error that names the path.

## Design

Everything is in `src/discover_metrics.js`; the functions above are pure except `readExportFile`.

**Kinds and headers.** The first cell of the header is the key column; the other cells must contain the listed names exactly (case and spacing as written):

| kind | key column (any one of) | required metric columns | optional |
|---|---|---|---|
| `gsc-queries` | `Top queries`, `Query` | `Clicks`, `Impressions`, `CTR`, `Position` | |
| `gsc-pages` | `Top pages`, `Page` | `Clicks`, `Impressions`, `CTR`, `Position` | |
| `bing` | `Query`, `Page` | `Clicks`, `Impressions`, `CTR`, `Avg Impression Position` | `Avg Click Position` |
| `ga4-landing` | `Landing page`, `Landing page + query string`, `Landing page + query string and other` | `Sessions` | `Key events`, `Conversions`, `Total revenue`, `Engaged sessions` |

Detection order removes the overlap: a header with `Avg Impression Position` is `bing`; a header with `Position` and a key column of `Top queries` or `Query` is `gsc-queries`; with `Top pages` or `Page`, `gsc-pages`; a header with `Sessions` and a landing-page key column is `ga4-landing`. A header that has the right key column but lacks a required column is reported as unknown, with the missing names listed.

**What the sources document.** Checked on 2026-11-30:

- Search Console: the help pages on the Performance report (https://support.google.com/webmasters/answer/7576553 and https://support.google.com/webmasters/answer/7042828) name the metrics Clicks, Impressions, CTR and Average position, define CTR as clicks divided by impressions and position as 1 = topmost, and say values shown as `~` or `-` export as zeros. They do not publish the column names of the exported files or say how the table tabs are named. The names `Top queries`, `Top pages`, `Clicks`, `Impressions`, `CTR`, `Position` and the percent-string CTR are what Search Console's Queries and Pages exports are commonly seen to contain; they are not confirmed by the official help pages, so the `Query`/`Page` variants are accepted too.
- Bing Webmaster Tools: the Microsoft Learn Webmaster API pages (https://learn.microsoft.com/en-us/bingwebmaster/getting-started) cover the API only and the help page for the Search Performance export could not be fetched. Bing does not document the export columns where this was checked, so only the columns listed above are supported, and they are marked as unconfirmed. A Bing file with other headers is rejected with the expected-headers error rather than guessed.
- GA4: the Analytics Help pages that were fetched cover BigQuery export and a legacy Universal Analytics article, not the CSV download, so the `#` comment lines before the header, and the column names `Landing page + query string`, `Sessions`, `Key events` and `Total revenue`, are taken from what GA4 CSV downloads contain in practice, not from a documentation page. Comment lines are skipped and kept in `comments` (the report period is usually there).

Because the column names are not all documented, a mismatch error lists the expected headers so the person can see what is wanted, and the module header says which names are unconfirmed.

**Number parsing.** Leading and trailing spaces are trimmed. A trailing `%` divides by 100. Thousands separators are commas, the decimal point is a full stop. An empty cell is `0`. Anything else (`n/a`, `1.234,5`) throws.

**Main metric.** `clicks` for SEO kinds; `key events` when the GA4 export has `Key events` or `Conversions`, else `sessions`.

**Rendering.** One line per fact, e.g. `  clicks 1,200 (+150, +14.3%)`, position shown with one decimal and the note "lower is better".

## Areas of concern

- **Stated limit: English headers only.** Search Console and GA4 localise the export headers; a file in another language is rejected with the expected-headers error.
- **Decimal comma.** A file with `1.234,5` style numbers is rejected, not misread.
- **Unconfirmed names.** The Bing columns, and the GA4 and Search Console names listed above, are not on an official page that was reachable. If an export changes its names, the file is rejected, never read as the wrong kind.
- **Totals rows.** An export that includes a total row would be counted as a page; none of the three tools is documented to add one, so no special case is made.
- **Period alignment.** The module does not check that the two files cover periods of equal length; the comment lines are returned so a caller can show them.
- **Row CTR and position.** Totals recompute CTR and position from the rows, so a Search Console export capped at 1,000 rows gives totals for those rows only; the report says "rows read".

## Clarifications

- 2026-11-30: Q do we call any API → A no. Input is a file the person exports; no credential is read or stored.
- 2026-11-30: Q Bing columns undocumented → A support only the confirmed-by-practice set listed above and say it is unconfirmed; unknown headers are an error that lists what is expected.

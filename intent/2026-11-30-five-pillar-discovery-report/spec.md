# Spec: Five-pillar discovery report

## Requirements

- **FR-001**: `src/discover_audit.js` exports `PILLARS`, the five pillar ids in report order (`seo`, `aeo`, `geo`, `aio`, `sxo`) with a one-line meaning each, and `PILLAR_OF`, one table that maps each of the 14 check names `audit()` emits to one pillar. Every finding `audit()` returns has a `pillar` field.
- **FR-002**: `pillarOf(check)` returns the pillar of a check name and throws for a name `PILLAR_OF` does not list, so a new check never falls into a pillar by default. A test reads every check name passed to `add(...)` in `src/discover_audit.js` and fails when one is missing from `PILLAR_OF`, or when `PILLAR_OF` lists a name no `add(...)` uses.
- **FR-003**: The result has `pillars`, an object with all five pillar ids as keys, each `{error, warn, info}`; a pillar with no finding has zeros. Summed over the five pillars, each level equals `counts`.
- **FR-004**: `audit(site, { extra = [] } = {})` runs each entry `{ name, run }` in order with `run(site)`. Its result must be `{ findings, summary? }`: `findings` an array of findings shaped `{ level: "error"|"warn"|"info", check, message, source, where?, pillar }` (`check`, `message` and `source` non-empty strings, `where` an array of strings, `pillar` one of the five ids, no other keys), `summary` an object when present. A malformed entry, result or finding throws an `Error` that names the entry and the finding's index; nothing is dropped. A `run` that throws is rethrown with the entry's name. Valid findings join the built-in ones, sorted by level, and are counted in `counts` and `pillars`. `extra` in the result maps each entry's name to its `summary` (`null` when it gave none); with no entries it is `{}`. Two entries with one name are an error.
- **FR-005**: The CLI handler prints the crawler table, then one heading per pillar in `PILLARS` order with that pillar's error, warning and note counts and its findings under it, then the closing line as before. A pillar with no finding prints its heading with zero counts. The lines come from `pillarReport(result, paint)` in `src/discover_audit.js`, so `src/cli/labs.js`, the longest file under `src/` that `test/ratchet.test.js` caps at 2723 lines, does not grow. No flag is added; `--json` prints the result object.
- **FR-006**: The llms.txt note keeps "a proposal (llmstxt.org)", says Google Search ignores llms.txt and other AI text files, citing https://developers.google.com/search/docs/fundamentals/ai-optimization-guide as its source, and says that whether other AI engines read it is unverified.
- **FR-007**: The FAQPage finding cites https://developers.google.com/search/docs/appearance/structured-data/faqpage and says Google no longer shows FAQ rich results (from May 7, 2026); it still reports invalid questions and never says the markup earns a Google rich result. The Article finding says Google recommends `author`, `datePublished` and `dateModified` for date information and that structured data is not required for Google's AI features, instead of saying answer engines use them to cite.
- **FR-008**: `global/tools/discovery-visibility/SKILL.md` is organised by the five pillars: for each, what the audit checks, what a person must do, and what to track. Its frontmatter keeps `name: discovery-visibility` and a `description`; it stays under 500 lines; it gives the Core Web Vitals "good" thresholds from https://web.dev/articles/vitals (LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1 at the 75th percentile) and states that Google ignores llms.txt.

## Design

All audit changes are in `src/discover_audit.js`; the printing change is in the discover-audit
handler of `src/cli/labs.js`.

**Pillars.** `PILLARS` is an array of `{ id, name, means }` in report order; `means` is printed
in the CLI heading, so it holds no colon:

| id | name | means |
| --- | --- | --- |
| `seo` | SEO | found in search engines |
| `aeo` | AEO | be the answer |
| `geo` | GEO | cited or recommended by AI and by people |
| `aio` | AIO | machine-readable for AI systems |
| `sxo` | SXO | search experience (mobile, speed, conversions) |

**The table.** `PILLAR_OF` maps check names, one pillar each:

| check | pillar | why |
| --- | --- | --- |
| `robots` | seo | crawl access by search crawlers, AI search crawlers included |
| `sitemap` | seo | how crawlers find pages |
| `title` | seo | the title link in results |
| `description` | seo | the snippet |
| `canonical` | seo | which URL is indexed |
| `noindex` | seo | whether a page is indexed at all |
| `lang` | seo | which language version is shown |
| `headings` | seo | the page's own statement of its topic |
| `answers` | aeo | a question heading with a direct answer |
| `freshness` | geo | a dated page is one people and engines can cite with confidence |
| `NAP` | geo | the same name, address and phone as the business's profiles elsewhere |
| `open graph` | geo | how the page looks when someone shares or recommends it |
| `llms.txt` | aio | a machine-readable file for AI systems (a proposal) |
| `structured data` | aio | JSON-LD that machines read |

No built-in check belongs to `sxo` yet; the pillar is reported with zero counts until a check, or
an `extra` entry, adds findings there. The `robots` check stays one check (its name is part of the
existing output), so blocked AI search crawlers are reported under `seo`: OAI-SearchBot,
Claude-SearchBot and PerplexityBot are documented as search crawlers for their products.

**Lookup.** The internal `add()` calls `pillarOf(check)`, which throws `unknown check "<name>":
add it to PILLAR_OF`. A forgotten entry fails every test that reaches that check instead of
landing in a default pillar.

**Extra entries.** Each entry is validated when it runs, after the built-in checks, which have no
side effects, so an error leaves nothing half-done. Validation of a finding is one internal
function, `findingError(f)`, that returns the problem as text or `null`, so the same rules apply
to every entry. Unknown keys on a finding are an error,
because the shape is a contract other modules build against and a silently dropped field hides a
mismatch. A `run` that returns a thenable is reported as "run must return synchronously".

**Output.** Each finding is `{ level, check, pillar, message, source, where? }`. `pillars` is
built by counting the merged findings. `extra` is always present.

**CLI.** `pillarReport(r, paint)` returns the lines and the handler prints them, one line of
code in `src/cli/labs.js`. `paint` is the CLI's colour function, passed in so the module does
not import from `src/cli/`; without it the lines are plain text. After the crawler table, for
each pillar in `PILLARS` order:
`  SEO — found in search engines: 1 error, 2 warning, 3 note`, then that pillar's findings as
before (icon, check, message, where, source), indented one step further. A pillar that no
entry in `PILLAR_OF` maps to, and that has no finding, adds the line "no built-in check covers
this pillar", so an empty SXO is not read as a pass. The closing line is unchanged.

**Content.** Two sources are added to `SRC`: the AI optimization guide and the FAQPage page,
both checked on 2026-11-30. `CHECKED` stays the date the crawler tokens were checked.

## Areas of concern

- **A sibling module's finding with an extra field is refused.** That is deliberate (FR-004):
  the error names the field, so the mismatch is fixed where it is made.
- **One pillar per check name.** A check such as `structured data` covers several kinds of
  finding (entity, Article, FAQPage); they all report under `aio`. Splitting a check would change
  its name in the existing output, which the constraints forbid.
- **The source-reading test** reads check names from `add(` calls with a regular expression. A
  check name built at run time would escape it; `pillarOf()` throwing covers that case at run time.
- **Google's pages change.** The FAQ and llms.txt statements were checked on 2026-11-30 and say
  so in the code; recheck before relying on them.

## Clarifications

- 2026-11-30: Q should AI search crawlers get their own check name so they report under `geo` →
  A no: the check names are part of the existing output, and the AI search crawlers are search
  crawlers for their products, so `seo` is accurate.
- 2026-11-30: Q what does `extra[name]` hold when an entry gives no summary → A `null`, so a
  reader can tell the entry ran.

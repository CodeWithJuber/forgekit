# @codewithjuber/research-kit

Research with the evidence shown. `research` says what happened on a topic recently and how
well each story is supported; `crawl` reads a website politely and returns each page's main
content as Markdown with its provenance. A command line, `research-kit`, and a library. Node.js
22 or later, ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
commands exist in forgekit as `forge research` and `forge crawl`.

## What it does

`research-kit <command>`, with two commands:

- **research recent `"<topic>"`** treats every item as a report, not as a fact. It keeps only
  dated reports inside the window (`--days`, default 30) and counts the undated ones it drops;
  collapses copies of one origin (near-duplicate text by MinHash, or the same domain and
  author) into one provenance chain; scores each story's support as
  `1 − Π(1 − reliability × recency)` over its independent chains; and labels it corroborated,
  contested, superseded (a later correction or retraction), unverified (one chain) or weak.
  Engagement only orders stories of equal support; it never adds support. Reports come from the
  Hacker News search API and from `--items <file.json>`, a JSON array of
  `{url, title, text, publishedAt, kind, author, engagement}` that you or your agent gathered.
- **research outcome `<domain>` confirmed|contradicted** records that a domain's report was
  later confirmed or contradicted. Each domain's reliability is a Beta posterior that starts
  from a prior for its kind (paper, official, news, forum, web, social) and moves with these
  outcomes.
- **crawl `<url>`** fetches robots.txt first and never requests a URL it disallows (RFC 9309
  groups, longest match, Allow winning a tie, `*` and `$`), waits between two requests to one
  host (`--delay-ms`, default 1000, raised by `Crawl-delay`), and fetches next the link whose
  anchor text and path best match `--goal` (BM25 × 0.8^depth; breadth-first without a goal). It
  keeps each page's main content by text density, drops near-duplicates (SimHash), and records
  per page the status, final URL, content type, byte count and the SHA-256 of the body. Page
  text is labelled untrusted, and instruction-like spans (prompt injection) are flagged with an
  excerpt.

## Install

```sh
npm install @codewithjuber/research-kit
```

## Usage

### Command line

```sh
research-kit research recent "local-first sync engines" --days 30
research-kit research recent "local-first sync engines" --items found.json --no-hn --json
research-kit research outcome example.com confirmed
research-kit crawl https://docs.example.com --goal "rate limits retry-after" --max-pages 20
research-kit crawl https://example.com/blog --max-depth 1 --out crawl/
research-kit crawl https://example.com --json
```

Without `--out`, `crawl` prints each page inside an `<untrusted-web-content>` frame; with
`--out <dir>` it writes one Markdown file per page with a provenance front-matter block, plus
`pages.jsonl`. `research-kit --help` lists the commands, `research-kit <command> --help` a
command's flags, and `research-kit --version` prints the version.

Exit status:

- `research`: `0` when done (a Hacker News failure is a note, not an error); `1` for bad input.
- `crawl`: `0` when at least one page was fetched; `1` when none was, or for bad input.

### Library

```js
import { researchRecent, fetchHackerNews } from "@codewithjuber/research-kit/research";
import { crawl, parseRobots } from "@codewithjuber/research-kit/crawl";

const res = researchRecent("sync engine", items, { days: 30 });
res.brief[0]; // { title, status: "unverified", support, chains, reports, … }
res.verifyFirst; // the stories to check before relaying them

const r = await crawl("https://docs.example.com", { goal: "rate limits", maxPages: 20 });
r.pages[0].provenance; // { url, finalUrl, status, contentType, bytes, sha256, depth, … }
r.skipped; // { robots, duplicate, external, private, budget }
```

`crawl()` takes `fetchImpl` to supply your own transport (then names are not resolved unless you
pass `lookup` too), and `fetchHackerNews()` takes `fetchImpl` as well.

## Network use

**research.** `research recent` makes one HTTPS GET to the Hacker News search API run by
Algolia, `https://hn.algolia.com/api/v1/search_by_date?query=<topic>&tags=story&…`, for stories
inside the window, through Node's built-in `fetch`. It sets no timeout of its own. `--no-hn`
skips it, and then nothing is contacted. `research outcome` makes no network call.

**crawl.** It contacts only the site you name, and other sites only with `--external`:

- `<origin>/robots.txt` before anything else on an origin. A 4xx answer means no rules; a 5xx
  answer or no answer means every path is disallowed.
- The start URL. Its origin, after redirects, becomes the crawl's scope.
- The sitemaps robots.txt lists and `<origin>/sitemap.xml`: at most 20 files, 3 levels of
  sitemap index and 500 URLs.
- Links from fetched pages (not from a page marked `nofollow`), in the scope (`--external`
  lifts it), up to `--max-pages` page fetches (default 50) and `--max-depth` (default 3),
  within five minutes in all.

Each request sends `User-Agent: research-kit-crawl/<version>
(+https://www.npmjs.com/package/@codewithjuber/research-kit)`; a robots.txt group for
`research-kit-crawl`, or for a prefix of it that ends at a hyphen (`research-kit`, `research`),
applies, the longest one winning, else `*`. A request times out after 20 seconds, at most 2 MiB
of a body is read, and at most 5 redirects are followed by hand, each one checked again against
robots.txt, the address rule below and, after the start page, the scope.

When the start URL's host is public, no URL whose host is, or resolves to, a loopback, private,
link-local, carrier-grade NAT, unspecified or multicast address (or a `localhost`, `.local`,
`.internal` or `home.arpa` name) is requested, whether a link, a sitemap or a redirect points
there. Every request resolves its host once and connects only to the addresses it checked, so a
DNS server that answers differently the second time cannot redirect it. A crawl you start on a
private host is yours and is not limited this way.

Nothing is fetched through a proxy: when `HTTP_PROXY`, `HTTPS_PROXY` (or their lower-case forms,
or `NODE_USE_ENV_PROXY`) would carry a request and `NO_PROXY` does not exclude its host, the
request is refused with a message that names the variable, never its value.

## Files it writes

- `research outcome` writes `.research-kit/research/reliability.json` in the current folder;
  `research recent` reads it from there.
- `crawl --out <dir>` writes one `NNN-<host>-<path>.md` per page and `pages.jsonl` into
  `<dir>`.

## Environment variables

- `HTTP_PROXY`, `http_proxy`, `HTTPS_PROXY`, `https_proxy`, `NODE_USE_ENV_PROXY`, `NO_PROXY`,
  `no_proxy`: read by `crawl` only to refuse a request a proxy would carry (see above).
- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in the output.

## Limits

- `research` weighs the reports it is given. With `--no-hn` and no `--items` it has nothing to
  weigh; with Hacker News alone it sees one forum. A story labelled corroborated still needs a
  look at its sources before it is relayed as fact.
- Reliability is learned only from the outcomes you record.
- `crawl` keeps HTML, plain text and Markdown; it runs no JavaScript, so a page that renders its content
  in the browser comes back nearly empty. It does not log in or keep cookies.
- The injection flags are a pattern check on page text, not a guarantee: treat every crawled
  page as untrusted data.
- This package also ships `src/secrets.js`, the secret redactor that comes in the same file set
  as the injection detector it uses; nothing here calls it.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `research-kit`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to weigh recent reports on a
topic and to crawl a documentation site into Markdown with provenance. It needs Node.js 22 or
later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install research-kit@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/research-kit/blob/main/LICENSE).

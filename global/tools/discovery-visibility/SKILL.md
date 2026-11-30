---
name: discovery-visibility
description: Get a business found, chosen and cited where people now look. That means search engines, AI answer engines (ChatGPT, Claude, Perplexity, Gemini, Copilot, Google AI Overviews), communities, app stores and social platforms. The work is split into five pillars. SEO is being found in search, AEO is being the answer, GEO is being cited or recommended by AI and by people, AIO is being machine-readable for AI systems, and SXO is the search experience (mobile, speed, conversions). Use it when someone asks about SEO, "AI SEO", GEO, AEO, getting cited by ChatGPT or Perplexity, AI Overviews, Core Web Vitals, brand visibility, or why competitors show up in AI answers and they do not. It also fits a site launch or migration review. It runs `forge discover-audit` on the site and keeps a dated visibility log with `forge discover-audit track`.
---

# discovery-visibility: five pillars of being found, chosen and cited

People ask a search engine, an AI, a forum, a video site or an app store. The work splits into
five pillars. `forge discover-audit` reports each finding under its pillar, with a link to the
vendor's or Google's own page. The audit reads only what the site's own files show. Most of GEO
and SXO happens off the site or with real users, so a person does that part.

## Run the audit

- A built site folder: `forge discover-audit ./public`.
- A local server: `forge discover-audit http://localhost:3000`.
- A live site: `forge discover-audit https://example.com --remote`.

It exits 1 on any error. Fix errors first, then warnings. With `--json`, each finding has a
`pillar` and `pillars` holds the error, warn and info counts for all five.

## SEO — found in search engines

**The audit checks** robots.txt for each crawler by its documented token:

- **search:** Googlebot, Bingbot, Applebot;
- **AI search:** OAI-SearchBot, Claude-SearchBot, PerplexityBot;
- **training:** GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot;
- **user fetches:** ChatGPT-User, Claude-User, Perplexity-User.

It also checks the sitemap, titles, meta descriptions, canonical links, noindex, `<html lang>`
and one `<h1>` per page.

**Near-duplicate pages.** Programmatic SEO builds many pages from one template with a city or
product swapped. The audit leaves out the text most pages share (navigation, footer), then
compares each page's own text by word 4-shingles. MinHash with LSH banding finds the candidate
pairs, and exact Jaccard similarity of at least 0.8 (a hand-set line) confirms them. Each group is
a warning. Google clusters such pages and shows one of them. Duplicate content alone is not a
spam violation, but scaled content abuse and doorway pages for cities are. Read it this way:

- A pair is not reported when one page's `rel="canonical"` names the other, or both name the
  same original. Canonicals are matched by path only, ignoring the host.
- Only the first 2,000 shingles (and 50,000 characters) of a page are compared. Two long pages
  that begin with the same text can be reported even when the rest differs. The audit says so
  in a note when a cap cut a page.
- The audit reads 50 pages from a folder and 20 from a URL by default (`--pages N` changes it).
  A large programmatic section is judged on that sample, so a group can be missing because its
  pages were not read. Raise `--pages` for a site with many template pages.

For each group, merge the pages, give each page content of its own, or point a canonical at the
original.

**A person must:**

- Decide on the crawlers on purpose. Blocking a training token does not remove a site from
  search or AI search answers. Blocking an AI search token does. Write the choice into
  robots.txt and tell the owner.
- Verify the site in Google Search Console and Bing Webmaster Tools, and submit the sitemap.
- Know Google's rule for AI Overviews and AI Mode. To be shown there as a link, a page must be
  indexed and eligible to be shown with a snippet. The site must also be included in Search
  generative AI features in Search Console
  ([Google](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide)).

**Track:** indexed pages, crawl errors, and impressions and clicks per query in Search Console
and Bing Webmaster Tools.

## AEO — be the answer

**The audit checks** that each question heading is followed by a short direct answer: a first
sentence of 40 words or fewer. The 40 is hand-set.

**A person must:**

- Collect the questions people really ask: sales calls, support tickets, community threads and
  Search Console queries.
- Give each real question a heading. Answer it in the first sentence, then give the detail. Use
  steps or a table where the answer is a process or a comparison.
- Treat FAQPage markup as optional. Google no longer shows FAQ rich results, from May 7, 2026
  ([Google](https://developers.google.com/search/docs/appearance/structured-data/faqpage)).
  Other engines may read the markup; that is unverified. Keep it valid or remove it.

**Track:** a fixed list of real questions, checked each week with `forge discover-audit track`.

## GEO — cited or recommended by AI and by people

**The audit checks** a visible date on articles, the same name, address and phone across the
site and its JSON-LD, and an Open Graph title and image so shared links show a card.

**A person must:**

- **Original research.** Publish data only you have: surveys, benchmarks, prices and results.
  Google advises content made "based on what you know about the topic", with "unique expert or
  experienced takes that go beyond common knowledge"
  ([Google](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide)).
- **Third-party corroboration.** Get the same facts stated by others: reviews, press,
  directories, partner and supplier pages. Use the same name, address and phone everywhere,
  including Google Business Profile.
- **Community presence.** On Reddit, YouTube and forums, take part as a named person who helps.
  Answer the question asked, disclose the affiliation, and link only when the link is the
  answer. Never use spam or fake accounts.
- **Expert contributions.** Write bylined articles, give quotes and appear on podcasts in your
  field.
- **Sentiment.** Ask real customers for reviews and reply to every one. Fix what complaints
  repeat. Never buy or gate reviews.

**Track:**

- Each week, run the same short list of real queries on each surface that matters, and record
  each one with `forge discover-audit track add --surface chatgpt --query "<q>" --found yes|no
  --where "<rank or cited URL>"`.
- `forge discover-audit track report` shows the share found per surface and week, and the
  queries never found. forgekit sends no queries itself, so a person, or an agent with the
  user's permission, does the looking.
- For Google, use the Generative AI performance report in Search Console. Each month, also count
  mentions, reviews and the average rating.

## AIO — machine-readable for AI systems

**The audit checks** that JSON-LD parses and names who is behind the site:

- an Organization, LocalBusiness or Person with its name, URL and logo (address and phone for a
  local business) and `sameAs` links;
- an Article with `headline`, `author`, `datePublished` and `dateModified`;
- complete FAQPage questions;
- an H1 at the top of llms.txt, when the site has one.

**A person must:**

- Put the facts in the HTML text, not only in images or scripts: prices, places, hours, dates
  and authors.
- Add structured data for the entity and the articles. Google says structured data is not
  required for generative AI search, and no special markup is needed. It does say Article
  markup can help it show better title text, images and date information
  ([Google](https://developers.google.com/search/docs/appearance/structured-data/article)).
- Skip llms.txt unless an engine you care about documents that it reads it. Google Search
  says such files are not needed: Google Search ignores llms.txt and other AI text files
  ([Google](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide)).
  Whether other AI engines read it is unverified.

**Track:** structured data errors in Search Console, and a fresh audit after each release.

## SXO — search experience: mobile, speed, conversions

**The audit checks** nothing here yet. The pillar shows zero counts until a check is added;
other modules add checks through `audit(site, { extra })`.

**A person must:**

- Meet the Core Web Vitals "good" thresholds at the 75th percentile of page loads, on mobile and
  desktop separately: LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1
  ([web.dev](https://web.dev/articles/vitals), updated 2024-10-31). Read field data in Search
  Console's Core Web Vitals report; use Lighthouse or PageSpeed Insights to find causes.
- Satisfy the intent. The page a query lands on answers it without scrolling, and shows one
  clear next step: call, quote or buy. Forms work on a phone.
- Watch real sessions. A heatmap and session-recording tool, such as Microsoft Clarity, shows
  rage clicks, dead clicks and scroll depth. Ask for consent where the law requires it.

**Track:** the share of URLs passing Core Web Vitals per page template, and the conversion rate
per landing page from search traffic.

## Limits

- A clean audit means the site can be found and read. It does not mean it will rank or be cited.
  No one outside these companies knows their ranking or citation rules. Do not promise positions,
  and label every "this will improve visibility" as a hypothesis until the log shows it.
- AI answers vary by wording, by user, by location and by day. One check is an anecdote. Keep the
  query list fixed and look at the weekly share, not a single answer.
- `robots.txt` is a request, not a lock. Some user-initiated fetchers say it may not apply.
- Crawler tokens and Google's rules change. The audit shows the date its rules were checked.
  Recheck them before relying on a policy.
- Attribution is weak. An answer engine can use your page without a click. Pair the log with
  analytics referrals and with "how did you hear about us" in sales.

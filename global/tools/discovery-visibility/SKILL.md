---
name: discovery-visibility
description: Get a business found where people now look, not only on Google. That means search engines, AI answer engines (ChatGPT, Claude, Perplexity, Gemini, Copilot), communities (Reddit, Stack Overflow, forums), app stores, social platforms, and the reviews and mentions that build trust. Use it when someone asks about SEO, "AI SEO", GEO or AEO, getting cited by ChatGPT or Perplexity, brand visibility, or why competitors show up in AI answers and they do not. It also fits a site launch or migration review. It runs `forge discover-audit` on the site and keeps a dated visibility log with `forge discover-audit track`.
---

# discovery-visibility: be findable, readable and worth citing, everywhere people ask

Discovery used to be one loop: rank on Google, get the click. Now people ask an AI, read a
Reddit thread, search an app store or watch a video, often before they ever reach a search
engine. The work is the same on every surface. Be findable, be readable by machines, give a
clear answer, and have other people vouch for you. Then measure what actually shows up.

## The loop

1. **Search and AI.** The site can be crawled and indexed by search engines and AI answer
   engines. Each AI answer engine has its own crawler token, separate from its training crawler.
2. **AI discovery.** Pages state facts plainly: who you are (structured data), what you offer,
   prices, places, dates. Answers come first, and each page shows a date and an author.
3. **Platforms.** Be present where your buyers ask: communities, app stores, marketplaces,
   video, and the professional networks.
4. **Social proof.** Reviews, case studies, mentions and links from sources people trust. Answer
   engines summarise what others say about you, not only what you say.
5. **Continuous discovery.** Publish what people actually ask. Take the questions from sales
   calls, support tickets and community threads.
6. **Visibility review.** Check monthly where the brand appears, query by query and surface by
   surface, and change what the numbers say to change.

## Steps

1. **Audit the site.** Run `forge discover-audit ./public`, on the built site folder. For a
   local dev server use `forge discover-audit http://localhost:3000`. For a live site use
   `forge discover-audit https://example.com --remote`. Fix every error first:
   - a search crawler blocked;
   - a home page set to noindex;
   - JSON-LD that does not parse.

   Then work through the warnings. Each finding links to the vendor's or Google's own page.
2. **Decide on the AI crawlers on purpose.** The audit lists each one by its documented token:
   - **search crawlers:** Googlebot, Bingbot, Applebot;
   - **AI search:** OAI-SearchBot, Claude-SearchBot, PerplexityBot;
   - **training:** GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot;
   - **user fetches:** ChatGPT-User, Claude-User, Perplexity-User.

   Blocking a training token does not remove a site from AI search answers. Blocking an AI
   search token does. Write the choice into robots.txt, and say it out loud to the owner.
3. **State the entity.** On the home page, add an Organization, LocalBusiness or Person in
   JSON-LD:
   - its name, URL and logo;
   - for a local business, the address and phone;
   - `sameAs` links to its real profiles.

   Use the same name, address and phone everywhere: the site, Google Business Profile and the
   directories.
4. **Make pages answer-ready.** Use question headings that people really ask, with the answer in
   the first sentence (40 words or fewer). Then give the detail. Show a visible updated date, and
   on articles the author, with Article markup carrying `author`, `datePublished` and
   `dateModified`.
5. **Earn mentions off the site.**
   - **Communities:** take part as a named person who helps. Answer the question asked, disclose
     the affiliation, and link only when the link is the answer. Never post spam or fake
     accounts. Communities ban both, and answer engines learn from the threads.
   - **Reviews:** ask real customers, reply to every review, and never buy or gate reviews.
   - **Case studies:** publish them with numbers the customer agreed to share.
   - **App stores:** use the store's own keywords, screenshots that answer questions, and replies
     to reviews.
6. **Track what shows up.** Each week, run the same short list of real queries on each surface
   that matters. Record each one with `forge discover-audit track add --surface chatgpt --query
   "<q>" --found yes|no --where "<rank or cited URL>"`. Then `forge discover-audit track report`
   shows the share found per surface and week, and the queries never found. forgekit sends no
   queries itself, so a person or an agent with the user's permission does the looking.
7. **Optionally, add llms.txt.** It is a proposal (llmstxt.org), not a standard. It is cheap to add,
   but nothing has shown that it changes citations, so do it last.

## Limits

- A clean audit means the site can be found and read. It does not mean it will rank or be cited.
  No one outside these companies knows their ranking or citation rules. Do not promise positions,
  and label every "this will improve visibility" as a hypothesis until the log shows it.
- AI answers vary by wording, by user, by location and by day. One check is an anecdote. Keep the
  query list fixed and look at the weekly share, not a single answer.
- `robots.txt` is a request, not a lock. Some user-initiated fetchers say it may not apply.
- The crawler tokens change. The audit shows the date each one was checked against its vendor's
  page. Recheck them before relying on a policy.
- Attribution is weak. An answer engine can use your page without a click. Pair the log with
  analytics referrals and with "how did you hear about us" in sales.

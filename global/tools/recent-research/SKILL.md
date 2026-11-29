---
name: recent-research
description: What happened on a topic in the last N days, weighed by evidence instead of popularity — gather dated reports from every source you can reach, let `forge research recent` collapse copies into independent provenance chains and score support by corroboration, then relay each story with its status (corroborated, contested, superseded, unverified). Use for "what's new with X", "last 30 days of Y", trend or news briefs.
---

# Recent research, weighed by evidence

A recent-news brief fails in predictable ways. A viral post copied a hundred times looks like a
hundred sources. An undated page slips into a "last 30 days" window. A retraction is buried
under the original claim. And engagement gets mistaken for truth. This skill keeps those
failures out of the brief.

## 1. Gather dated reports

Search every source you can reach: web search, Reddit, X, YouTube, forums, papers, release
notes, changelogs and official blogs. For each report, keep:

```json
{"url": "...", "title": "...", "text": "the passage that makes the claim", "publishedAt": "ISO date",
 "author": "handle or byline", "kind": "paper|official|news|forum|web|social", "engagement": 123}
```

- No `publishedAt`, no entry: an undated report cannot be placed in the window. The engine
  excludes it and counts it.
- Keep the passage that makes the claim, not the whole page.
- Write the array to `items.json`.

## 2. Weigh

```sh
forge research recent "<topic>" --days 30 --items items.json      # adds keyless Hacker News; --no-hn to skip
```

The engine weighs every story by these rules:
- **Independent chains.** Copies of one origin (near-duplicate text, or the same domain and
  author) collapse into one chain. Support is 1 − Π(1 − p·r) over independent chains, where p is
  the origin's earned reliability and r is its recency.
- **Engagement.** Engagement only breaks ties between equally supported stories; it never adds
  support.
- **Disputes and corrections.** Reports that dispute each other make the story **contested**. A
  later correction makes it **superseded**.
- **Diversity.** No origin fills the brief: there is a per-origin cap and MMR diversity.

## 3. Relay with the status, never above it

| status | how to say it |
|---|---|
| corroborated | state it, citing two or more independent chains |
| contested | give both sides and who holds each |
| superseded | lead with the correction and its date |
| unverified / weak | do not state it as fact; say who claims it, or verify it first |

Check every item under `verify before relaying` against a primary source before you repeat it.
When a check settles a claim, record the outcome so reliability is earned from experience:

```sh
forge research outcome <domain> confirmed|contradicted
```

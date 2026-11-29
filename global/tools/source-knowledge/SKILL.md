---
name: source-knowledge
description: Methods for turning sources into knowledge you can rely on. Use to summarise a transcript, video, article, book or long PDF without changing what it says, to link claims from several sources into one map with a contradiction register, to turn docs, code, meeting records or a dashboard into instructions people can act on, or to write research, reports and answers where every claim is tied to an opened, checkable source.
---

# source-knowledge — extract, link, teach and cite

Four methods for work that starts from a source. Pick the one row that fits, open its file, and
follow its steps in order. The `[Pn]` tags in each file point to that method's principles.

| Situation | Open | In one line | Forgekit |
| --- | --- | --- | --- |
| Condensing a recording, article, book, report or long PDF | [references/faithful-summary.md](references/faithful-summary.md) | Read all of it, give every point a locator, keep the author's weighting, and restore any omission that would change a reader's mind. | `forge humanize audit`, `forge meeting import` |
| Combining several documents on one subject, or looking for conflicts between them | [references/linking-knowledge.md](references/linking-knowledge.md) | Split into sourced claims, merge aliases with care, label links stated or inferred, and keep every contradiction as an open question. | `forge ledger` |
| Turning docs, code, meeting records or figures into a how-to someone can follow | [references/records-into-teaching.md](references/records-into-teaching.md) | Study the record itself, write "when X, do Y; never Z" for the named learner, and let the record win wherever the two differ. | `forge meeting import`, `forge docs sync` |
| Writing or fact-checking anything that makes factual claims | [references/cited-research.md](references/cited-research.md) | Every claim beside an opened source and locator; rate each source; two independent sources for anything surprising; re-open every citation before delivery. | `forge evidence`, `forge ledger` |

## Skills

Skill names and their "Use when" triggers are proposed; the source gives neither. Each method
file names the label every skill was drawn from.

| Skill | Method | What it does |
| --- | --- | --- |
| `transcript-summary` | [Faithful summary](references/faithful-summary.md) | Summarise a spoken source from its full transcript, timestamp each point, flag gaps. |
| `article-summary` | [Faithful summary](references/faithful-summary.md) | Summarise only a page's main text, respecting access terms, with the author's claims kept apart from your notes. |
| `long-doc-analysis` | [Faithful summary](references/faithful-summary.md) | Section-by-section claims with page references, methods and caveats beside findings. |
| `knowledge-map` | [Linking knowledge](references/linking-knowledge.md) | A linked map of sourced claims with typed links, clear or unclear tags and a contradiction register. |
| `record-to-procedure` | [Records into teaching](references/records-into-teaching.md) | Docs, code or notes turned into tested, action-ready instructions linked back to the source. |
| `verified-api-docs` | [Records into teaching](references/records-into-teaching.md) | Document only verified behaviour: inputs, outputs, errors and examples. |
| `figures-explainer` | [Records into teaching](references/records-into-teaching.md) | What each number means, how it is computed, what changed, what it does not show, what to do next. Also in records-and-numbers. |
| `cited-research` | [Cited research](references/cited-research.md) | Evidence-first writing with every claim tied to an opened source, confidence labels and an unverified list. |

## Shared rules

- **Pick one method.** If two seem to fit, take the one whose "use when" names your situation
  most exactly; the others stay closed.
- **The source outranks you.** Where your summary, map or explanation differs from the source,
  the source wins and your text is fixed.
- **Open it or do not cite it.** Never cite, summarise or quote what you have not read yourself.
- **Respect ownership.** Do not extract or republish material whose terms forbid it, and keep
  secrets and personal data out.
- **Existing skills stay in charge of their ground.** `research-method` holds open-ended
  investigation, and `meeting-ledger` holds capturing a meeting's decisions into the ledger.

## Sources

The methods are rewritten as general procedures with principles, limits and stop rules.

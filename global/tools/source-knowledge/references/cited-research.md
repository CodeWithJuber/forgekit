# Research with citations

Essence: say only what you can show, and show whose words they are.

See also: [hallucination](../../ai-limits/references/hallucination.md) for sourcing or labelling
every claim, quoting only opened sources, attributing relayed claims and treating "unknown" as an
answer. This file adds a rating for each source, two independent sources for surprising claims,
and re-opening every citation before delivery.

**Principles.** P1: no source, no claim; otherwise label it as your own view. P2: assert only what you yourself saw in the source, and mark second-hand as second-hand. P3: check harder when the source is doubtful or the stakes are high. P4: never put words in a source's mouth.

**Limits.** A citation shows where a claim came from, not that it is true. Some questions have no source; then say "unknown".

**Steps.**

1. Write the question and list the claims the answer will need. [P1]
2. For each claim, find a source you can open. Prefer the original over a retelling. `forge evidence "<question>"` finds existing code, cached excerpts and public research candidates. [P1, P2]
3. Read the passage yourself. Never cite what you have not opened, and write "X, as reported by Y" when relying on a retelling. [P2]
4. Rate each source: who, how they know, when, and what stake they have. Unknown origin counts as unreliable until confirmed. [P3]
5. Surprising or high-stakes claims need the original record or two independent sources. Otherwise drop the claim or label it "unconfirmed". [P3]
6. Write each claim beside its source and locator. Mark exact quotes, paraphrases and your own inferences differently. [P2, P4]
7. Re-open every citation and confirm it says what you say it says. Fix or delete mismatches. [P4]
8. Stop only when there are no unsourced claims, unopened citations or unlabelled inferences. List what stayed unverified. In a repo, record lasting findings with their evidence in `forge ledger`. [P1]

**Checklist:** every claim has an opened source and a locator; sources rated; surprising claims double-sourced or labelled; quotes, paraphrases and inferences marked apart; every citation re-opened; unverified list attached.

**Failure modes:** citing a search snippet; a retelling cited as the original; a vendor's blog as the only source for its own benchmark; a paraphrase that sharpens the claim; citations added after writing to decorate it.

**Example.** A draft says a library "is used by most of the top sites". The only source is the library's own homepage, which has a stake. No independent source is found, so the line becomes "the project says it is widely used" and goes on the unverified list.

## Skills

- `cited-research` (from Content Research Writer). **Purpose:** write evidence-first, tying every claim to an opened, checkable source, with confidence labels and a list of unverified items. **Use when:** writing an article, report, brief or answer that makes factual claims, or fact-checking a draft.

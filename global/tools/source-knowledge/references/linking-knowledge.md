# Linking what you learn

Essence: let clear pieces explain unclear ones, and treat every contradiction as a question to answer.

See also: [context](../../ai-limits/references/context.md), whose P2 keeps a small core of clear
anchors and reads everything else in their light. This file adds the map itself: claims split
one per entry, aliases merged with care, typed links labelled stated or inferred, a contradiction
register, and a check that the core is backed by detail.

**Principles.** P1: read each piece in light of the whole. P2: anchor on what is clear; interpret the unclear by it, never the reverse. P3: a contradiction is a finding to investigate, not noise to hide. P4: the short core and the detail must both exist and agree.

**Limits.** Real sources do conflict; record the disagreement and never force harmony. A link you inferred is not a link the source stated. A tidy map is not proof of truth.

**Steps.**

1. Split each document into single claims, each with its source and location. [P1]
2. Unify names: one entry per person, thing or term, with its aliases. If unsure two are the same, mark them "possibly same" and do not merge. [P1]
3. Tag each claim clear (explicit) or unclear (vague, partial, or open to several readings). [P2]
4. Link claims with a type (supports, explains, details, depends on, conflicts with) and label each link "stated" or "inferred". [P1]
5. Read unclear claims against clear ones on the same subject. If no reading fits, leave the claim "unresolved". [P2]
6. For each conflict, check it is the same subject, time, definition and scope. If it dissolves, note why. Otherwise keep both claims with their sources and flag the conflict; never delete one silently. [P3]
7. Check that every core statement is backed by at least one detail claim, or two independent ones if it is important. [P4]
8. Report clusters, isolated items, open conflicts and questions for an expert. [P3]

In a repo, `forge ledger` holds claims with their evidence: `forge ledger query "<topic>"` finds them and `forge ledger blame` traces a claim to its source.

**Checklist:** one claim per entry, each sourced; aliases merged only when sure; every claim tagged clear or unclear; every link typed and labelled stated or inferred; conflicts checked for scope and kept; core backed by detail; open questions listed.

**Failure modes:** merging two people with the same surname; an inferred link drawn as if stated; reading a clear claim through a vague one; deleting the source that disagrees; a pretty graph with no locations.

**Example.** One report says a product launched in March, another says May. The check shows one means the beta and one the general release. The conflict dissolves, and the note records why.

## Skills

- `knowledge-map` (from Tapestry). **Purpose:** build a linked map of sourced claims with typed links, a clear or unclear tag, and a contradiction register. **Use when:** combining several documents or sources on one subject, building a research base, or looking for conflicts between sources.

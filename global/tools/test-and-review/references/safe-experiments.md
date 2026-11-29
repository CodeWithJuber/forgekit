# Safe experiments

Essence: see it work small and contained before trusting it large.

See also: [validation](../../founder-methods/references/validation.md) for the small scout with a
pass mark written in advance, a time and money cap, and a decision by written rule. This file
adds only the containment: a veto on the worst outcome, a container cut off from real data and
users, adoption in stages, removing the trial setup, and an expiry on anything kept.

**Principles.** P1: being convinced is not the same as having seen it work. P2: try the load on a stand-in first. P3: expose one, not all. P4: size the trial to what can be borne if it fails.

**Limits.** Not everything can or should be trialled: some things rest on good evidence already, and some trials are too dangerous to run. A small success does not prove full scale. Trials that never end become unowned dependencies.

**Steps.**

1. State the one question the trial must answer, with the signs of success and failure written in advance (as in validation, steps 1 and 3). [P1]
2. Name the worst outcome. If it cannot be fully undone, or the loss would be unacceptable, do not run the trial; shrink it or use a stand-in. [P4]
3. Choose a container (a copy, a stand-in, or one unit of many) with no link to real data, real users or shared resources beyond the minimum. For a new package or skill, `forge vet` or `forge scan` it first. [P2, P3]
4. Set a time cap and a cost cap. Stop at once if any effect appears outside the container. [P4]
5. Run it and observe directly. Confirm that what you observed is the thing under test, and record surprises. [P1]
6. Decide: adopt in stages (one, then a few, then all, checking at each stage), retry with one change, or drop it. Record it with `forge decide`. [P3]
7. Remove the trial setup. Label anything kept "experimental", with an owner and an expiry date. [P4]
8. Never use an untried method on important work without the responsible person knowing. [P1]

**Checklist:** one question; written pass and fail signs; worst outcome named and bearable; container with no real data or users; time and cost caps; a direct observation; a staged decision; trial setup removed; owner and expiry on what stays.

**Failure modes:** testing on production "just once"; a trial with no end date; adopting everywhere after one good run; leaving trial flags and keys in place; a trial nobody owns six months later.

**Example.** A new caching library looks faster. It runs against a copy of one service with synthetic traffic for two days, capped at one hour of engineer time a day. It passes, goes to one service for a week, then to all, and the trial config is deleted.

## Skills

- `trial-bench` (from Superpowers Lab). **Purpose:** run a new method in a contained space with a stated question, a time and cost cap and an expiry, and adopt it only after an observed pass. **Use when:** trying a new tool, dependency, prompt, workflow or setting before relying on it, or when a change would be hard to undo at full scale.

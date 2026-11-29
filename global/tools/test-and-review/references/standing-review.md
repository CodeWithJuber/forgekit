# Standards kept by standing review

Essence: a permanent, informed, even-handed check on every piece of work: firm on agreed rules, gentle with people.

**Principles.** P1: make checking a standing role, while everyone stays responsible for their own work. P2: enforce only agreed standards the checker actually knows, not personal taste. P3: judge the same whoever made it, yourself included. P4: correct gently first, address the work and not the person, and do not dig beyond what was submitted.

**Limits.** Overreach is the main risk: preferences or disputed style enforced as rules, or small points pressed while serious ones are missed. Review must not turn into surveillance or humiliation. Automatic fixes must not silently change meaning.

**Steps.**

1. Write the standards as a short list, mark each "must" or "should", and get agreement. [P2]
2. Assign a standing checker that runs on every piece of work, with no exemption for author or urgency. `forge verify` and `forge precommit` are such checkers in a repo. [P1, P3]
3. Automatic layer: correct only mechanical, reversible slips, report the rest, and block on any "must" failure. [P2]
4. Review layer: read only what was submitted. For each finding give the location, the rule, why it matters and a suggested fix. [P2, P4]
5. Grade findings as blocking (must), advisory (should) or preference (labelled, never blocking). [P2]
6. Fairness test: would this be raised, or waived, if someone else had made it? If the answer changes, revise the finding. [P3]
7. Describe the work, not its maker. Use the mildest wording that works, and escalate only when a blocking item is ignored. [P4]
8. If the same finding appears three times, automate the check or amend the standard. [P1, P2]

**Checklist:** a written must and should list that people agreed; the checker runs on every change; auto-fixes are mechanical and reversible; every finding has location, rule, reason and fix; findings graded; the fairness test applied.

**Failure modes:** a reviewer's taste presented as a rule; a senior author's work waved through; an auto-formatter that changes logic; twenty small points and the real bug missed; the same comment argued every week instead of automated.

**Example.** The standards say "must: an error message names the failing input". A finding reads: "parse.js, the date branch, must rule 3: the error says 'invalid' without the field name; suggest adding it." A spacing preference is labelled preference and does not block.

## Skills

- `quality-gate` (from Code Quality Hooks). **Purpose:** a standing gate where every piece of work passes the agreed checklist before acceptance. **Use when:** setting up checks that must run on every change, when the same rules keep being argued, or when urgency is used to skip review.
- `safe-autofix` (from TypeScript Quality Hooks). **Purpose:** an auto-check that fixes only mechanical, reversible slips at once and reports everything else. **Use when:** formatting, lint or type slips recur; on save or before commit.
- `fair-review` (from PR Review). **Purpose:** a second reading whose findings are tied to written rules, graded by seriousness and about the work only. **Use when:** reviewing a diff, pull request or document before acceptance.

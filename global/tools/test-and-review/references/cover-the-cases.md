# Cover the cases

Essence: try every kind of case and the whole journey, look twice, and state what was not covered.

See also: [verify-before-relying](../../work-method/references/verify-before-relying.md), whose
step 5 tries one boundary, one malformed and one large input. This file goes further: one check
per way of failing, a pairwise case set when the full set is too big, whole-journey runs with a
blocked path, two clean passes, and "none found" with a coverage statement.

**Principles.** P1: passing means every listed item, not most. P2: hunt for the flaw on purpose, more than once. P3: check each way of failing separately. P4: follow the whole path; if it is blocked, take the defined exit instead of abandoning it silently.

**Limits.** Every combination is usually impossible to run; aim for every relevant kind of case. Inspection yields "none found", never "none exist".

**Steps.**

1. List the factors that vary and the values of each, including empty, extreme and invalid ones. [P3]
2. List the ways it can fail (wrong result, no result, too slow, damage, misuse) and write at least one check for each. [P3]
3. If the full combination set is about 50 cases or fewer, run them all. Otherwise pick a set in which every pair of values occurs at least once, plus every past failure. [P1]
4. Add whole-journey runs from the real start to the real end result, including one run blocked midway that must reach its defined exit. [P4]
5. Run everything and record pass or fail for each case. [P1]
6. After any fix, rerun the entire set, not only the case that failed. [P1]
7. Do a second pass from a different angle: another checker, another order or other data. Stop after two consecutive full passes that find nothing new. [P2]
8. Report "none found" together with what was not covered. `forge test-select` shows which tests a change owes; it selects and never runs them. [P1]

**Checklist:** every factor has empty, extreme and invalid values; every way of failing has a check; every pair appears; one journey is blocked on purpose; two clean passes; a written "not covered" list.

**Failure modes:** happy path only; random cases instead of pairs; a blocked journey that just stops; rerunning only the fixed case; "all tests pass" with no word on what the tests skip.

**Example.** A signup form varies by 4 browsers, 3 languages, 2 payment types and signed in or not: 48 cases, so all run. Adding 3 screen sizes makes 144, so a pairwise set of about 15 cases plus last month's two failures replaces the full grid.

## Skills

- `pairwise-cases` (from Pypict). **Purpose:** list the factors that vary and their values, then produce a small case set that covers every pair. **Use when:** many inputs, settings or platforms interact, the full combination set is too large to run, or you are designing a test matrix.
- `journey-test` (from Playwright Testing). **Purpose:** act as the real user from the first step to the final result, including one path blocked midway. **Use when:** verifying a user flow end to end, before a release, or after a change to a multi-step path.

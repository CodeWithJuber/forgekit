# Plan

1. Tests first in `test/docs_check.test.js` (valid self-link, missing file, bad anchor, external untouched, raw image link, `..` escape, fenced example ignored). Show them fail on the old code.
2. Add `selfLinkTarget()` and the check in `src/docs_check.js`.
3. Rewrite README links, images, "Works with", "Measured, with limits".
4. Update `docs/EVIDENCE.md`, `docs/INTEGRATIONS.md`, `docs/STRATEGY_2026.md`.
5. Run the done-check with u32's report placed temporarily; restore it before the commit.

Risk: a docs check error for another doc's existing `blob/master` link. Fix the link only if it is in an owned file; otherwise report. Rollback: revert the commit.

### Fixed

- `forge verify` no longer calls a reviewed test rename `SUSPECT`. The test-integrity scan pairs a case renamed in its own file when the new case keeps at least as many strong checks and as many checks in all, and keeps at least 60% of the old case's lines. Such a pair is no finding: it is listed as `test renamed` in the output and in `testIntegrity.renamed`. The same edit under the old name was never a finding. A rename that drops or weakens a check, keeps little of its body, or moves to another file is still reported.

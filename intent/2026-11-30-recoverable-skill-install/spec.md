# Spec: Recoverable skill install

## Requirements

- **FR-001**: `addSkills` writes `.forge/skills.lock.json` after each skill it installs, not once after all skills, so a run stopped between two skills keeps the lock entry of every finished skill.
- **FR-002**: A skill folder that exists, is not in the lock, is a real directory (not a link) and holds exactly the files of this install (same paths, same SHA-256 digests, no extra file) is adopted: no file is rewritten, the folder is recorded in the lock and the skill reports `installed`.
- **FR-003**: A pre-existing folder that differs in any file (changed byte, missing file, extra file) is still reported as `conflict` ("exists and was not installed by ...") and none of its files is touched.
- **FR-004**: The 10 MB pack cap, the file cap, the scan and every other refusal are unchanged.

## Design

No new journal file. `writeFolder` already stages the folder beside its target and renames it into place, so a folder that exists under its final name is complete; the only gap was the lock written last. Per-skill lock writes (FR-001) plus content-verified adoption (FR-002) cover the stop at any point: before the rename nothing is at the target (retry installs normally); after the rename but before the lock write the folder is adopted. A journal was rejected as extra state that can itself be stale. Adoption trusts only bytes, so a person's look-alike folder with any difference is refused.

## Areas of concern

- File modes are not compared (digests cover content only), as in `folderDrift`.
- Adoption applies to any matching folder, not only one left by a stopped run; byte-identical content is the same as a clean install.

## Clarifications

- Tests inject the stop through the `gate` option throwing on the second skill, against a local bare git repository.

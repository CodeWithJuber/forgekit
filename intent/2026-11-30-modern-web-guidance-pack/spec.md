# Spec: Modern web guidance pack

## Requirements

- **FR-001**: `PACKS` gains a second curated entry (its key and repository are named under Design) with host `github.com`, owner `GoogleChrome`, the commit `2b4aa13a72dd47cd135b06ce5abfccd92e19b24f` and `pinnedOn` `2026-11-30`. `parseSource` on that key returns the repository at that commit, with `pack` set to the key, and `<key>@<other 40-hex sha>` moves the pin as it does for `gemini`.
- **FR-002**: Every entry of `PACKS` has a 40-character lowercase hex `commit` and a `pinnedOn` that is a real calendar date (`YYYY-MM-DD`); the keys `gemini` and the new one are both listed.
- **FR-003**: The installer, the skill-gate, `MAX_PACK_BYTES` and the pin rule are unchanged.

## Design

One new entry, key `modern-web`, repository `GoogleChrome/modern-web-guidance`, in the frozen `PACKS` object, next to `gemini`, with a comment that says why the pin is a commit and what it equals. No other source line changes.

**Evidence, read on 2026-11-30.**

- Licence: the repository page shows "Apache-2.0 license"; the installer reads the same from the LICENSE text and records `Apache-2.0` in the lock.
- Layout: `git ls-tree` through the installer found `skills/modern-web-guidance/SKILL.md` and `skills/chrome-extensions/SKILL.md`, so the default discovery (`skills/<name>/SKILL.md`) applies and no installer change is needed. The long guides sit under `skills/modern-web-guidance/guides/` (accessibility, css, forms, html, js, performance, security, ui-behaviors).
- Tags: `git ls-remote --tags` lists release tags `v0.0.33` through `v1.0.2`. `v1.0.2` points at `2b4aa13a72dd47cd135b06ce5abfccd92e19b24f`, which is also `git ls-remote <repo> HEAD`. The pin is therefore both the default-branch head and the newest release tag. It is still written as a commit, because a tag can be moved and the installer pins commits.
- Install proof: `forge skills add GoogleChrome/modern-web-guidance@2b4aa13a72dd47cd135b06ce5abfccd92e19b24f --host claude`, run in an empty `git init` folder, exited 0. Both skills installed (`chrome-extensions` 26 files, `modern-web-guidance` 214 files), no file was refused, the lock recorded no accepted risk and no warning, and the licence read `Apache-2.0`. The scan line reads "no signature" because no external scanner ran; the built-in heuristic gate found nothing. The installed folders measure about 2.2 MB against the 10 MB cap (`MAX_PACK_BYTES`).

## Areas of concern

- **Pack contents are guidance, not code.** The gate passing is not a safety certification (the CLI says so itself); a person who installs the pack still reads what the skills tell the agent to do.
- **Pin drift.** The pin ages. `forge skills update modern-web-guidance --to <commit>` re-scans a newer commit; the alias is changed only by a reviewed edit to this table.
- **The skill runs an unpinned npm package.** `skills/modern-web-guidance/SKILL.md` tells the agent to run `npx -y modern-web-guidance@latest search|retrieve …` (182 mentions across the guides). That package is outside the commit pin, the skill gate and hash verification: the agent runs whatever `@latest` is on npm at that moment. Checked 2026-11-30: version 1.0.2, published by Chrome team maintainers, source `GoogleChrome/modern-web-guidance-src`. The pin covers the guidance text only; the docs and changelog say so.
- **Two skills.** The pack also installs `chrome-extensions`. `--skill modern-web-guidance` narrows it; the alias does not.
- **Size growth.** At 2.2 MB the pack is a fifth of the cap. A later pin that crosses the cap is refused by the installer, not by this table.

## Clarifications

- 2026-11-30: Q pin the tag or the commit → A the commit `2b4aa13…`, which is both `HEAD` and tag `v1.0.2`; the installer's lock rejects anything but a 40-character commit as a pin and a tag can move.
- 2026-11-30: Q does the installer find the skills → A yes, the default layout `skills/<name>/SKILL.md` matches; checked by a real install, not assumed.

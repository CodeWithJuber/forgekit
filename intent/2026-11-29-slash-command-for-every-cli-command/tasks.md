# Tasks: Slash command for every CLI command

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Freeze the list of commands without usage and add usage for `verify` and `precommit` (FR-006) — `src/commands.js`, `test/commands.test.js`
- [x] T002 Write the generator, the `help` skill and `COMMAND_HOSTS`, with their tests (FR-002, FR-007, FR-008) — `src/command_skills.js`, `test/command_skills.test.js`
- [x] T003 Call the generator from `renderDocs`, render, and commit the output (FR-001, FR-003) — `src/docs_render.js`, `global/commands/skills/`, `test/docs_render.test.js`
- [x] T004 Add the sub-plugin manifest, the marketplace entry and the version bump (FR-004, FR-005) — `global/commands/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `scripts/bump.mjs`, `test/channels.test.js`, `test/bump.test.js`
- [x] T005 [P] Add the installer hint (FR-004) — `install.sh`
- [x] T006 Test: Skill folders equal the registry keys plus `help` (FR-001) — `test/command_skills.test.js`
- [x] T007 Test: Every skill is user-only, has no `allowed-tools` and no injection, and is named after its folder (FR-002) — `test/command_skills.test.js`
- [x] T008 Test: A changed summary makes the render report stale, and a render repairs it (FR-003) — `test/docs_render.test.js`
- [x] T009 Test: Marketplace entry 1 has the brand CLI name and the commands source, with no hooks or MCP (FR-004) — `test/channels.test.js`
- [x] T010 Test: The bump script lists the sub-plugin manifest (FR-005) — `test/bump.test.js`
- [x] T011 Test: The no-usage list only shrinks and `START_HERE` commands have usage (FR-006) — `test/commands.test.js`
- [x] T012 Test: `help` names every `START_HERE` and `GROUPS` command (FR-007) — `test/command_skills.test.js`
- [x] T013 Test: `COMMAND_HOSTS` keys are within `SKILL_HOSTS` and each row has a source and a date (FR-008) — `test/command_skills.test.js`

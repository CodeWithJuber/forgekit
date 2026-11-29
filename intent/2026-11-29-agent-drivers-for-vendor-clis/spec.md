# Spec: Agent drivers for vendor CLIs

## Requirements

- **FR-001**: `src/drivers/table.js` holds exactly four rows, `claude-code`, `codex`, `gemini` and `kimi`. A validation function rejects a row that lacks any field the table marks as required, and a test proves the rejection for each required field. Adding a vendor needs only a new row and a parser.
- **FR-002**: For each vendor, every line of its recorded JSONL fixture in `test/fixtures/drivers/` parses to an event with exactly the keys `v, run, seq, at, driver, kind, phase, tool, summary, usage`, and `kind` is one of `init`, `text`, `tool`, `usage`, `error`, `result` or `raw`. A test feeds each fixture plus a non-JSON line and an unknown JSON object, and asserts that no call throws and that both unknown inputs come out as `raw`.
- **FR-003**: In subscription mode, a test that starts the launcher with a fake vendor binary on a temporary PATH checks three things. The child environment contains none of the row's key variables, even when the test sets them in the parent environment. The resolved binary path is not under the project root. The argument list contains neither `--bare` nor any permission-bypass flag.
- **FR-004**: A test scans every file under `src/drivers/` and finds no model id string. The scan must not flag the driver names (for example `claude-code`).

## Design

Three new modules and one fixtures folder, all in wave 1 and none imported by the harness yet.

- `src/drivers/table.js`: the driver rows as plain data, and one validation function. Each row names its vendor binary, its key variables, its login mode and its parser. The list of required fields is set when the file is written; see `intent.md` open questions.
- `src/drivers/parsers.js`: one parse function per vendor. Each takes one line of that vendor's JSONL and returns one event in the shared shape. A line the parser does not recognise becomes a `raw` event. The parse functions never throw.
- `src/drivers/launch.js`: builds the child process specification for a row. In subscription mode it removes the row's key variables from the child environment, resolves the binary on PATH, and builds the argument list without `--bare` and without a permission-bypass flag.
- `test/fixtures/drivers/`: one recorded JSONL file per vendor. Codex and Gemini fixtures follow the formats in the cited docs (`codex exec --json`, `gemini -p … --output-format stream-json`). The Claude and Kimi fixtures depend on the open questions in `intent.md`.

Tests: `test/drivers_table.test.js` (FR-001), `test/drivers_parsers.test.js` (FR-002), `test/drivers_launch.test.js` (FR-003 and FR-004). Vendor CLIs are fakes: executables written to a temporary directory that is put first on PATH.

## Areas of concern

- **Real login used by mistake.** A test could run a real vendor CLI and pick up a subscription login. Mitigation: every launch test puts a fake executable first on a temporary PATH, and no test calls a vendor binary found elsewhere.
- **Key variable names.** The plan names `ANTHROPIC_API_KEY` for `claude -p`. The key names for the other three vendors are not in the plan. Mitigation: each row cites the doc that names its key variables, and the table test fails if a row has none.
- **Binary outside the project.** A binary of the same name may sit earlier on PATH. Mitigation: FR-003 checks the resolved path, and the launcher passes no project-relative binary path.
- **Raw lines may hold secrets.** A `raw` event keeps the original text. Mitigation: wave 1 has no caller and no UI, so nothing shows a raw line yet. Redaction is a later-wave requirement (plan section 11, FR-008) and must land before any raw line is shown.
- **Malformed input.** Parsers see output from an external program. Mitigation: FR-002 requires that no call throws, and the parser returns `raw` for anything it cannot read.
- **Compliance refusals are later.** The probe that refuses subscription mode when `CI=true`, and the credential-file tests, belong to a later wave (plan section 11). Wave 1 covers the launch rules in FR-003 only.

## Clarifications

- 2026-11-29: Q which fields must a driver row carry → A `id`, `bin`, `versionArgv`, `auth` (the login modes the row allows), `scrub` (the key variables removed in subscription mode), `argv` (builds the argument list), `parser`, `forbiddenFlags`, `observes` (which of tokens, cost, turns and model the output reports) and `docs` (a source link and the date it was read).
- 2026-11-29: Q which flags count as permission bypass → A Claude Code: `--bare` and `--dangerously-skip-permissions`. Codex: the `danger-full-access` sandbox value. Gemini CLI: `--yolo` and `--approval-mode=yolo`. Each row lists its own in `forbiddenFlags`, with the doc it came from. Kimi: taken from how `src/portable_team.js` launches it; anything not confirmed by a doc is marked unverified in the row.
- 2026-11-29: Q which doc gives each stream format → A Claude Code: the headless page (`--output-format stream-json`). Codex: the non-interactive page (`codex exec --json`). Gemini CLI: the headless page and CLI reference. Kimi has no confirmed JSON stream, so its parser maps plain lines to `text` and `raw`.
- 2026-11-29: Q which key variables are scrubbed → A Claude Code: `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`. Codex: `CODEX_API_KEY` and `OPENAI_API_KEY`. Gemini CLI allows only the API-key mode in this wave, so nothing is scrubbed for it.
- 2026-11-29: Q what did the independent review change → A the child PATH keeps only absolute entries that exist outside the project (an npm-installed CLI starts through `env node`, so a planted `node` could otherwise run under the user's login); extra arguments are accepted only from a per-row allow-list `extraFlags`, checked by position, because a deny-list was bypassed by a prompt equal to a forbidden value; the Kimi row carries a `refuse` reason and does not launch, because its print mode approves tool calls on its own.

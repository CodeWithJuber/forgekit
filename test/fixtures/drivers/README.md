# Driver fixtures

One recorded output stream per vendor CLI, used by `test/drivers_parsers.test.js` and
`test/drivers_launch.test.js`. Every line comes from the vendor's own documentation, read on
2026-11-29. No line was recorded from a real CLI run, and no real login was used.

"Verbatim" means the line is copied character for character from the page. "Composed" means
the line was written for this fixture using only field names and values the page documents.

## codex.jsonl

- Source: <https://developers.openai.com/codex/noninteractive.md> (read 2026-11-29), section
  on `codex exec --json`.
- Lines 1-5: verbatim, the page's "Sample JSON stream".
- Line 6 (`{"type":"turn.failed"}`) and line 7 (`{"type":"error"}`): composed. The page lists
  `turn.failed` and `error` as event types but documents no other field for them.

## gemini.jsonl

- Current page: <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
  (also served at <https://geminicli.com/docs/cli/headless.md>), read 2026-11-29. It lists the
  event types `init`, `message`, `tool_use`, `tool_result`, `error` and `result`, but no field
  names or sample lines.
- Field names and sample lines: the same file in the vendor repo at commit `26f050ff10dd`
  (2025-12-01), <https://raw.githubusercontent.com/google-gemini/gemini-cli/26f050ff10dd/docs/cli/headless.md>,
  section "Example output", read 2026-11-29. Later commits shortened the page; the newest notes
  per-model token usage in the `result` event without naming its fields.
- Lines 1-6: verbatim, that page's "Example output".
- Line 7 (`error` with `timestamp`): composed. No field of the `error` event is documented
  besides the shared `type` and `timestamp`.

## claude-code.jsonl

- Sources, read 2026-11-29: <https://code.claude.com/docs/en/headless.md> (stream-json,
  `system/init`, `system/api_retry` field table, `stream_event` text deltas via
  `.event.delta.type == "text_delta"` and `.event.delta.text`) and the Agent SDK message
  reference it links, <https://code.claude.com/docs/en/agent-sdk/typescript.md>
  (`SDKSystemMessage`, `SDKAssistantMessage`, `SDKUserMessage`, `SDKPartialAssistantMessage`,
  `SDKResultMessage`). Content blocks (`text`, `tool_use`, `tool_result`) and the
  `content_block_delta` event follow the Anthropic Messages API types those pages link.
- All lines are composed; neither page has a verbatim sample line. Values (ids, counts, cost)
  are made up. The `init` line leaves out the credential-source field on purpose, and its
  `model` value is the alias `sonnet`, not a model id.

## kimi.txt

- Source: <https://raw.githubusercontent.com/MoonshotAI/kimi-code/main/docs/en/reference/kimi-command.md>
  (read 2026-11-29): `kimi --prompt <prompt> --output-format text` prints the assistant output
  to stdout. The page does not document what a text-mode line looks like.
- All lines are composed plain text, including one blank line. The launch shape matches
  `src/portable_team.js`. The older Python Kimi CLI
  (<https://github.com/MoonshotAI/kimi-cli>) is archived and replaced by Kimi Code CLI.

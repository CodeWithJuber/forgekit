### Added

- **forge-cortex serves skills, prompts and resources.** The skills the package ships
  (`global/tools/<name>/SKILL.md`) and the project's `.claude/skills` are listed through the MCP
  skills extension (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`), each with its
  frontmatter and a manifest of every file's `skill://<name>/<path>` URI, sha256 digest and size.
  `resources/read` returns a file and `resources/list` lists them all; every skill is also a
  prompt whose message is the SKILL.md body, with an optional `task` argument appended as the
  goal. Reads stay inside the skill folder: `..`, empty segments, absolute paths and symlinks
  that leave the folder are refused with -32602. Handshake-era clients get the same methods, with
  the extension declared under `experimental`.
- **Long forge-cortex tools run as MCP tasks** for a client that declares the
  `io.modelcontextprotocol/tasks` extension: `predict_impact`, `substrate_check`,
  `preflight_check`, `rank_code`, `scope_files`, `collide_check`, `dep_check`, and
  `forge_evidence`/`forge_develop` when given `web` terms. The call returns a task at once and
  the tool runs in a worker thread (two at a time); `tasks/get` polls it, `tasks/cancel` stops it,
  and it expires 30 minutes after creation. The task's record (never its arguments or result) is
  written to `.forge/mcp-tasks/` before the handle is sent, so a restarted server reports an
  unfinished task as failed instead of unknown. Other clients get the synchronous answer, as
  before.
- **Check-ins before durable writes.** For a client that declares form elicitation,
  `forge_remember`, `forge_ledger_ratify`, `forge_ledger_retract` and `forge_tool_install` first
  answer `input_required` with a form that shows exactly what would be written. Accepting writes
  it; declining or cancelling writes nothing and returns an `isError` result. The `requestState`
  is HMAC-signed with a per-process key, bound to the tool, the exact arguments and the client,
  expires after ten minutes and is single-use, so a forged or replayed one is refused with
  -32602. Clients that do not declare elicitation, and every handshake-era client, keep the
  previous behaviour.

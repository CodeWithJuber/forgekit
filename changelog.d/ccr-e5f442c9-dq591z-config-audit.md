### Added

- **`forge scan --config`** audits the agent configuration this repo and this user already run
  with, by structure rather than as text. It reads `.claude/settings.json`,
  `.claude/settings.local.json`, `~/.claude/settings.json`, `.mcp.json`, the MCP servers in
  `~/.claude.json` (nothing else in that file), `.cursor/mcp.json` and `~/.cursor/mcp.json`,
  `.gemini/settings.json`, `~/.codex/config.toml` and `.vscode/mcp.json`; JSON with comments and
  trailing commas is accepted, and Codex TOML is read by a small built-in parser. It reports
  Claude Code permission rules that allow any shell command, an interpreter or network tool with
  a wildcard, writes outside the repository or reads of credential paths, bypass mode, and an
  allow that a deny overrides; hook, `statusLine`, `apiKeyHelper` and Codex `notify` commands that
  pipe a download into a shell, evaluate fetched content, decode a payload and run it, reach the
  network, or use a world-writable path; MCP servers started through `npx`, `uvx`, `bunx` or
  `pnpm dlx` without an exact version, through a shell that downloads, over plain `http://` to a
  non-loopback host, or with a literal credential in `env`, `headers` or `args`; one server name
  defined twice for the same agent with different commands; literal credentials in settings
  `env` blocks; and a `settings.local.json`, or a file holding a credential, that git does not
  ignore. Each finding has a stable id, a severity, the file and JSON pointer of the entry, the
  value as evidence with any secret cut to its first four characters, why it matters and how to
  fix it. The verdict is block (a critical finding, exit 2), warn (a high one, exit 1) or pass
  (exit 0); `--json` prints the whole result. Nothing is written and nothing a config names is run.

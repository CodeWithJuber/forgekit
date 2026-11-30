# Spec: Chrome DevTools MCP integration

## Requirements

- **FR-001**: `INTEGRATIONS.devtools` exists, after `playwright`, with `server: { command: "npx", args: ["-y", "chrome-devtools-mcp@1.14.0", "--no-usage-statistics", "--no-performance-crux", "--isolated"] }`. The version is an exact release; `latest` and ranges are rejected by a test.
- **FR-002**: `pkg` is `chrome-devtools-mcp@1.14.0`, equal to the package argument in `server.args`.
- **FR-003**: `network` says that it downloads the package, launches Chrome, visits pages the agent chooses, and that with these flags no usage statistics are sent and no CrUX lookups are made.
- **FR-004**: `why` names performance traces, network requests, console errors with source-mapped stacks, and screenshots.
- **FR-005**: `listIntegrations()` includes `devtools`; `context7` and `playwright` are unchanged.

## Design

One new object in the `INTEGRATIONS` table; no other code changes, because `add`, `plan`, `remove`
and sync read the table generically.

**Flags, verified against the project documentation (fetched 2026-11-30):**

- `--no-usage-statistics` / `--usage-statistics=false`: usage statistics are on by default; also
  off when `CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS` or `CI` is set (README,
  https://github.com/ChromeDevTools/chrome-devtools-mcp; docs/configuration.md `--usageStatistics`).
- `--no-performance-crux`: stops performance tools sending trace URLs to the Google CrUX API; on by
  default (same sources, `--performanceCrux`).
- `--isolated`: boolean, default false, "creates a temporary user-data-dir that is automatically
  cleaned up after the browser is closed" (docs/configuration.md). Used so the agent never opens
  the person's default profile under `~/.cache/chrome-devtools-mcp/chrome-profile`, matching the
  `--isolated` already on the `playwright` entry.
- `--slim` is NOT used: it reduces the tools to navigation, script execution and screenshots, which
  removes the performance and network tools that are the reason to add this server.

**Version.** `npm view chrome-devtools-mcp version` gave 1.14.0 (registry modified 2026-11-24),
license Apache-2.0 (README and registry). `forge vet npm:chrome-devtools-mcp` reported ok, 67 versions.

## Areas of concern

- **Update checks.** The server checks the npm registry for newer versions; the only documented
  switch is the environment variable `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS`, which a server entry
  here does not set. Stated in `network`? No: it is a version lookup, not page or user data.
- **Browser content exposure.** The README warns that MCP clients can inspect and modify browser
  content; the agent chooses the pages. The `network` line says so.
- **Flag drift.** A future release could rename a flag. The pin keeps the entry stable; an upgrade
  must re-check the flags against that version's documentation.

## Clarifications

- 2026-11-30: Q isolated profile flag exists? -> A yes, `--isolated`, documented in docs/configuration.md.
- 2026-11-30: Q integration name -> A `devtools`, short like `playwright`; the package name is in `pkg`.

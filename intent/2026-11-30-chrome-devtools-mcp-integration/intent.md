---
title: Chrome DevTools MCP integration
source: idea
status: draft
date: 2026-11-30
---

# Chrome DevTools MCP integration

## Problem
`INTEGRATIONS` in `src/integrations.js` offers two optional MCP servers: `context7` (library docs)
and `playwright` (browser automation and UI tests). Neither gives an agent what DevTools gives a
person: performance traces, the network request list, console errors with source-mapped stacks.
The official `ChromeDevTools/chrome-devtools-mcp` does, but its defaults are not private: it sends
usage statistics to Google and sends trace URLs to the Google CrUX API unless told not to
(README, "Usage statistics" and "CrUX"). A hand-written `.mcp.json` entry would get those defaults.

## Proposed outcome
`forge integrations add devtools` writes a pinned `chrome-devtools-mcp` server entry that has usage
statistics and CrUX lookups switched off and uses a temporary browser profile. The listing and the
confirmation text say plainly that it launches Chrome and visits pages the agent chooses. Measured by
`test/integrations_devtools.test.js`, which fails on the current code.

## Affected users and systems
Anyone who runs `forge integrations list` or `add`. Code: the `INTEGRATIONS` table in
`src/integrations.js`, plus one new test. Existing entries are unchanged.

## Constraints
- Zero runtime dependencies; the entry only names an `npx` package, as `playwright` does.
- Exact version pin, never `@latest` or a range.
- Existing `context7` and `playwright` entries stay byte-identical.
- Docs, the guide and the changelog are updated by the coordinator, not in this unit.

## Open questions
none

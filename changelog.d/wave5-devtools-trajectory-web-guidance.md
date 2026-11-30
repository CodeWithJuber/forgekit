### Added

- **`forge harness expect RUN_ID expected.json`** checks that a recorded run called the tools it
  was expected to, in `exact`, `in-order` or `any-order` mode (as in Vertex AI's trajectory
  metrics), with optional steps and argument matchers, and exits 1 when it does not pass. Match
  patterns run on forgekit's own linear-time matcher for a regular-expression subset, so no
  pattern can hang the check; backreferences, lookaround and flags are refused by name. Denied
  calls and the loop's own advisor consultations are left out, unreadable arguments fail an
  argument check, and a missing or pruned run is an error. `src/trajectory.js`.
- **`forge integrations add devtools`**: Google's Chrome DevTools MCP server
  (`chrome-devtools-mcp@1.14.0`) for performance traces, network requests, console errors and
  screenshots. It starts with a temporary profile (`--isolated`) and with usage statistics and
  CrUX lookups off. It still checks the npm registry for updates now and then; set
  `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS` to stop that.
- **`forge skills add modern-web`**: Chrome's modern-web-guidance pack, pinned to commit
  `2b4aa13` (tag v1.0.2), with the `modern-web-guidance` and `chrome-extensions` skills. The pin
  covers the guidance text only: the main skill runs `npx -y modern-web-guidance@latest`, which
  is outside the pin and the skill gate.

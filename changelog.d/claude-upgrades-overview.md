### Added

- **Planted instructions are flagged where the agent reads them.**
  - A new advisory `injection-watch` guard runs after `Read`, `WebFetch` and MCP tools. It adds a
    factual note next to a result whose text is written to steer an AI agent, and never blocks or
    rewrites it. A shell prefilter skips Node for ordinary output.
  - The patterns moved to `src/injection.js`, shared with `forge crawl`. They now catch forged turn
    markers: a system-reminder tag, ChatML and Llama turn tokens, and "Human:" / "Assistant:" turns.
    They also catch "ignore your rules" phrasing.
  - Motivated by qybaihe/bla (MIT), a tool that plants such text in release files; nothing of its
    code was used.
- **`forge release-check <dir>`** (Labs) reads a build or publish folder offline and reports, by
  path and count, what it would leak:
  - source maps carrying the original source (also inlined), and `sourceMappingURL` lines;
  - environment files, private keys and key stores, and registry tokens;
  - debug symbols and a `.git` folder;
  - credential-shaped strings.

  It never prints a secret and exits 1 on an error. Add it to `ship.checks` to run it in
  `forge ship`.
- **Two worked AI operating-system guides** for the `ai-os-designer` skill: a research desk
  (cited client briefs with a separate checker) and a support desk (triage, help-centre answers,
  queue watch, with people approving every billing, deletion and outage reply). Both pass
  `forge aios check`, and a test keeps them passing. Tools are named by kind, never by vendor.

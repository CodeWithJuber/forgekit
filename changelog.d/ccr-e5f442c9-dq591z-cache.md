### Added

- **`forge cache [report]`: prompt-cache efficiency from this project's Claude Code logs.** Over
  `--days N` (default 7) it reports, per session and in total: the hit ratio, cache reads over
  all input tokens (reads + writes + uncached); the dollars paid against the same tokens priced
  uncached, and the difference saved; and the prefill/decode split, input-side against output
  tokens, as shares of tokens and of cost. Prices are the published per-token rates with the
  existing cache ratios (write 1.25× input for 5 minutes, 2× for 1 hour, read 0.1×); a model no
  price list knows is counted in tokens and left out of every dollar figure. Subagent
  transcripts count with their session, but their turns form chains of their own.
- **Cache-busting turns, each with a likely cause.** A turn is a bust when it writes more than
  max(2× the chain's running median write, 5,000 tokens) and reads less than half of what the
  cache held after the turn before (that turn's reads plus writes). Each bust is reported with
  its time, turn number, the tokens re-written, what they cost, how much more that is than
  reading them back, and its cause: a compaction (Claude Code's `compact_boundary` line, the
  `isCompactSummary` message or the older `summary` line), a model switch, a pause longer than
  the TTL of the last cache write, or else an unexplained prefix change, which points to
  `forge cache prefix`.
- **`forge cache prefix`: a stable-prefix check of the instruction files sync writes.** It plans
  AGENTS.md, CLAUDE.md and Continue's managed rules copy byte for byte as `forge sync` would
  write them, splits them at headings, and marks a section volatile when two renders on the same
  day differ, when it changes with the date alone (rendered for the next day and a week on), when
  it is learned text (earned guides, project memory, lessons), or when it holds a timestamp, a
  date, relative time, "recent commits", a commit hash or a running count. It reports each file's
  stable-prefix bytes (≈ tokens) and hash, and keeps them in `.forge/cache/prefix.json` so the
  next run says whether the prefix changed and which sections did.
- **`forge_cache` MCP tool**: the report, or the prefix check with `form: "prefix"`, as JSON.
  Both CLI forms take `--json`.

### Changed

- **AGENTS.md keeps its stable rules ahead of what the repo learns.** Earned guides now follow
  the legacy `.forge/rules.json` and `config.rules` sections, before project memory and lessons.
  The `forge:sync:<hash>` marker in each generated header (AGENTS.md block, CLAUDE.md, Continue's
  rules copy, `.aider.conf.yml`, `.gemini/settings.json`) now hashes the rule sections only, so a
  learned fact or lesson changes the end of AGENTS.md and leaves the header, CLAUDE.md and the
  other marker files as they were. In a repo with learned text the next sync rewrites that header
  line once.
- **The lessons in AGENTS.md are listed by id.** The top lessons are still chosen by confidence,
  but a confirmation that only reorders them leaves AGENTS.md byte-identical. The session-start
  block still lists them by confidence.

### Fixed

- **The log-based spend estimate counts subagent spend.** `estimateSpendFromLogs`, the fallback
  behind `forge cost`, `forge budget`, `forge recap` and sprint spend, read only each project
  folder's session files and missed the subagent transcripts Claude Code writes under
  `<session>/subagents/`. It now counts them with their session.

### Added

- **The MCP server speaks more of revision 2026-07-28.**
  - **Tool annotations.** Every tool now has a `title` and `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`, so hosts can run read-only calls in parallel.
  - **A check-in before a changing tool.** `forge_tool_install`, `forge_ledger_ratify`, `forge_ledger_retract` and `forge_harness_run` ask a client that can show forms for a yes/no answer first (`resultType: "input_required"`). The signed `requestState` is bound to the same arguments and expires after five minutes.
  - **Tasks extension.** `forge_harness_run` comes back as a task for clients that opt in, with `tasks/get`, `tasks/update` and `tasks/cancel`.
  - **Skills extension (SEP-2640).** The plugin's skills are served through `skills/list`, `skills/get` and `resources/read` as `skill://<name>/<file>`. Handshake-era hosts other than Claude Code get them as `prompts/list` and `prompts/get`.
- **`forge_batch` MCP tool** runs up to ten read-only forge-cortex tools in one call and refuses write tools.
- **Claude Code Code Mode support.**
  - **`forge codemode [status|on|off]`** (Labs) reports whether Code Mode would start here, naming the documented blockers, and writes `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` in `~/.claude/settings.json` with a backup.
  - **`secret-redact` now matches `REPL`**, Code Mode's tool. When it redacts a script's output it also drops `uncutOutputNote`, the path to the untruncated output.
  - **`protect-paths` checks a Code Mode script's shell commands** (`` $`…` `` templates) before the script runs.
  - **The prompt hooks ignore `poll_event` deliveries**, which is how Claude Code before v2.1.328 passed background code output to `UserPromptSubmit`.
  - **The crew agents list `REPL`** in their tools, so they use Code Mode when it is on.
- **`forge advisor test`** makes one live Messages API call with the configured main/advisor pair and the advisor tool (beta `advisor-tool-2026-03-01`). It reports `ok`, `refused` (exit 1) or `unverified`.
- **`forge ship`** (Labs) gets a committed branch to a pull request with green checks on any host. It refuses the base branch, uncommitted changes, a secret in the commits (by the commit gate's own rule) and a verify that is not PASS. It pushes without force and opens or reuses the PR. `--watch` waits for the checks through `gh pr view --json statusCheckRollup` and saves each failing check's redacted log tail to `.forge/ship/pr-<n>.md`. It never commits and never merges.
- **A steward skill for Claude Code's `/ship`.** `forge sync` writes `.claude/skills/steward/SKILL.md` (forge-owned between markers) asking `/ship`, `/steward` and PR Steward watches to run `forge verify` and `forge precommit` before each push, since watch pushes skip git hooks. A new `forge-ship` skill drives the same loop on other hosts.
- **`forge recap`** (Labs) summarizes a month of Claude Code sessions on this repo from the local transcripts: sessions, active days and hours, prompts, tool calls, and model mix with an estimated cost, beside commits, verify verdicts, ledger claims and decisions. `--html` writes a static page.
- **`forge sheet export`** (Labs) writes a forgekit dataset (recap, sessions, spend, verify, ledger, decisions) as RFC 4180 CSV or TSV for Claude Sheets, Google Sheets or Excel. Text cells that look like formulas get a leading `'`.
- **`forge data`** (Labs) keeps named views over those datasets (count, sum or average per group over a recent window) in `.forge/data-views.json`. `certify` records who approved a view and a hash of its spec, and any change drops the badge. `forge dash` has a new **Data views** page that computes them live.
- **`forge board`** (Labs) turns the impact graph of a symbol or file, or the decision log, into JSON Canvas 1.0 or a Mermaid flowchart.
- **`forge dash` is installable as a desktop app.** It serves a web app manifest and 192/512 px icons drawn in code, its CSP allows `manifest-src 'self'`, and the page shows **Install app** when the browser can install it. No service worker caches the token-bearing page.
- **`forge meeting import`** (Labs) reads a WebVTT, SRT, Markdown or text transcript (such as a Claude Meetings export), finds decisions and action items, and records each as an unratified ledger claim citing its file, line and speaker. A new `meeting-ledger` skill does the same through the Claude Meetings connector.
- **Five method packs, 32 methods, ship as plugin skills.** `writing-voice` (humanizer and voice with its measurable design, messages and talks, replies for limited attention), `work-method` (eleven methods from clarifying a request to sizing the process), `change-safety` (security issues with a scanners table, impact analysis, breaking changes in stages), `ai-limits` (hallucination, memory, tokens, context) and `founder-methods` (eleven methods from role fit to choosing where to build). Each `SKILL.md` routes a situation to one method file and names the forge command that does the mechanical part; each method has principles, limits, tagged steps, a checklist, failure modes and an example. A test checks the links and structure and keeps the wording generic.
- **`forge humanize`** (Labs) measures a draft against the humanizer method: decoration, idle sentences, claim backing against a facts file, reader fit and distance from the author's own voice. `audit` lists each claim as backed or not, with questions for the author; `calibrate` stores the author's profile in `.forge/voice-profile.json`; `rewrite` runs up to three passes where a model proposes typed edits and code accepts only those that add no claim, keep the backed ones and do not lengthen the text. Load uses the `FORGE_EMBED` provider when set, else term-frequency cosine; claim backing is lexical unless `--llm`.
- **Direct LLM calls can carry the advisor tool.** `buildHttpRunner({ advisor })` and `callWithAdvisor()` in `src/llm.js` resume a `pause_turn`, and fall back to a plain call when the API refuses the pair.

### Changed

- **Handshake-era MCP clients also see the additions.** `tools/list` now includes `forge_batch` and annotations on every tool for every client, and hosts other than Claude Code get the `prompts` capability. Tool behaviour for those clients is otherwise unchanged.

- **The spend estimate reads Claude Code's transcripts from `CLAUDE_CONFIG_DIR`** when it is set, as Claude Code does, instead of always `~/.claude`.

- **The fable tier is now Claude Fable 5.2** (`claude-fable-5-2`, $8/$40 per million tokens, from Anthropic's pricing page on 2026-11-28).
- **The advisor pairing table matches Claude Code's of 2026-11-28.** It adds Fable 5.2 and Mythos 5.2, and Haiku 5.5, which ranks with Sonnet 5 and can advise by its full id. The `haiku` and `mythos` aliases are refused as an advisor, since Claude Code accepts only `sonnet`, `opus` and `fable`.
- **`forge advisor set fable`** now prints the usage-credits note: on some plans Claude Code runs without a Fable advisor until `/model fable` is accepted once.

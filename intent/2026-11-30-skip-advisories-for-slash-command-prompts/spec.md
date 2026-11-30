# Spec: Skip advisories for slash-command prompts

## Requirements

- **FR-001**: A new leaf module `src/prompt_wrappers.js` that imports nothing is the single source of the wrapper-tag list and the slash-command parsing. `src/cortex_hook_main.js` and `src/deja.js` both use it, and their old private lists are removed. Measured by unit tests of the module and a grep showing no other wrapper list.
- **FR-002**: A prompt that is a slash command with no arguments produces no advisory, no evidence block and no déjà vu line. A slash command with arguments is advised on its arguments only (the command name is not part of the task text). Both forms are covered: the raw form (`/name` or `/plugin:name`, optional arguments) and the expanded form (`<command-message>` and `<command-name>/…</command-name>`, optional `<command-args>`). Measured by unit tests and an end-to-end run of the real preflight hook entry.
- **FR-003**: Every wrapper in the union of the two old lists (task-notification, system-reminder, wake, agent-message, local-command-stdout, local-command-stderr, command-name, command-message, and the `[SYSTEM NOTIFICATION` marker) is skipped by every UserPromptSubmit producer. Ordinary prompts, including ones that mention a path such as `/src/x.js` or start with a slash in a sentence such as "/ is the root", are advised exactly as before. Measured by unit tests.
- **FR-004**: No new static import of a heavy module enters `src/cortex_hook_main.js`; the only new import is the leaf module. Measured by `test/hook_latency.test.js` passing unchanged.

## Design

Form confirmed: the Claude Code hooks reference (UserPromptSubmit input, https://code.claude.com/docs/en/hooks#userpromptsubmit-input) says a typed skill or command reaches the hook "as you typed it rather than the expanded skill content", so the raw form is the real one. The expanded form is handled too, because the old deja list already named `command-name` and `command-message` and a transcript replay could carry it.

`src/prompt_wrappers.js` exports `isWrapperPrompt(text)` (leading wrapper tag or `[SYSTEM NOTIFICATION`) and `slashCommand(text)`, which returns `null` for anything that is not a slash command, else `{ name, args }`. A raw slash command is `/` followed by a name of letters, digits, `_`, `-`, `:` or `.` (starting with a letter or digit), then end of text or whitespace. A name containing `/` (a path) or a lone `/` followed by a space is not a command. `promptTask(text)` returns the text to advise on: `""` for a wrapper or a bare command, the arguments for a command with arguments, else the trimmed text.

`src/cortex_hook_main.js` preflight computes `promptTask(hook.prompt)` once and uses it in place of `hook.prompt` for every producer (substrate, intent card, déjà vu, advisor, adoption, evidence); an empty task yields no advisory. The harness instruction still emits for a bare command, like for a dialogue turn. The prompt mode's first-request recording uses the same skip. `src/deja.js` `isHarnessPrompt` and `dejaAdvisory` use the module, so a slash command is not minted into a session summary or matched.

Other UserPromptSubmit producers found in `hooks/hooks.json`: `cortex.sh prompt` (logs an event, no output), `cortex.sh preflight` (the advisories above), `quota-watch.sh prompt` (a factual usage-window note when a window is 70% or more full; not task advice, in `global/guards/quota-watch.mjs`, not changed here).

## Areas of concern

- A prompt like "/ is the root" or "/src/x.js is broken" must not be treated as a command: the name pattern excludes `/` and requires whitespace or end after the name. Covered by tests.
- Latency: the leaf module has no imports and runs a few regexes. Covered by `test/hook_latency.test.js`.
- A user who types a slash command with prose arguments still gets advice on the prose. Covered by tests.
- Fail-safe: the hook still exits 0 on any error.

## Clarifications

- 2026-11-30: Q What does a slash command look like to a UserPromptSubmit hook? → A The raw typed line, per the Claude Code hooks reference; the expanded form is also handled.

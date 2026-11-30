# Spec: loud unconfined runs and a local-only dashboard

## Requirements
- FR-001 `unconfinedWarning({what, reason})` returns a multi-line text naming what runs unconfined,
  that it has the user's network, credentials and write access, the install line, and `--sandbox required`.
- FR-002 `dryRun(..., {onUnconfined})` calls `onUnconfined(warning)` once, after the sandbox decision
  and before the tests are spawned, only when the run is unconfined (no runtime, or mode `off`).
  It is not called for a confined run, nor when mode `required` refuses.
- FR-003 `forge imagine --run` in human mode passes `onUnconfined` that writes to stderr; in `--json`
  mode nothing extra is written.
- FR-004 The dry-run result has `sandbox: "unconfined"` plus `sandboxReason`, or `sandbox: "confined"`;
  the existing `isolation` object is unchanged.
- FR-005 `forge doctor` has a "sandbox runtime" row: ok when `srt` is found, warn with the install line
  when missing (`sandboxRow(found)` exported).
- FR-006 `serve()` throws, naming `allowRemote` and what is exposed, when the host is not loopback
  (127.0.0.1, localhost, ::1, bracketed forms accepted) and `allowRemote !== true`.
- FR-007 With `allowRemote: true` and a non-loopback host, `serve()` calls its `warn` (default
  `console.error`) once with a message naming the read APIs, the page and its write token; behaviour
  is otherwise unchanged.
- FR-008 Loopback hosts behave as before and emit no warning.
- FR-009 Doctor's claude-CLI warning lists `OPENROUTER_API_KEY` (name only).

## Areas of concern
- `auto` remains the default; no existing sandbox behaviour changes besides the added output.
- No secret values are printed.

## Clarifications
- "off" is also unconfined, so it also warns (the user chose it, the warning is still accurate).
- No source of outside facts is used beyond the existing install line in `src/sandbox.js`.

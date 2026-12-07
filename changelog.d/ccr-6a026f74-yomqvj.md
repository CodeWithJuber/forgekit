### Added

- **`squeeze` is built as a package, not published:** `@codewithjuber/squeeze` is forge's
  `squeeze` as `squeeze [run]|recall|gain|rewrite|discover`, with the generic rules, the
  per-command filters, the rewrite decision and the recall store and savings ledger as a library.
  It is a Claude Code plugin with one skill that tells the agent when to run a command through
  `squeeze -- <command>`. The agent hook (`FORGE_SQUEEZE_HOOK`) stays in forgekit. In the package,
  `squeeze discover` ends with "Run them as `squeeze -- <command>`" instead of the hook hint, and
  the state folder is `.squeeze/squeeze/`.

### Changed

- **The squeeze hook has its own module.** `hookRewrite` and `claudeRewriteReply` (and
  `squeezeHookEnabled`) moved from `src/squeeze_rewrite.js` to `src/squeeze_hook.js`, the only
  squeeze file that reads the agent table in `src/hosts.js`, and the `squeeze` registry entry
  moved to `src/commands_squeeze.js`. `forge squeeze` prints what it printed before: every form
  was run before and after the change and the outputs compared byte for byte. The one difference
  is on purpose: `forge squeeze` with nothing to run now starts its refusal with
  `forge squeeze:`, like its other refusals.

### Added

- **`forge skills`: skill packs, pinned to one commit, scanned, installed for every agent.**
  `forge skills add <owner/repo>@<commit>` fetches exactly that commit with `git` (shallow,
  blobless, a timeout, no prompts, hooks or submodules, only the source's https transport). It
  checks out only the skill folders, requires `HEAD` to equal the pin and every checked-out
  file to hash to the commit's own blob, and reads each `skills/<name>/SKILL.md` (or
  `<name>/SKILL.md` at the root). `@<branch>` is resolved to the commit it names, and that
  commit is what gets recorded; an abbreviated or upper-case commit is refused rather than
  read as a branch. Only github.com is fetched unless `--allow-host <host>` names another.
  Git runs apart from the caller's own git setup: it inherits only `PATH`, `HOME`, the temp
  dir, the locale, the Windows basics and the proxy and CA-bundle variables, never `GIT_DIR` or
  any other `GIT_*` variable, and reads no system or global gitconfig (so no `url.*.insteadOf`,
  credential helper or filter of the caller's applies).
- **`forge skills add gemini`: Google's gemini-skills as the first curated pack**
  (`google-gemini/gemini-skills@c4d0c62c1240e08a90546186bf320600ab6a039a`, Apache-2.0, the
  default-branch head on 2026-11-18, since the repository publishes no tags):
  `gemini-api-dev`, `gemini-api-cli`, `gemini-live-api-dev` and `gemini-omni-flash-api`.
- **Every file is scanned by the skill-gate before it is installed.** `SKILL.md` goes through
  the full gate (`forge scan`), every other text file through its heuristic, one finding per
  matching line. A critical finding blocks the skill and is printed with its file and line. An
  install line that pipes a remote script into a shell (`curl … | bash`, `wget … | sh`) blocks
  too, until `--accept-risk <skill>`; a binary file, which the scan cannot read, until
  `--accept-risk <skill>:binary`, and it is never installed executable. Each acceptance is
  recorded in the lock with the SHA-256 of the exact line or file, so a new or changed one
  asks again. `gemini-api-cli`'s own install line is the first case.
- **Refused before anything is written:** frontmatter that breaks the Agent Skills rules
  (`name` lowercase, digits and single hyphens, at most 64 characters, matching its folder;
  `description` required, at most 1,024); a symbolic link or submodule inside a skill; a path
  that could leave its skill folder (the whole pack); two paths that differ only in case; a
  pack over 10 MB or 2,000 files; a folder that exists but was not installed by
  `forge skills`.
- **One copy per skills folder, for every wired agent.** `.claude/skills/<name>/` for Claude
  Code; `.agents/skills/<name>/` for Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Pi,
  Kimi Code and Hermes Agent. The agents are the tools `forge init` recorded (else the hook
  hosts, else the agents detected), narrowed by `--host`. Files are copied, never linked, with
  the upstream `LICENSE` and a `SOURCE.md` naming the repository, commit, path and licence.
- **`.forge/skills.lock.json`, meant to be committed:** per skill, the source repository, ref,
  commit and path, the licence (the skill's `license`, `plugin.json`/`package.json`, or the
  `LICENSE` text), the hosts and folders, the SHA-256 of every installed file, accepted risks,
  high findings and the install time. It is checked on every read: an entry whose folder is
  not `<a skills folder>/<name>`, or whose host, repository, commit, paths or digests break
  the same rules, is refused, so an edit to the committed lock cannot point `remove` or
  `update` at another folder or host.
- **`forge skills list`** re-hashes every installed copy and reports changed, added and deleted
  files as drift (exit 1). **`forge skills update [<skill>|gemini] [--to <commit|branch>]
  [--yes | --dry-run]`** re-fetches at the new pin and prints the files that would change and
  the new scan findings; it applies them only with `--yes` or a yes at an interactive
  terminal, and otherwise writes nothing and exits 1. It never overwrites local changes and
  names, without installing, a skill new upstream. **`forge skills remove <skill>`** deletes only the folders the lock says it
  installed (`--force` when their files changed); a skill a person wrote is never touched.

### Changed

- The skill-gate's heuristic findings carry a stable rule `id` (`curl-pipe-shell`,
  `prompt-injection`, `credential-exfil`, …) beside `sev` and `msg`, so a caller can tell one
  class of finding from another.
- `FORGE_NET_TESTS=1` now survives the test suite's environment scrub: it runs the tests that
  reach a real network host (today, the fetch of the real Gemini pack), which are skipped
  without it.

// forge commands — the CLI's command surface as DATA. cli.js renders --help from
// this table and docs_check.js reconciles README/GUIDE against it, so a command can
// no longer ship (or disappear) without the docs check noticing.
//
// An entry is EITHER a one-line summary string OR a rich object
// `{summary, usage?, flags?, examples?, env?, exit?, strict?, subcommands?, defaultSub?}` —
// both coexist permanently. A flag object may carry `for` (the subcommands it applies to),
// `values` (an enumeration), `int` ({min, max}), `multiple` (repeatable) and `requires`
// (another flag it only makes sense with); src/cli/args.js enforces them for strict entries. Read a
// summary via commandSummary(name) (printHelp is the only value-reader), and the full
// per-command help via commandHelp(name). docs_check only reads Object.keys(COMMANDS),
// so migrating a value from string to object never affects the docs reconciler.
import { CERTIFY_COMMAND } from "./commands_certify.js";
/**
 * @typedef {{flag: string, desc: string, for?: string[], values?: string[],
 *   int?: {min?: number, max?: number}, multiple?: boolean, requires?: string}} FlagEntry
 */

export const COMMANDS = {
  relay: {
    summary:
      "synchronize encrypted workspace evidence through a private relay that stores only ciphertext",
    usage:
      "forge relay configure --full-workspace [--include-ignored] --url <origin> --tenant <id> --workspace <id> --token-env <variable> --key-env <variable> | preview [--include-ignored] | push [--replace-remote --confirm] | watch [--interval <seconds>] | status [--remote] | list [--revision <id>] | read <path> [--revision <id>] [--json] | logout | delete --confirm | serve --config <server.json>",
    strict: true,
    subcommands: [
      "configure",
      "preview",
      "push",
      "watch",
      "status",
      "list",
      "read",
      "logout",
      "delete",
      "serve",
      "help",
    ],
    defaultSub: "help",
    flags: [
      {
        flag: "--full-workspace",
        for: ["configure"],
        desc: "required: confirms that project files and recorded sessions, prompts, traces and repo memory are included",
      },
      {
        flag: "--include-ignored",
        for: ["configure", "preview"],
        desc: "also include files Git ignores (secrets are still redacted)",
      },
      {
        flag: "--url <origin>",
        for: ["configure"],
        desc: "the relay's origin, https in production",
      },
      { flag: "--tenant <id>", for: ["configure"], desc: "the tenant this workspace belongs to" },
      {
        flag: "--workspace <id>",
        for: ["configure"],
        desc: "the workspace ID; a new key generation needs a new ID",
      },
      {
        flag: "--token-env <variable>",
        for: ["configure"],
        desc: "the environment variable that holds this device's scoped bearer credential (the name is stored, never the value)",
      },
      {
        flag: "--key-env <variable>",
        for: ["configure"],
        desc: "the environment variable that holds the workspace encryption key: 32 random bytes, standard base64",
      },
      {
        flag: "--replace-remote",
        for: ["push"],
        desc: "rebuild the baseline from what the relay holds now, dropping a pending upload (needs --confirm)",
      },
      {
        flag: "--confirm",
        for: ["push", "delete"],
        desc: "confirm --replace-remote or a remote delete",
      },
      {
        flag: "--interval <seconds>",
        for: ["watch"],
        int: { min: 1, max: 86400 },
        desc: "seconds between pushes (default 30); failures back off up to 5 minutes",
      },
      {
        flag: "--remote",
        for: ["status"],
        desc: "also fetch and authenticate the relay's current revision, and compare it with this device's history",
      },
      {
        flag: "--revision <id>",
        for: ["list", "read"],
        desc: "require exactly this revision, received over an independent channel; without it the served revision is checked against what this device has seen",
      },
      {
        flag: "--path <path>",
        for: ["read"],
        desc: "the artifact to read, for a path that starts with a dash",
      },
      {
        flag: "--json",
        for: ["read", "preview"],
        desc: "read: print the verified artifact as JSON with its bytes in base64, instead of the raw bytes",
      },
      {
        flag: "--config <server.json>",
        for: ["serve"],
        desc: "the receiver's operator configuration",
      },
    ],
    env: [
      "FORGE_HOME   where enrollment, the encrypted queue and the revision history are kept (outside the project)",
    ],
    exit: [
      "0  done; every form prints JSON, except read without --json (the verified bytes) and serve",
      "1  refused or failed: no enrollment, authentication or validation failed, the relay served an older or forked revision than this device has seen, the relay could not be reached, HTTP 4xx/5xx, or a usage error",
    ],
    examples: [
      "forge relay configure --full-workspace --url https://relay.example.org --tenant team --workspace demo --token-env WORKSPACE_ACCESS --key-env WORKSPACE_RELAY_KEY",
      "forge relay push",
      "forge relay status --remote",
      'forge relay read README.md --revision "$EXPECTED_REVISION" --json',
    ],
  },
  cloud: {
    summary: "synchronize an enrolled workspace with its private dashboard",
    usage:
      "forge cloud configure --full-workspace [--include-ignored] --url <origin> --workspace <id> --token-env <variable> | preview [--include-ignored] [--json] | push [--replace-remote --confirm] | watch [--interval <seconds>] | status [--remote] | logout | delete --confirm | serve --config <server.json>",
    strict: true,
    subcommands: [
      "configure",
      "preview",
      "push",
      "watch",
      "status",
      "logout",
      "delete",
      "serve",
      "help",
    ],
    defaultSub: "help",
    flags: [
      {
        flag: "--full-workspace",
        for: ["configure"],
        desc: "required: confirms that project files and recorded sessions, prompts, traces and repo memory are included",
      },
      {
        flag: "--include-ignored",
        for: ["configure", "preview"],
        desc: "also include files Git ignores (secrets are still redacted)",
      },
      {
        flag: "--url <origin>",
        for: ["configure"],
        desc: "the dashboard's origin, https in production",
      },
      { flag: "--workspace <id>", for: ["configure"], desc: "the workspace ID on that dashboard" },
      {
        flag: "--token-env <variable>",
        for: ["configure"],
        desc: "the environment variable that holds this device's scoped bearer credential (the name is stored, never the value)",
      },
      {
        flag: "--replace-remote",
        for: ["push"],
        desc: "rebuild the baseline from what the dashboard holds now, dropping a pending upload (needs --confirm)",
      },
      {
        flag: "--confirm",
        for: ["push", "delete"],
        desc: "confirm --replace-remote or a remote delete",
      },
      {
        flag: "--interval <seconds>",
        for: ["watch"],
        int: { min: 1, max: 86400 },
        desc: "seconds between pushes (default 30); failures back off up to 5 minutes",
      },
      { flag: "--remote", for: ["status"], desc: "also fetch the dashboard's current revision" },
      {
        flag: "--json",
        for: ["preview"],
        desc: "accepted for symmetry; preview always prints JSON",
      },
      {
        flag: "--config <server.json>",
        for: ["serve"],
        desc: "the dashboard's operator configuration",
      },
    ],
    env: ["FORGE_HOME   where enrollment and the pending upload are kept (outside the project)"],
    exit: [
      "0  done; every form prints JSON except serve, which prints its address",
      "1  refused or failed: no enrollment, a pending upload outside its scope, the dashboard could not be reached, HTTP 4xx/5xx, or a usage error",
    ],
    examples: ["forge cloud status", "forge cloud preview", "forge cloud push"],
  },
  init: {
    summary:
      "scaffold this repo's config — emits the tools it uses (detected hosts, or --tools) from one shared source",
    usage:
      "forge init [--tools <list|all>] [--profile minimal|standard] [--no-settings | --settings-only | --remove-settings]",
    flags: [
      {
        flag: "--tools <list|all>",
        desc: "agent tools to emit config for, comma-separated (claude, cursor, gemini, codex, zed, vscode, aider, continue, windsurf, roo, openclaw, kimi, opencode, hermes, pi) or all. Defaults to the recorded selection or the tools detected in this repo. A repo with no tool markers starts with Claude Code. Recorded in .forge/forge.config.json so later syncs emit the same set.",
      },
      {
        flag: "--profile <minimal|standard>",
        desc: "policy profile: minimal = the five core-safety rules only; standard = the full pack (default). Legacy names (web-app, backend-service, library, regulated) are deprecated aliases of standard.",
      },
      {
        flag: "--no-settings",
        desc: "emit tool configs but don't touch ~/.claude/settings.json (the merge is GLOBAL — it affects all repos)",
      },
      {
        flag: "--settings-only",
        desc: "only merge hooks/permissions into settings (skip repo emit)",
      },
      {
        flag: "--remove-settings",
        desc: "reverse the merge — remove forge-managed hooks/permissions/statusline from ~/.claude/settings.json (backed up first)",
      },
      {
        flag: "--no-warm",
        desc: "skip warming the atlas cache (init pre-builds it so the first `forge impact` is a warm query instead of a cold graph build)",
      },
    ],
    examples: [
      "forge init",
      "forge init --tools claude,cursor",
      "forge init --profile minimal",
      "forge init --remove-settings",
    ],
  },
  sync: {
    summary: "recompile the canonical source into each tool's native config files",
    usage: "forge sync",
    examples: ["forge sync"],
  },
  doctor: {
    summary: "health-check installed tools, guards, MCP auth, and config drift",
    usage: "forge doctor [--fix] [--adversarial] [--params]",
    flags: [
      {
        flag: "--fix",
        desc: "auto-repair safely fixable findings, then re-check",
      },
      {
        flag: "--adversarial",
        desc: "attack our own hooks with real payloads — rerouting attacks, malformed hook JSON, the permissions-bypass hole — and report the score",
      },
      {
        flag: "--params",
        desc: "list every tunable parameter (thresholds, tier cutoffs) with its effective value, the config layer it came from, its scope and provenance, then how many are uncalibrated",
      },
    ],
    examples: [
      "forge doctor",
      "forge doctor --fix",
      "forge doctor --adversarial",
      "forge doctor --params",
    ],
  },
  tools:
    "primary-tool config — gitignore secondary-tool artifacts (.cursor/.gemini/…) for tools this repo doesn't use (`forge tools <name>` sets it, `--reset` clears)",
  update: {
    summary:
      "self-update — `--check` reports if a newer version is available, bare applies it, `--to <version>` pins/downgrades",
    usage: "forge update [--check | --to <version>]",
    flags: [
      {
        flag: "--check",
        desc: "report whether a newer version is available (makes no change)",
      },
      {
        flag: "--to <version>",
        desc: "pin or downgrade to an exact released version",
      },
    ],
    examples: ["forge update --check", "forge update --to 0.19.0"],
  },
  taste: {
    summary:
      "pin one visual direction for this repo's UI work by writing a managed DESIGN.md (no style = list them)",
    usage: "forge taste [<style>] [--json]",
    strict: true,
    flags: [
      {
        flag: "[<style>]",
        desc: "the direction to pin; without it the available styles are listed",
      },
      {
        flag: "--json",
        desc: "machine-readable result: {styles} when listing, {style, action} when pinning",
      },
    ],
    exit: [
      "0  the styles were listed, or DESIGN.md was written or is already current",
      "1  unknown style, a DESIGN.md that ForgeKit does not manage (it is left untouched), or a usage error",
    ],
    examples: ["forge taste", "forge taste editorial", "forge taste minimalist --json"],
  },
  atlas: "build / query the code-graph (where-is-Y, has-symbol)",
  stack: "detect this repo's real stack (languages, frameworks, test commands) from its manifests",
  radar:
    "dependency-currency rings — staleness/major-lag/advisories from live registry evidence, cached 24h",
  harness: {
    summary:
      "run host-neutral supervised tasks with policy, budgets, verification and replayable evidence",
    usage:
      "forge harness init|connect|trust|supervise on|off|routes|run|resume|show|steps|replay|expect|stats|audit|drift|approvals|memory|extensions|skills|jobs|council|map|controls|pause|sample|ux|revert|plan",
    examples: [
      "forge harness init --hosts claude,codex,kimi,generic --supervised",
      "forge harness supervise off",
      'forge harness run "Fix the retry bug" --accept "Retry tests pass"',
      "forge harness jobs tick",
      "forge harness council generation status default",
      "forge harness steps RUN_ID 12",
      "forge harness expect RUN_ID expected-tools.json",
      "forge harness plan check plan.md",
    ],
  },
  develop: {
    summary:
      "assemble a development plan, search prior solutions, assess security and select verification for the current change",
    usage: 'forge develop "<task>" [--web "<public search terms>"] [--verify] [--json]',
    examples: [
      'forge develop "Fix a PostgreSQL deadlock" --web "postgres application retry deadlock"',
      'forge develop "Verify the retry fix" --verify --json',
    ],
  },
  discover: {
    summary:
      "find task-fit skills, plugins, tools and hooks; configure global/workspace Jev advice",
    usage:
      'forge discover find "<task>" [--web "<public terms>"] [--json] | setup [--global] [--decisions on|off] [--recommendations on|off] [--search off|serper|brave] [--model jev-latest] | status | reset [--global]',
    examples: [
      "forge discover setup --global --decisions on --search serper",
      'forge discover find "React browser testing skills and hooks" --json',
      "forge discover status",
    ],
  },
  team: {
    summary:
      "plan independent read-only agents for complex work and optionally run them with a shared budget",
    usage:
      'forge team "<task>" [--max-workers N] [--handoff <host> | --run kimi|codex --host-billing | --run claude --budget-usd N] | forge team ladder <records.json|jsonl> [--alpha 0.025] [--json] | forge team evaluate <frozen-suite>',
    examples: [
      'forge team "Investigate a GitLab regression and compare retry libraries" --max-workers 2',
      "forge team ladder records.jsonl",
    ],
  },
  evidence: {
    summary:
      "find existing code, cached source excerpts and public research candidates before editing or debugging",
    usage: 'forge evidence "<task>" [--web "<public query>"] [--json]',
    flags: [
      {
        flag: "--web <terms>",
        desc: "send these separately supplied public terms to discovery providers",
      },
      { flag: "--json", desc: "include provenance and source warnings" },
    ],
    examples: [
      'forge evidence "Investigate PostgreSQL deadlocks"',
      'forge evidence "Choose a parser" --web "streaming XLSX Node.js"',
    ],
  },
  sources: {
    summary:
      "sync scoped project sources privately and search, route live reads or aggregate local tables",
    usage:
      "forge sources init|status|sync [id] [--full]|update-page <id> <page> --version N --title TITLE --body-file FILE|probe <id>|get <id> [item] [--chunk N]|sql <id> <SELECT>|read <id> <record>|search <query> [--lexical] [--json]|route <id> <operation>|aggregate <id> <path> <operation>",
    flags: [
      { flag: "--source <id>", desc: "restrict search to one configured source" },
      { flag: "--budget <tokens>", desc: "estimated token budget for search excerpts" },
      {
        flag: "--lexical",
        desc: "search: BM25 only, even with FORGE_EMBED set (otherwise search fuses BM25 and embedding ranks by RRF, diversifies by MMR and cites each hit path:start-end)",
      },
      {
        flag: "--json",
        desc: "machine-readable report; hybrid hits add lexicalRank, semanticRank, fusedScore and cite",
      },
      { flag: "--fresh --mcp", desc: "route a live operation through an available MCP server" },
      {
        flag: "--column X --group-by Y --sheet Z",
        desc: "select table columns and worksheet for aggregation",
      },
    ],
    examples: [
      "forge sources init",
      'forge sources search "retry policy" --budget 400',
      "forge sources aggregate docs usage.csv sum --column minutes",
    ],
  },
  recall: {
    summary:
      "manage cross-session memory (list / add / consolidate), or search what was actually said in past sessions (raw): BM25 over overlapping transcript windows, fused with embeddings when FORGE_EMBED is set",
    usage:
      'forge recall list | add "<name>" "<fact>" | consolidate | raw "<query>" [--k <n>] [--project <dir> | --all-projects | --from <file.jsonl|file.txt>] [--lexical] [--json]',
    // Not strict as a whole: `add` takes its name and fact verbatim, so a fact may start with a
    // dash ("--no-verify must never be used here"). Only `raw` checks its flags, in its handler.
    strict: false,
    subcommands: ["list", "add", "consolidate", "raw"],
    defaultSub: "list",
    flags: [
      {
        flag: "--k <n>",
        for: ["raw"],
        int: { min: 1, max: 100 },
        desc: "how many windows to return (default 10)",
      },
      {
        flag: "--project <dir>",
        for: ["raw"],
        desc: "search the Claude Code transcripts of this project folder (default: the current one)",
      },
      {
        flag: "--all-projects",
        for: ["raw"],
        desc: "search the Claude Code transcripts of every project",
      },
      {
        flag: "--from <file>",
        for: ["raw"],
        desc: "search this log instead of Claude Code transcripts: JSONL, one turn per line, or plain text with `speaker: text` lines",
      },
      { flag: "--lexical", for: ["raw"], desc: "BM25 only, even with FORGE_EMBED set" },
      {
        flag: "--json",
        for: ["raw"],
        desc: "print the mode, query terms, each hit with its provenance, scores and ranks, the warnings and the skipped count",
      },
    ],
    env: [
      "FORGE_EMBED   raw: also rank by embedding and fuse with BM25 by RRF (k = 60); window text, already redacted, is sent to that provider",
    ],
    exit: [
      "0  done; raw: the search ran, with or without hits",
      "1  a usage error; raw: an unreadable --from file, a log over a size cap, or no session to search",
    ],
    examples: [
      'forge recall add "db-port" "Postgres runs on 5433 here, not 5432"',
      'forge recall raw "why did we drop the ENUM columns" --k 5',
      'forge recall raw "retry budget" --from notes/standup.txt --json',
    ],
  },
  catalog: "Start Here — list every tool, crew, and guard with a one-line why",
  scan: {
    summary:
      "vet a skill/MCP for injection/RCE/exfil before install (skill-gate), or audit the agent's own config with --config: settings, hooks, MCP servers, literal secrets, and the instruction files (CLAUDE.md, AGENTS.md, agents, commands, skills) for injection, forged turn markers, hidden characters and risky commands, graded A–F",
    usage: "forge scan <SKILL.md | .mcp.json | path> | --config [--json | --format sarif|md]",
    strict: true,
    flags: [
      {
        flag: "[<path>]",
        desc: "a SKILL.md, .mcp.json or other file to vet as text before installing it",
      },
      {
        flag: "--config",
        desc: "audit the settings this repo and your home already run with: Claude Code permissions and hooks, every MCP server (Claude, Cursor, Gemini CLI, Codex, VS Code), literal secrets; reads only, runs nothing",
      },
      {
        flag: "--json",
        requires: "--config",
        desc: "print files, findings, counts, verdict and grade as JSON",
      },
      {
        flag: "--format <sarif|md>",
        requires: "--config",
        desc: "print the audit as SARIF 2.1.0 (for code scanning) or a Markdown report",
      },
    ],
    env: ["FORGE_SKILLGATE_NOEXTERNAL   1 skips the external scanner (path form; heuristic only)"],
    exit: [
      "0  path: no critical signature (not a certification); --config: pass",
      "1  path: a critical signature, or a usage error; --config: warn (a high finding)",
      "2  --config: block (a critical finding)",
    ],
    examples: [
      "forge scan ./skills/new/SKILL.md",
      "forge scan .mcp.json",
      "forge scan --config",
      "forge scan --config --json",
      "forge scan --config --format sarif > agent-config.sarif",
    ],
  },
  "vuln-rank": {
    summary:
      "import local SARIF or normalized JSON reports and rank unique findings by EPSS and reachability",
    usage: "forge vuln-rank <report> [<report>...] [--json]",
    strict: true,
    flags: [
      {
        flag: "<report>...",
        desc: "local SARIF 2.1.0 or normalized schemaVersion 1 JSON files for the same target",
      },
      {
        flag: "--json",
        desc: "print counts, stable fingerprints, source evidence and nullable priorities",
      },
    ],
    exit: ["0  imported all reports, including any unscored findings", "1  invalid input or usage"],
    examples: [
      "forge vuln-rank config.sarif",
      "forge vuln-rank code.sarif dependencies.json --json",
    ],
  },
  vet: {
    summary:
      "vet a package before install (dep-gate) — is the name on its registry, is it listed malicious, how new and thin is it",
    usage:
      'forge vet <ecosystem:name[@version]>… | --cmd "<install command>" [--timeout <ms>] [--json]',
    flags: [
      {
        flag: '--cmd "<command>"',
        desc: "vet every package an install command line would fetch (the PreToolUse guard's view)",
      },
      {
        flag: "--timeout <ms>",
        int: { min: 500, max: 120000 },
        desc: "how long each registry or advisory lookup may take (default 10000; the PreToolUse guard keeps its own 2500). A lookup that runs out is reported as unknown, with the budget it had",
      },
      { flag: "--json", desc: "print the evidence and verdict per package as JSON" },
    ],
    examples: [
      "forge vet npm:left-pad pypi:requests==2.31.0 cargo:serde",
      "forge vet go:github.com/spf13/cobra@v1.8.0 maven:org.slf4j:slf4j-api@2.0.9 gem:rails",
      'forge vet --cmd "npm install some-new-package"',
    ],
  },
  "skill-audit": {
    summary:
      "what each skill costs to carry: description tokens on every turn, body tokens per trigger, reference tokens on demand; flags vague or oversized descriptions, bodies over budget (naming the sections to move to references/), paragraphs repeated or shared across skills, boilerplate and look-alike descriptions, each with an estimated saving; also the instruction files each host loads every session (CLAUDE.md and its @imports, unscoped rules, AGENTS.md, GEMINI.md, Copilot, always-apply Cursor rules); advisory, never rewrites a skill",
    usage: "forge skill-audit [<dir>…] [--body-budget <n>] [--json]",
    strict: true,
    flags: [
      {
        flag: "[<dir>…]",
        desc: "folders of skills (<dir>/<name>/SKILL.md) to audit; default: global/tools, .claude/skills and ~/.claude/skills, those present",
      },
      {
        flag: "--body-budget <n>",
        int: { min: 1 },
        desc: "tokens a body may cost per trigger before a split into references/ is proposed (default 2500)",
      },
      {
        flag: "--json",
        desc: "the full report: per-skill costs, sections and flags, cross-skill duplicates, ambiguous pairs, boilerplate, ranked proposals, totals and the standing instruction files per host",
      },
    ],
    examples: [
      "forge skill-audit",
      "forge skill-audit .claude/skills --body-budget 2000",
      "forge skill-audit --json",
    ],
  },
  skills: {
    summary:
      "skill packs — install Agent Skills from a git repository pinned to one commit (`add gemini` is Google's Gemini API pack), each file scanned by the skill-gate first, copied into every wired agent's project skills folder (.claude/skills, .agents/skills) with the upstream LICENSE and a SOURCE.md, every file's SHA-256 recorded in .forge/skills.lock.json; `list` reports drift, `update` shows what would change and applies it only with --yes, `remove` deletes only what the lock says it installed",
    usage:
      "forge skills [list] [--json] | add <owner/repo@<commit|branch>> | gemini [--skill <name>]… [--host <host>]… [--accept-risk <skill>[:binary]]… [--allow-host <host>]… [--json] | update [<skill>|gemini] [--to <commit|branch>] [--yes | --dry-run] [--accept-risk <skill>[:binary]]… [--json] | remove <skill> [--force] [--json]",
    strict: true,
    subcommands: ["list", "add", "update", "remove", "help"],
    defaultSub: "list",
    flags: [
      {
        flag: "[<source>]",
        desc: "add: owner/repo@<40-character commit> (a branch or tag after @ is resolved to its commit, and that commit is recorded), host/owner/repo@… with --allow-host, or a curated pack: gemini or modern-web",
      },
      {
        flag: "--skill <name>",
        for: ["add"],
        multiple: true,
        desc: "install only this skill of the pack (repeatable; default: every skill)",
      },
      {
        flag: "--host <host>",
        for: ["add"],
        multiple: true,
        desc: "install for this agent only (repeatable or comma-separated): claude, codex, gemini, cursor, copilot, opencode, pi, kimi, hermes; default: every agent this repo is wired for",
      },
      {
        flag: "--accept-risk <skill>",
        for: ["add", "update"],
        multiple: true,
        desc: "install this skill although it pipes a remote script into a shell (curl … | bash), once you have read the lines shown; `<skill>:binary` accepts its binary files, which the scan cannot read. Recorded in the lock with a SHA-256 of each accepted line or file, so a new or changed one asks again. Every other critical finding still blocks",
      },
      {
        flag: "--allow-host <host>",
        for: ["add", "update"],
        multiple: true,
        desc: "fetch from this https host as well as github.com",
      },
      {
        flag: "--to <commit|branch>",
        for: ["update"],
        desc: "the new pin (default: the curated pin for a pack, the same branch for a skill added from one)",
      },
      {
        flag: "--yes",
        for: ["update"],
        desc: "apply the update shown; without it (and without a yes at an interactive terminal) update writes nothing and exits 1",
      },
      {
        flag: "--dry-run",
        for: ["update"],
        desc: "fetch, diff and scan, write nothing, and exit 0",
      },
      {
        flag: "--force",
        for: ["remove"],
        desc: "remove the folders even though their files changed since the install",
      },
      { flag: "--json", desc: "print the report as JSON" },
    ],
    env: [
      "FORGE_SKILLGATE_NOEXTERNAL   1 skips the external scanners on each SKILL.md (heuristic only)",
    ],
    exit: [
      "0  done: every requested skill installed or already current; list: no drift",
      "1  a skill was blocked, needs --accept-risk, failed validation or would overwrite a folder the lock does not own; the fetch failed; update: changes are ready but --yes was not given; list: drift; or a usage error",
    ],
    examples: [
      "forge skills add gemini",
      "forge skills add gemini --skill gemini-api-dev --host claude",
      "forge skills add gemini --accept-risk gemini-api-cli",
      "forge skills add google-gemini/gemini-skills@c4d0c62c1240e08a90546186bf320600ab6a039a",
      "forge skills list",
      "forge skills update gemini",
      "forge skills update gemini --yes",
      "forge skills remove gemini-api-dev",
    ],
  },
  hooks: {
    summary:
      "run the guards by themselves in every agent — project-level hook files for Claude Code, Codex, Gemini CLI, Cursor, Copilot and OpenCode (cloud agents and CI included)",
    usage:
      "forge hooks [status | on | off | run <host> <event>] [--hosts a,b] [--bootstrap] [--json]",
    flags: [
      {
        flag: "--hosts <a,b>",
        desc: "with `on`: only these hosts (claude, codex, gemini, cursor, copilot, opencode) instead of every tool the repo emits for",
      },
      {
        flag: "--bootstrap",
        desc: "with `on`: a session start installs this exact forge version when the CLI is missing (fresh cloud or CI machines)",
      },
      { flag: "--json", desc: "print status or the written files as JSON" },
    ],
    examples: [
      "forge hooks",
      "forge hooks on",
      "forge hooks on --hosts claude,codex --bootstrap",
      "forge hooks off",
    ],
  },
  verify: {
    summary:
      "independent verification gate — tests + hallucinated-symbol + provenance (--deep: multi-lens consensus)",
    usage:
      "forge verify [--base <ref>] [--deep [--llm]] [--json] | forge verify --claim <receipt.json> [--json]",
  },
  certify: CERTIFY_COMMAND,
  demo: "scripted scenario — a throwaway repo goes green → broken → green while forge verify watches (the README hero, runnable)",
  precommit: {
    summary:
      "commit-level gate — staged code w/o docs + secret scan (FORGE_COMMIT_GATE=block|warn|0)",
    usage: "forge precommit [--json]",
  },
  "test-select": {
    summary:
      "smart test selection — the tier contract as a command: which tests this change owes (selection only, never runs them)",
    usage: `forge test-select [--changed <a,b>] [--base <ref> --head <ref>] [--json]`,
    flags: [
      {
        flag: "--changed <a,b>",
        desc: "comma-separated changed files; default: the working tree (staged + unstaged + untracked)",
      },
      {
        flag: "--base <ref> --head <ref>",
        desc: "select for a ref range (git diff base...head) instead of the working tree",
      },
      { flag: "--json", desc: "machine-readable plan" },
    ],
    examples: [
      "forge test-select",
      "forge test-select --changed src/atlas.js",
      "forge test-select --json",
    ],
  },
  harden: "wire security controls — pre-commit gate (gitleaks + commit gate) + sandbox settings",
  remember: {
    summary: "add a durable fact to this repo's portable memory (forge brain)",
    usage: 'forge remember "<name>" "<fact>" [--force]',
    flags: [
      {
        flag: "--force",
        desc: "store it even when Jev's semantic layer (forge memory) judges it a one-off or a duplicate",
      },
    ],
    examples: [
      'forge remember "test-runner" "tests run with node --test, not jest"',
      'forge remember "deploy-day" "we deploy on Tuesdays" --force',
    ],
  },
  sprint: {
    summary:
      "three-agent app harness — a planner writes the spec, a generator builds one sprint against a contract the evaluator agreed, the evaluator grades the running app against hard thresholds; the gate refuses self-grading and tracks time and spend against a budget; `persona` lists, shows and checks the fictional users the evaluator can play",
    usage:
      'forge sprint init "<app in 1-4 sentences>" --stack "<stack>" [--bar <1-10>] [--budget-usd <n>] [--budget-hours <n>] [--max-attempts <n>] | next | spec | contract <n> | built <n> | grade <n> <report.json> | status | persona list | persona show <id> | persona check <file.json>   (every form: [--json])',
    strict: true,
    subcommands: ["init", "next", "spec", "contract", "built", "grade", "status", "persona"],
    defaultSub: "next",
    flags: [
      {
        flag: "--stack <stack>",
        for: ["init"],
        desc: 'the stack the generator builds on, e.g. "React · Vite · FastAPI · SQLite"',
      },
      {
        flag: "--bar <score>",
        for: ["init"],
        int: { min: 1, max: 10 },
        desc: "the quality bar: a sprint fails when depth, functionality, design or code scores under it (default 7)",
      },
      {
        flag: "--budget-usd <n>",
        for: ["init"],
        desc: "stop once the estimated spend since init (this project's Claude Code logs) reaches this",
      },
      {
        flag: "--budget-hours <n>",
        for: ["init"],
        desc: "stop once this much wall-clock time has passed since init",
      },
      {
        flag: "--max-attempts <n>",
        for: ["init"],
        int: { min: 1, max: 20 },
        desc: "hand a sprint to a person after this many failed grades (default 5)",
      },
      { flag: "--json", desc: "machine-readable result" },
    ],
    examples: [
      'forge sprint init "A retro game maker. Users draw sprites, build levels and play them." --stack "React · Vite · FastAPI · SQLite" --bar 7 --budget-usd 200',
      "forge sprint next",
      "forge sprint grade 3 qa.json",
      "forge sprint persona show example-first-time-shopper",
      "forge sprint persona check personas.json",
    ],
  },
  research: {
    summary:
      "what happened on a topic recently, weighed by evidence: dated reports only, copies collapsed into independent provenance chains, support by noisy-OR corroboration, reliability earned from recorded outcomes, popularity never counted as evidence, contested and superseded stories shown as such",
    usage:
      'forge research recent "<topic>" [--days <n>] [--items <file.json>] [--no-hn] [--json] | outcome <domain> confirmed|contradicted',
    strict: true,
    subcommands: ["recent", "outcome"],
    defaultSub: "recent",
    flags: [
      {
        flag: "--days <n>",
        for: ["recent"],
        int: { min: 1, max: 365 },
        desc: "the window in days (default 30)",
      },
      {
        flag: "--items <file.json>",
        for: ["recent"],
        desc: "reports the host gathered: a JSON array of {url, title, text, publishedAt, kind, author, engagement}",
      },
      { flag: "--no-hn", for: ["recent"], desc: "skip the keyless Hacker News source" },
      { flag: "--json", desc: "machine-readable brief" },
    ],
    examples: [
      'forge research recent "local-first sync engines" --days 30',
      "forge research outcome example.com confirmed",
    ],
  },
  crawl: {
    summary:
      "polite best-first crawler — robots.txt groups and longest-match rules, per-host Crawl-delay, a BM25 frontier toward --goal, main content by text density as Markdown, SimHash near-duplicates, and per-page provenance (status, final URL, SHA-256 of the bytes); a public crawl never requests a private or loopback address; page text is labelled untrusted and instruction-like spans are flagged",
    usage:
      'forge crawl <url> [--goal "<terms>"] [--max-pages <n>] [--max-depth <n>] [--delay-ms <ms>] [--out <dir>] [--external] [--json]',
    strict: true,
    flags: [
      {
        flag: '--goal "<terms>"',
        desc: "what you are looking for: links whose anchor text and URL path best match it are fetched first (BM25 × 0.8^depth); without it the crawl is breadth-first",
      },
      {
        flag: "--max-pages <n>",
        int: { min: 1, max: 10000 },
        desc: "stop after this many page fetches (default 50)",
      },
      {
        flag: "--max-depth <n>",
        int: { min: 0, max: 20 },
        desc: "links from the start page and sitemap URLs are depth 1 (default 3)",
      },
      {
        flag: "--delay-ms <ms>",
        int: { min: 0, max: 600000 },
        desc: "minimum gap between two requests to one host; robots.txt Crawl-delay raises it (default 1000)",
      },
      {
        flag: "--out <dir>",
        desc: "write one Markdown file per page with a provenance front-matter block, plus pages.jsonl",
      },
      {
        flag: "--external",
        desc: "follow links to other origins (default: the start page's origin only)",
      },
      {
        flag: "--json",
        desc: "print the whole result: pages with Markdown and provenance, skips, stats",
      },
    ],
    examples: [
      'forge crawl https://docs.example.com --goal "rate limits retry-after" --max-pages 20',
      "forge crawl https://example.com/blog --max-depth 1 --out crawl/",
      "forge crawl https://example.com --json",
    ],
  },
  squeeze: {
    summary:
      "compress a command's output for an agent — a filter per command (git, gh, cargo, jest/vitest, pytest, go, tsc, eslint, ruff/mypy, docker, kubectl, terraform, package installs, ls/find/grep, curl, psql, aws …) before the generic rules (ANSI and progress stripped, repeats folded, errors and failing tests kept, JSON pruned); kept only when it cuts 20%, never longer than the raw output, the full output recallable (secrets redacted), savings logged; the exit status passes through",
    usage:
      'forge squeeze [run] [--budget <tokens>] [--json] -- <command> [args...] | forge squeeze --stdin [--cmd "<command line>"] [--budget <tokens>] [--json] | recall <id> | gain [--daily] [--history] | rewrite "<command>" | discover   (every form: [--json])',
    strict: true,
    subcommands: ["run", "recall", "gain", "rewrite", "discover"],
    defaultSub: "run",
    flags: [
      {
        flag: "--budget <tokens>",
        for: ["run"],
        int: { min: 1 },
        desc: "fit the output to this many tokens (ceil(bytes / 4)): errors, then summaries, warnings, head and tail, kept in their original order with [… N lines omitted] in each gap; the last line and the exit-status line are always kept",
      },
      { flag: "--stdin", for: ["run"], desc: "squeeze piped output instead of running a command" },
      {
        flag: '--cmd "<command line>"',
        for: ["run"],
        requires: "--stdin",
        desc: 'with --stdin: the command that printed the output, so its filter applies (`git diff | forge squeeze --stdin --cmd "git diff"`)',
      },
      { flag: "--daily", for: ["gain"], desc: "add the daily table" },
      { flag: "--history", for: ["gain"], desc: "add the 20 most recent runs" },
      {
        flag: "--json",
        desc: "machine-readable: run {command, exitCode, text, cut, via, recall, stats}; recall {id, text}; gain {totals, commands, daily, window, history}; rewrite {command, rewrite, reason, key}; discover {bashCommands, rewritable, alreadySqueezed, savedTokens, commands, …}",
      },
    ],
    env: [
      "FORGE_SQUEEZE_HOOK   1 turns on the agent hook that rewrites a plain shell command with a filter to `forge squeeze -- <command>` (Claude Code, Gemini CLI, OpenCode); off by default",
    ],
    exit: [
      "N  run: the wrapped command's own exit status (128 + the signal number when a signal ended it)",
      "0  --stdin output was squeezed; recall, gain, discover answered; rewrite printed a rewrite",
      "1  a usage error; recall: no saved output with that id; rewrite: the command is left alone",
      "127  the command could not be started",
    ],
    examples: [
      "forge squeeze -- git diff",
      "forge squeeze --budget 800 -- cargo build",
      'git log -50 | forge squeeze --stdin --cmd "git log"',
      "forge squeeze recall 3f2a1b0c9d8e",
      "forge squeeze gain --daily",
      'forge squeeze rewrite "kubectl get pods -n prod"',
      "forge squeeze discover",
    ],
  },
  guides: {
    summary:
      "earned guides — a failure proposes a scoped rule; a GUARD round admits the best candidate only when its gain on the gated buffer outweighs its regressions; mastered rules are pinned and only ratchet forward; admitted rules reach AGENTS.md on `forge sync`",
    usage:
      'forge guides [status] | propose (--add "<rule>" [--trigger "<when>"] [--checks a,b] | --scope <id> --trigger "<when>" | --retire <id>) --origin "<the failure>" | judge <measurements.json>   (every form: [--json])',
    strict: true,
    subcommands: ["status", "propose", "judge"],
    defaultSub: "status",
    flags: [
      { flag: "--add <rule>", for: ["propose"], desc: "add a rule the failure taught" },
      {
        flag: "--trigger <when>",
        for: ["propose"],
        desc: "scope the rule to the tasks where it applies, so a specialised fix does not over-trigger",
      },
      {
        flag: "--checks <ids>",
        for: ["propose"],
        desc: "the pre-execution self-checks the rule answers (comma-separated); a rule whose checks are mastered is pinned",
      },
      { flag: "--scope <id>", for: ["propose"], desc: "narrow an existing rule's trigger" },
      {
        flag: "--retire <id>",
        for: ["propose"],
        desc: "propose removing a rule (never a pinned one)",
      },
      {
        flag: "--origin <failure>",
        for: ["propose"],
        desc: "the failure this edit answers (a run id, a sprint, a bug)",
      },
      { flag: "--json", desc: "machine-readable result" },
    ],
    examples: [
      'forge guides propose --add "Re-read the schema before writing a migration" --trigger "the task touches migrations" --checks schema-read --origin "run 7f3a: migration dropped a column"',
      "forge guides judge round.json",
    ],
  },
  memory: {
    summary:
      "Jev agent memory — the decision in each memory layer (working, episodic, semantic, procedural, forgetting) asked of Jev with a probability and reconciled with the rubric: status, measured token savings, dry runs",
    usage:
      'forge memory [status] | admit "<task>" [--budget <tokens>] | replay "<task>" | verify "<fact>" [--name <name>] | skills [--apply] [--remove <slug>] | forget [--apply]   (every form: [--llm] [--timeout <ms>] [--json])',
    strict: true,
    subcommands: ["status", "admit", "replay", "verify", "skills", "forget"],
    defaultSub: "status",
    flags: [
      {
        flag: "--budget <tokens>",
        for: ["admit"],
        int: { min: 100, max: 200000 },
        desc: "the context budget to admit into (chars/3.6 estimate; default 6000)",
      },
      {
        flag: "--name <name>",
        for: ["verify"],
        desc: "the name the fact would be remembered under (a fact with the same name is superseded by `forge remember` already)",
      },
      {
        flag: "--apply",
        for: ["skills", "forget"],
        desc: "install the procedures the rubric keeps and Jev did not veto (skills — a human's call, up to 8 learned), or archive the judged plan to the attic (forget — reversible)",
      },
      {
        flag: "--remove <slug>",
        for: ["skills"],
        desc: "remove a learned skill this command installed (hand-written skills are never touched)",
      },
      {
        flag: "--llm",
        desc: "ask Jev for this run even when the saved decisions preference is off (still needs TYPESAFE_API_KEY)",
      },
      {
        flag: "--timeout <ms>",
        int: { min: 500, max: 120000 },
        desc: "how long each Jev request may take (default 15000; hooks keep their own 800). A request that runs out leaves the rubric's answer, and the result says it timed out",
      },
      { flag: "--json", desc: "machine-readable result" },
    ],
    env: [
      "TYPESAFE_API_KEY   the Jev (TypeSafe System One) key; unset, every layer uses its deterministic rubric",
      "FORGE_JEV_MEMORY   which layers Jev decides: unset = working,episodic,semantic; all = all five (adds the autonomous procedural and forgetting); 0 = none; or a list",
    ],
    exit: [
      "0  the report printed, or the skill/archive change was made",
      '1  a usage error, a missing "<task>"/"<fact>", or --remove named no learned skill',
    ],
    examples: [
      "forge memory",
      'forge memory admit "fix the flaky login test" --llm',
      'forge memory verify "we deploy on Tuesdays" --name deploy-day',
      "forge memory skills --apply",
      "forge memory forget",
    ],
  },
  brain: "show / rebuild the portable project memory index",
  cost: "real per-day spend via ccusage + measured stage factors (--stages)",
  cache: {
    summary:
      "prompt-cache efficiency from this project's Claude Code logs — hit ratio, $ paid vs uncached, prefill/decode shares, cache-busting turns with their cause — and `prefix`: a stable-prefix check of the instruction files sync writes",
    usage: "forge cache [report] [--days <n>] [--json] | prefix [--json]",
    strict: true,
    subcommands: ["report", "prefix"],
    defaultSub: "report",
    flags: [
      {
        flag: "--days <n>",
        for: ["report"],
        int: { min: 1, max: 365 },
        desc: "the window: the last n days (default 7)",
      },
      {
        flag: "--json",
        desc: "report: {window, totals, sessions}; prefix: {files, prefix, changed, changedSegments, advice}",
      },
    ],
    exit: [
      "0  the report or check was printed",
      "1  a usage error: unknown form or flag, or --days out of range",
    ],
    examples: ["forge cache", "forge cache --days 30 --json", "forge cache prefix"],
  },
  budget: {
    summary:
      "cost governance — per-day and per-task spend budgets, alert threshold, and an opt-in circuit breaker the cost guard enforces",
    usage:
      "forge budget set --daily 10 --per-task 2 [--alert-at 0.8] [--hard|--soft] | forge budget status [--json] | forge budget clear [--daily|--per-task] | forge budget check --session-id <sid>",
    flags: [
      {
        flag: "--daily <n>",
        desc: "per-day spend budget in USD. FORGE_COST_CEILING overrides it when set; with neither, there is no daily ceiling.",
      },
      {
        flag: "--per-task <n>",
        desc: "per-task (session) spend budget in USD — the guard snapshots spend at session start and measures the delta.",
      },
      {
        flag: "--alert-at <0–1>",
        desc: "warn when spend reaches this fraction of a budget (default 0.8).",
      },
      {
        flag: "--hard",
        desc: "circuit breaker: tool calls are BLOCKED past a budget (deny). Default is soft: the guard asks you.",
      },
      {
        flag: "--soft",
        desc: "revert to soft mode (ask, never block).",
      },
    ],
    examples: [
      "forge budget set --daily 10 --per-task 2",
      "forge budget set --hard",
      "forge budget status",
      "forge budget clear",
    ],
  },
  models: {
    summary:
      "each tier's model family resolved to a concrete model — newest in the provider's live catalog (else the shipped snapshot), with its price and where both came from",
    usage: "forge models [--json]",
    flags: [{ flag: "--json", desc: "machine-readable resolution (id, created, price, sources)" }],
    examples: ["forge models", "forge models --json"],
  },
  spec: "spec-as-contract — init (OpenSpec) / lock / check drift",
  cortex: "self-correcting project memory — status / why <symbol>",
  deja: {
    summary:
      "anti-repetition — have you done this task before? ranks prior solved and verified sessions from the ledger",
    usage: 'forge deja "<task you are about to start>" [--json]',
    strict: true,
    flags: [
      { flag: '"<task>"', desc: "the task you are about to start" },
      {
        flag: "--json",
        desc: "machine-readable list of the closest prior claims: id, kind, score, verified, day and gist",
      },
    ],
    exit: [
      "0  the ledger was searched, with or without a match",
      "1  no task given, or a usage error",
    ],
    examples: [
      'forge deja "add pagination to the orders endpoint"',
      'forge deja "retry on 429" --json',
    ],
  },
  ledger:
    "evidence-referenced memory — stats / verify / show / blame / query [--hybrid] / compact / at / diff / root / ratify / retract / merge / sync / import",
  claim: {
    summary:
      "claim interop — export the ledger's claims as open JSON any tool can read (step 1 toward claims as a standard)",
    usage: "forge claim export [--out <file>] [--pretty]",
    flags: [
      {
        flag: "--out <file>",
        desc: "write the export document to a file instead of stdout",
      },
      {
        flag: "--pretty",
        desc: "pretty-print the JSON (default is compact)",
      },
    ],
    examples: ["forge claim export --pretty", "forge claim export --out claims.json --pretty"],
  },
  reuse: {
    summary:
      "proof-carrying code cache — query a spec for verified code, mint code with its evidence, or show stats",
    usage:
      'forge reuse query "<what you are about to build>" [--json] | mint "<task the code solves>" --file <path> [--ref <test-run/commit>] [--json] | stats [--json]',
    strict: true,
    subcommands: ["query", "mint", "stats"],
    defaultSub: "stats",
    flags: [
      {
        flag: "--file <path>",
        for: ["mint"],
        desc: "the file that solves the task; its exports and dependency declarations are fingerprinted, so a later signature change invalidates it",
      },
      {
        flag: "--ref <test-run/commit>",
        for: ["mint"],
        desc: "the verification that backs it (a test run or commit); without one the artifact stays at the 0.5 prior and is not served",
      },
      {
        flag: "--json",
        desc: "machine-readable result: the tier and reasons for query, the minted claim for mint, the counters for stats",
      },
    ],
    exit: [
      "0  query ran (hit or miss), mint stored the artifact, or stats printed",
      "1  mint refused (for example a file that does not exist); or a usage error",
    ],
    examples: [
      'forge reuse query "parse an ISO-8601 duration"',
      'forge reuse mint "parse an ISO-8601 duration" --file src/duration.js --ref ci-run-4411',
      "forge reuse stats --json",
    ],
  },
  context: {
    summary:
      "budgeted context assembly + completeness gate — what an edit NEEDS known, delivered or owed",
    usage: 'forge context "<task>" [--budget <tokens>] [--block] [--json]',
    flags: [
      { flag: "--budget <tokens>", desc: "assembly budget (chars/3.6 estimate; default 6000)" },
      { flag: "--block", desc: "print the assembled context block itself (what gets delivered)" },
      { flag: "--json", desc: "machine-readable result (add --block to include the block)" },
    ],
    examples: ['forge context "update computeTax in src/tax.js" --block'],
  },
  preflight: "assumption check — what a task names that the repo doesn't define",
  config: "provider setup — show / switch / add providers, set default model",
  route: {
    summary:
      "recommend the cheapest capable model for a task (+ gateway config); `route universal`: any provider's models, lowest expected cost for the success asked for, learned from outcomes",
    usage:
      'forge route "<task>" [--mode conservative|unattended] [--read-only] [--allow-top] [--apply] [--provider <name>] [--json]   |   forge route gateway | calibrate | universal …',
    flags: [
      {
        flag: "--mode <conservative|unattended>",
        desc: "conservative (default) never raises the tier on a model's vote; unattended applies the vote raise, the writes-code and risk floors and the top-tier gate. Default from `route.mode` in the config (forge orchestration set route.mode …)",
      },
      {
        flag: "--read-only",
        desc: "unattended: the task only reads/explores, so it may stay on the cheapest tier (otherwise a code-writing task starts at mid)",
      },
      {
        flag: "--allow-top",
        desc: "unattended: allow the top tier — still only when the deterministic score reaches its cutoff, never from a vote (route.topTier: explicit)",
      },
      { flag: "--apply", desc: "write the recommended model into the active tool's settings" },
      { flag: "--provider <name>", desc: "switch the active provider first" },
      {
        flag: "--json",
        desc: "machine-readable: `key` is the generic tier key (haiku/sonnet/opus/fable); `policy` lists mode, steps, risk matches and the top-tier gate",
      },
    ],
    examples: [
      'forge route "fix a typo in the readme"',
      'forge route "add a refund endpoint" --mode unattended --json',
      'forge route "map the auth module" --mode unattended --read-only',
      "forge route gateway",
    ],
  },
  orchestration: {
    summary:
      "agent-orchestration rule pack (no polling, parallel cap, CI for heavy checks, fresh sub-agents, model routing, risk review, isolated envs, lean lead), the working-method pack (goal and means, evidence first, isolate, proof of done, fix without breaking) and the unattended routing policy — list, switch rules on/off, set routing mode/gates, per repo or --global",
    usage:
      "forge orchestration [list] [--json]   |   forge orchestration on|off <rule-id|all|pack|method> [--global]   |   forge orchestration set <key> <value> [--global]",
    flags: [
      {
        flag: "--global",
        desc: "write the user-level config (<state dir>/forge.config.json) instead of this repo's .forge/forge.config.json; the repo's value wins where both are set",
      },
      { flag: "--json", desc: "machine-readable state (list only)" },
    ],
    examples: [
      "forge orchestration",
      "forge orchestration off orch.parallel-cap",
      "forge orchestration off method.smallest-cases",
      "forge orchestration off method",
      "forge orchestration set parallelCap 3",
      "forge orchestration set route.mode unattended --global",
      "forge orchestration set route.topTier never",
    ],
  },
  advisor: {
    summary:
      "Claude Code's advisor tool — a stronger second model consulted at decision points: set the advisor per repo (emitted into .claude/settings.json by sync, with an Advisor rule section in AGENTS.md) or --global, check a main/advisor pairing before Claude Code refuses it, list accepted pairings, or make one live API call with the pair (test)",
    usage:
      "forge advisor [status] [--json]   |   forge advisor set <model|off> [--global]   |   forge advisor off | reset [--global]   |   forge advisor rule on|off <rule-id|all> [--global]   |   forge advisor pairings [<main-model>]   |   forge advisor check <main-model> <advisor-model>   |   forge advisor test",
    flags: [
      {
        flag: "--global",
        desc: "write the user-level config and ~/.claude/settings.json (what Claude Code's /advisor saves to) instead of this repo's .forge/forge.config.json and .claude/settings.json; the repo's value wins where both are set",
      },
      { flag: "--json", desc: "machine-readable state (status, pairings, check)" },
    ],
    env: [
      "CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1  Claude Code ignores any advisorModel; status and doctor say so",
      "DISABLE_TELEMETRY / CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC  turn feature-flag fetching off, which keeps the advisor off",
      "ANTHROPIC_MODEL  the main model the pairing is checked against (else Claude Code's settings, else the account default)",
    ],
    examples: [
      "forge advisor",
      "forge advisor set opus",
      "forge advisor set fable --global",
      "forge advisor check sonnet opus",
      "forge advisor test",
      "forge advisor pairings claude-opus-5-5",
      "forge advisor rule off advisor.before-done",
      "forge advisor off",
    ],
  },
  codemode: {
    summary:
      "Claude Code's experimental Code Mode (one script, many tool calls): check whether it would start here and switch it on or off in ~/.claude/settings.json",
    usage: "forge codemode [status] [--json]   |   forge codemode on|off",
    strict: false,
    flags: [{ flag: "--json", desc: "machine-readable status or write result" }],
    env: [
      "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE  1 turns Code Mode on in Claude Code v2.1.323+; a 0 anywhere keeps it off; Claude Code ignores it in a project's settings",
      "FORGE_SETTINGS_PATH  use this settings file instead of ~/.claude/settings.json",
    ],
    examples: ["forge codemode", "forge codemode on", "forge codemode off"],
  },
  ship: {
    summary:
      "from a working tree to a green pull request: gate, commit, push, open the PR, review it, watch CI and fix failures — resumable",
    usage:
      'forge ship [run] [--branch <name>] [--base <branch>] [--commit "<message>" | --commit-auto] [--ready] [--fix [--max-fixes <n>]] [--interval <seconds>] [--timeout <minutes>] [--dry-run] [--json] | status [--json]',
    strict: true,
    subcommands: ["run", "status"],
    defaultSub: "run",
    flags: [
      {
        flag: "--branch <name>",
        for: ["run"],
        desc: "branch to create when on the default branch (default ship/<slug>)",
      },
      {
        flag: "--base <branch>",
        for: ["run"],
        desc: "the PR's target (default: origin's default branch)",
      },
      {
        flag: '--commit "<message>"',
        for: ["run"],
        desc: "commit uncommitted changes with this message",
      },
      {
        flag: "--commit-auto",
        for: ["run"],
        desc: "commit with a conventional subject from the fragment and paths",
      },
      { flag: "--ready", for: ["run"], desc: "open the PR ready, not draft" },
      { flag: "--fix", for: ["run"], desc: "hand a CI failure to forge harness run" },
      {
        flag: "--max-fixes <n>",
        for: ["run"],
        int: { min: 0, max: 10 },
        requires: "--fix",
        desc: "fix attempts (default 2)",
      },
      {
        flag: "--interval <seconds>",
        for: ["run"],
        int: { min: 1, max: 3600 },
        desc: "CI poll interval (default 30)",
      },
      {
        flag: "--timeout <minutes>",
        for: ["run"],
        int: { min: 1, max: 1440 },
        desc: "CI watch limit (default 30)",
      },
      { flag: "--dry-run", for: ["run"], desc: "print what each stage would do; change nothing" },
      { flag: "--json", desc: "print the state (or the dry-run plan) as JSON" },
    ],
    env: ["FORGE_LLM   1 makes the review stage run verify --deep"],
    exit: [
      "0  shipped (every stage done or skipped), or a dry run that would proceed",
      "1  a stage blocked, failed or needs-fix; status with no ship; usage error",
      "2  waiting: CI still running at --timeout",
    ],
    examples: [
      "forge ship --dry-run",
      'forge ship --commit "feat(parser): keep quoted commas"',
      "forge ship --commit-auto --fix",
      "forge ship status --json",
    ],
  },
  sheet: {
    summary:
      "export a forgekit dataset (months, sessions, spend, verify, ledger, decisions) as CSV or TSV for Claude Sheets, Google Sheets or Excel, with formula-looking text cells neutralized",
    usage:
      "forge sheet export <months|sessions|spend|verify|ledger|decisions> [--format csv|tsv] [--out <file>] [--all-projects]",
    strict: false,
    flags: [
      { flag: "--format csv|tsv", desc: "CSV (RFC 4180, the default) or tab-separated" },
      { flag: "--out <file>", desc: "write to a file instead of standard output" },
      {
        flag: "--all-projects",
        desc: "transcript datasets cover every project, not only this repo",
      },
    ],
    examples: [
      "forge sheet export spend --out spend.csv",
      "forge sheet export verify --format tsv",
    ],
  },
  data: {
    summary:
      "saved, named views over forgekit's datasets (count, sum or average per group over a recent window), computed live in the CLI and in forge dash; certify a view to mark it approved, and any later change to it drops the badge",
    usage:
      "forge data [list] [--json]   |   forge data add <name> --dataset <d> --group <field> [--metric count|sum:<f>|avg:<f>] [--since 30d]   |   forge data run|certify|remove <name>",
    strict: false,
    flags: [
      { flag: "--dataset <d>", desc: "months, sessions, spend, verify, ledger or decisions" },
      { flag: "--group <field>", desc: "the field to group rows by" },
      { flag: "--metric <m>", desc: "count (default), sum:<field> or avg:<field>" },
      { flag: "--since <n>d|w|m", desc: "keep only rows from the last n days, weeks or months" },
      { flag: "--json", desc: "machine-readable views and results" },
    ],
    examples: [
      "forge data add cost-by-model --dataset spend --group model --metric sum:costUsd --since 30d",
      "forge data certify cost-by-model",
      "forge data",
    ],
  },
  board: {
    summary:
      "turn the impact graph of a symbol or file, or the decision log, into a board: JSON Canvas 1.0 (.forge/board-*.canvas, opens in Obsidian and other canvas tools) or a Mermaid flowchart to paste into Claude",
    usage:
      "forge board --impact <symbol|file> | --decisions [--format canvas|mermaid] [--out <file>]",
    strict: false,
    flags: [
      {
        flag: "--impact <symbol|file>",
        desc: "the blast radius from the atlas (run forge atlas build first)",
      },
      { flag: "--decisions", desc: "the decision log, oldest first" },
      {
        flag: "--format canvas|mermaid",
        desc: "JSON Canvas (default, written to .forge/) or Mermaid (printed)",
      },
      { flag: "--out <file>", desc: "write to this file instead" },
    ],
    examples: ["forge board --impact src/llm.js", "forge board --decisions --format mermaid"],
  },
  meeting: {
    summary:
      "bring a meeting's decisions and action items into the ledger: read a .vtt, .srt, .md or .txt transcript or notes file (e.g. a Claude Meetings export) and record each item as an unratified claim citing its file, line and speaker",
    usage: "forge meeting import <file> [--title <text>] [--date YYYY-MM-DD] [--dry-run] [--json]",
    strict: false,
    flags: [
      { flag: "--title <text>", desc: "the meeting's name (default: the file name)" },
      { flag: "--date YYYY-MM-DD", desc: "the meeting's date (default: today)" },
      { flag: "--dry-run", desc: "list what would be recorded; write nothing" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    examples: [
      "forge meeting import standup.vtt --dry-run",
      'forge meeting import notes.md --title "Release sync" --date 2026-11-28',
    ],
  },
  md: {
    summary:
      "the Markdown files an agent works from, as one chain: AGENTS.md (project instructions every agent reads; the build and test commands it names must exist), CLAUDE.md (short, and importing AGENTS.md with @AGENTS.md instead of copying it), SKILL.md (a name that matches its folder and a description), and spec.md, plan.md and tasks.md for each change in flight (with forge sdlc analyze's CRITICAL gaps); each marked needed or optional for this repository, since not every project needs all six",
    usage: "forge md [check] [--json]",
    strict: false,
    flags: [{ flag: "--json", desc: "machine-readable result" }],
    exit: ["0  the chain holds", "1  an error, or a file this repository needs is missing"],
    examples: ["forge md", "forge md --json"],
  },
  quota: {
    summary:
      "every coding agent's usage limits in one place, and what to do before they run out: Claude Code's 5-hour and weekly windows from its status line (and limit hits from transcripts), Claude Fable 5.2's estimated share of the weekly limit, Codex's windows from its rollouts, and Gemini or Kimi values you record; a plan that gives each queued task the lightest capable model or agent that finishes before a limit (wrap up at 85%, use room a reset would waste, Fable only for hard tasks), claims so sessions never take the same task, a hook note as windows fill, and an autopilot that runs the most important approved task in its own worktree, dry run unless --go, never pushing or merging",
    usage:
      'forge quota [status] | plan [--approved] | next | queue add "<task>" [--value 1-5] [--size S|M|L] [--hard] [--approve] [--agent <a>] | queue list|approve <id>|done <id>|import <change> | claim <id> | release <id> [--done] | note <agent> <window> <percent> [--resets <time>] | record | autopilot [--go] [--max-minutes N]  [--json]',
    strict: false,
    flags: [
      { flag: "--approved", desc: "plan: only tasks a person approved (what the autopilot sees)" },
      {
        flag: "--value <1-5>, --size S|M|L, --hard",
        desc: "queue add: how much the task matters, how big it is, and whether it needs a strong model",
      },
      { flag: "--approve", desc: "queue add: approve it for the autopilot at once" },
      {
        flag: "--agent <name>",
        desc: "queue add: pin the task to one agent (claude, codex, gemini, kimi)",
      },
      { flag: "--by <name>", desc: "claim/release: who holds the task (default this session)" },
      { flag: "--done", desc: "release: the task is finished" },
      {
        flag: "--resets <time>",
        desc: "note: when the window resets (an ISO time, or +90m / +2h)",
      },
      { flag: "--go", desc: "autopilot: actually run the task (otherwise a dry run)" },
      { flag: "--max-minutes <n>", desc: "autopilot: stop the run after n minutes (default 90)" },
      { flag: "--json", desc: "machine-readable output" },
    ],
    exit: [
      "0  done (a dry run, or nothing to do, is not an error)",
      "1  bad input, a claim held by someone else, or an autopilot run that stopped unfinished",
    ],
    examples: [
      "forge quota",
      'forge quota queue add "Fix the login redirect loop" --value 5 --size S --approve',
      "forge quota plan",
      "forge quota note gemini day 62 --resets +5h",
      "forge quota autopilot --go --max-minutes 60",
    ],
  },
  gemini: {
    summary:
      "the Gemini API's media and research tools without leaving the terminal: images, speech, music, video, questions about files, transcripts and background Deep Research, through the Interactions API with Node's own fetch; every paid call shows a dated estimate and sends nothing until --yes, --max-usd caps it and a spent daily forge budget refuses it; outputs are written inside the repository, never over a file, each with a JSON sidecar, and background jobs are kept in .forge/gemini/jobs.jsonl so they resume after a restart",
    usage:
      'forge gemini image|tts|music|video|research "<prompt>" [--out <file>] [--model <id>] [--voice <name>] [--yes] [--max-usd <n>] [--dry-run] [--force] [--json]  |  forge gemini analyze -i <file>... "<question>"  |  forge gemini transcribe <file> [--format md|srt|json|text]  |  forge gemini result <id> [--wait] | cancel <id> | jobs | models  [--json]',
    strict: false,
    flags: [
      {
        flag: "--out <file>",
        desc: "where to save the output, inside the repository (default a dated gemini-<kind>-… name)",
      },
      {
        flag: "--model <id>",
        desc: "use another model than the default (forge gemini models lists them)",
      },
      {
        flag: "-i, --input <file>",
        desc: "analyze: a file to send (repeatable): PDF, image, audio, video or text",
      },
      { flag: "--voice <name>", desc: "tts: a prebuilt voice name" },
      { flag: "--format md|srt|json|text", desc: "transcribe: the transcript format (default md)" },
      { flag: "--yes", desc: "spend the shown estimate; without it nothing is sent" },
      { flag: "--max-usd <n>", desc: "refuse when the estimate's worst case is above n dollars" },
      { flag: "--dry-run", desc: "print the request body and the estimate; send nothing" },
      { flag: "--force", desc: "replace an existing output file" },
      { flag: "--wait", desc: "result: poll until the job finishes, then save its output" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  done, or the estimate was shown (nothing sent without --yes)",
      "1  refused by --max-usd or the daily budget, an API error, a failed job, or bad input",
    ],
    examples: [
      'forge gemini image "a lighthouse at dawn, flat illustration" --out media/lighthouse.png',
      'forge gemini analyze -i invoice.pdf "List the line items and the total" --yes',
      "forge gemini transcribe standup.m4a --format srt --yes",
      'forge gemini research "How do EU AI Act obligations apply to a hosting provider?" --yes',
      "forge gemini result <id> --wait",
    ],
  },
  skill: {
    summary:
      "draft a skill from what this repository has actually learned: admitted guides, active lessons and fix or revert commits, filtered by a topic, each rule naming where it came from; the draft is scanned with the skill-gate rules and only written (to .claude/skills/<name>/SKILL.md) with --write, never over a critical finding",
    usage:
      'forge skill mint "<name>" [--topic "<words>"] [--from guides,lessons,git] [--write] [--json]',
    strict: false,
    flags: [
      { flag: '--topic "<words>"', desc: "only rules and failures that mention these words" },
      { flag: "--from <list>", desc: "sources: guides, lessons, git (default all three)" },
      {
        flag: "--write",
        desc: "save the draft as .claude/skills/<name>/SKILL.md (never overwrites)",
      },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  drafted (and written with --write)",
      "1  nothing to mint, a critical scan finding with --write, or bad input",
    ],
    examples: [
      'forge skill mint "Harness hardening" --topic "harness approval"',
      'forge skill mint "Release rules" --from guides,lessons --write',
    ],
  },
  "release-check": {
    summary:
      "what a build or publish folder would hand to everyone who downloads it: source maps that carry the original source (sourcesContent, also inlined), sourceMappingURL lines, environment files, private keys and key stores, registry tokens, debug symbols, a .git folder, and credential-shaped strings; read-only and offline, it reports paths and counts and never prints a secret",
    usage: "forge release-check <dir> [--json]",
    strict: false,
    flags: [{ flag: "--json", desc: "machine-readable result" }],
    exit: [
      "0  nothing at error level",
      "1  an error-level finding (original source in a map, a key, an environment file, a token) or bad input",
    ],
    examples: ["forge release-check dist", "forge release-check build --json"],
  },
  peer: {
    summary:
      "ask a teammate's agent a question, with a person approving every message that leaves: X25519 + HKDF + AES-256-GCM sealing per recipient, an Ed25519 signature on every envelope, replay protection, and a safety number to compare by voice; envelopes travel through a shared folder or a small mailbox server that stores ciphertext only; approve refuses without an interactive terminal, and received text is shown as data, not instructions",
    usage:
      'forge peer init --name <you> | invite | add <code> [--name <alias>] (--folder <dir> | --url <mailbox> [--token-env <VAR>]) | peers | ask <peer> "<text>" | reply <id> "<text>" | outbox | approve <id> | discard <id> | inbox [--all] [--json] | log [--json] | serve --dir <store> [--port N] | serve --dir <store> --add-token <fingerprint> [--name <who>]',
    strict: false,
    flags: [
      {
        flag: "--name <name>",
        desc: "init: this machine's name; add: what to call the peer; serve --add-token: whose token",
      },
      {
        flag: "--folder <dir>",
        desc: "add: a folder both of you sync or share; envelopes are written there",
      },
      {
        flag: "--url <mailbox>",
        desc: "add: a forge peer serve mailbox (https, or http on loopback)",
      },
      {
        flag: "--token-env <VAR>",
        desc: "add: a FORGE_PEER_* variable holding your mailbox token (default FORGE_PEER_TOKEN; no other name is read)",
      },
      { flag: "--all", desc: "inbox: every stored message, not only the new ones" },
      { flag: "--dir <store>", desc: "serve: where the mailbox keeps envelopes and token hashes" },
      {
        flag: "--port <n>",
        desc: "serve: port on 127.0.0.1 (default 8787; publish it through a TLS proxy)",
      },
      {
        flag: "--add-token <fingerprint>",
        desc: "serve: issue a token for that peer, printed once",
      },
      { flag: "--json", desc: "inbox, log: machine-readable" },
    ],
    env: ["FORGE_PEER_TOKEN   your mailbox token (or the variable named with --token-env)"],
    exit: ["0  done", "1  bad input, no identity, a refused approval, or a transport error"],
    examples: [
      "forge peer init --name juber",
      "forge peer add forgepeer1.eyJ2Ijo... --name sara --folder ~/Dropbox/agents",
      'forge peer ask sara "How does /v2/orders paginate?"',
      "forge peer approve 3fa1c0d2e4b5a6978877665544332211",
      "forge peer inbox",
    ],
  },
  "discover-audit": {
    summary:
      "can search engines and AI answer engines find, read and cite a site, reported under five pillars (SEO, AEO, GEO, AIO, SXO): robots.txt per crawler by its vendor-documented token (search, AI search, training, user fetches), the sitemap, llms.txt (a proposal), titles, descriptions, canonicals, noindex and Open Graph, structured data (Organization/LocalBusiness, Article with author and dates, FAQPage), name/address/phone consistency, answer-ready content, internal links (click depth, orphan and broken links, generic anchor text), near-duplicate pages from one template, text before JavaScript, data tables, image alt text, the mobile viewport and, with --crux, Chrome UX Report field data (LCP, INP, CLS at p75), each finding with its source; plus a dated log of where the brand appeared per surface, and Search Console, Bing and GA4 CSV exports compared period over period",
    usage:
      'forge discover-audit <site-folder|url> [--remote] [--pages N] [--crux [--form-factor PHONE|DESKTOP|TABLET]] [--json]  |  forge discover-audit metrics <export.csv> [--previous <export.csv>] [--json]  |  forge discover-audit track add --surface <name> --query "<q>" --found yes|no [--where <rank|url>] [--note <text>] [--date YYYY-MM-DD]  |  forge discover-audit track report [--weeks N] [--json]',
    strict: false,
    flags: [
      { flag: "--remote", desc: "allow a non-loopback URL (off by default, like uicheck)" },
      { flag: "--pages <n>", desc: "pages to read (default 50 in a folder, 20 by URL)" },
      { flag: "--json", desc: "machine-readable result" },
      {
        flag: "--crux",
        desc: "add Chrome UX Report field data for the site's public origin (needs CRUX_API_KEY; one request to Google)",
      },
      {
        flag: "--form-factor PHONE|DESKTOP|TABLET",
        desc: "with --crux: field data for one device type (default: all)",
      },
      {
        flag: "--previous <export.csv>",
        desc: "metrics: an export of the same kind for the earlier period, to compare against",
      },
      {
        flag: "--surface <name>",
        desc: "track add: where you looked (google, chatgpt, claude, perplexity, reddit, google-play…)",
      },
      { flag: "--query <q>", desc: "track add: the search or question" },
      { flag: "--found yes|no", desc: "track add: whether the brand appeared" },
      { flag: "--where <text>", desc: "track add: the rank, or the URL that was cited" },
      { flag: "--weeks <n>", desc: "track report: weeks to show (default 8)" },
    ],
    env: [
      "CRUX_API_KEY   a Google Cloud API key with the Chrome UX Report API enabled; read only with --crux and sent only to chromeuxreport.googleapis.com",
    ],
    exit: [
      "0  no error-level finding, or recorded/reported",
      "1  an error-level finding (a search crawler blocked, home page noindex, broken JSON-LD…) or bad input",
    ],
    examples: [
      "forge discover-audit ./public",
      "forge discover-audit https://example.com --remote --pages 10",
      "forge discover-audit https://example.com --remote --crux --form-factor PHONE",
      "forge discover-audit metrics pages-this-month.csv --previous pages-last-month.csv",
      'forge discover-audit track add --surface chatgpt --query "best web hosting in dubai" --found yes --where "cited, 2nd source"',
      "forge discover-audit track report --weeks 12",
    ],
  },
  gantt: {
    summary:
      "a JSON plan to an interactive Gantt chart: the schedule computed in code (working days with holidays, dependencies, the critical path by CPM with each task's slack), written as one self-contained HTML page with no network where bars drag to move and resize, arrow keys move them, successors reschedule, and the edited plan exports as JSON; also from a forge batch plan or the intent/ changes",
    usage:
      "forge gantt <plan.json> [--out gantt.html] [--json] [--today YYYY-MM-DD]  |  forge gantt --from batch <id>|sdlc [--out gantt.html] [--json]",
    strict: false,
    flags: [
      {
        flag: "--out <file>",
        desc: "the page to write (default gantt.html; replaces only a page this command wrote)",
      },
      {
        flag: "--json",
        desc: "print the computed schedule instead of writing the page (unless --out is also given)",
      },
      {
        flag: "--from batch <id>|sdlc",
        desc: "build the plan from a forge batch plan, or from the intent/ changes",
      },
      { flag: "--today <date>", desc: "the date to anchor a plan with no start (default: today)" },
    ],
    exit: [
      "0  written or printed",
      "1  bad plan (unknown dependency, cycle, bad date) or bad input",
    ],
    examples: [
      "forge gantt plan.json",
      "forge gantt plan.json --json",
      "forge gantt --from batch migrate-logger-1a2b --out batch.html",
    ],
  },
  brief: {
    summary:
      "the anatomy of a strong prompt for a deliverable: write the eight-part brief to fill (task and what success means, context files to read first, a reference with its patterns as Always/Never rules, a success brief, rules, ask before executing, the three rules that matter most and a plan of at most five steps, alignment before work), and check a filled brief in code",
    usage:
      'forge brief new "<task>" [--files a.md,b.md] [--reference ref.md] [--out brief.md]  |  forge brief check <brief.md> [--json]',
    strict: false,
    flags: [
      {
        flag: "--files <list>",
        desc: "new: context files the model must read first, comma separated",
      },
      { flag: "--reference <file>", desc: "new: the reference to match" },
      {
        flag: "--out <file>",
        desc: "new: where to write the brief (default brief.md; never overwrites)",
      },
      { flag: "--json", desc: "check: machine-readable result" },
    ],
    exit: [
      "0  written, or the brief passes every check",
      "1  a part is missing or unfilled, or bad input",
    ],
    examples: [
      'forge brief new "write the Q4 board memo" --files context.md,numbers.md',
      "forge brief check brief.md",
    ],
  },
  standup: {
    summary:
      "every local coding-agent session on one board: Claude Code, Codex and Mistral Vibe, with who is working, who waits for you, who is blocked or stalled, each session's sub-agents, and the sessions of past days; it reads the agents' own session files (head and tail only), sends nothing and spends no tokens; statuses are inferred and say why",
    usage:
      "forge standup [--since 24h] [--agent claude|codex|vibe] [--json]  |  forge standup history [--days 7] [--json]  |  forge standup watch [--every 5]",
    strict: false,
    flags: [
      { flag: "--since <t>", desc: "sessions active within this window: 90m, 24h (default), 7d" },
      { flag: "--agent <name>", desc: "only claude, codex or vibe sessions (repeatable)" },
      { flag: "--days <n>", desc: "history: how many days back (default 7)" },
      { flag: "--every <s>", desc: "watch: seconds between refreshes (default 5)" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    env: [
      "CLAUDE_CONFIG_DIR  Claude Code's config folder (default ~/.claude); transcripts are under projects/",
      "CODEX_HOME  Codex's home folder (default ~/.codex); sessions are under sessions/",
      "VIBE_HOME  Mistral Vibe's home folder (default ~/.vibe); sessions are under logs/session/",
    ],
    exit: ["0  the board was shown", "1  bad input"],
    examples: [
      "forge standup",
      "forge standup --since 2h --json",
      "forge standup history --days 3",
    ],
  },
  vault: {
    summary:
      "the mechanical side of a self-organising second brain in a folder of markdown notes (inbox, notes, people, projects, sources, daily, index.md): set it up, run the monthly clean-up as checks (broken links, missing parts, notes with fewer than 2 links, orphans, duplicates, an index over 200 lines), find the notes that answer a question with quotes and paths, resurface an old note that fits current work, gather the daily or weekly digest, and show word by word what an agent changed in the notes (since a snapshot, or a git revision); an Obsidian vault (.obsidian/) is read as one: YAML tags and aliases, links through aliases, template folder skipped, and the forge layout rules only where the vault uses forge's folders; local and offline",
    usage:
      'forge vault init [<dir>]  |  forge vault check [<dir>]  |  forge vault ask "<question>" [<dir>]  |  forge vault resurface [<dir>] [--topic "<words>"]  |  forge vault digest daily|weekly [<dir>] [--date YYYY-MM-DD] [--write]  |  forge vault diff [<dir>] [--snapshot | --since <rev>]  [--json]',
    strict: false,
    flags: [
      {
        flag: '--topic "<words>"',
        desc: "resurface: what you are working on (default: the last week's notes)",
      },
      { flag: "--date <d>", desc: "digest: the day to digest (default today)" },
      {
        flag: "--write",
        desc: "digest: save daily/<date>.md or daily/<date>-weekly.md (never overwrites)",
      },
      {
        flag: "--snapshot",
        desc: "diff: save the notes as they are now, to compare against later",
      },
      { flag: "--since <rev>", desc: "diff: compare with a git revision instead of the snapshot" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  done; check found no broken link or note missing its parts",
      "1  bad input, or check found an error",
    ],
    examples: [
      "forge vault init ~/brain",
      "forge vault check ~/brain",
      'forge vault ask "what did we decide about pricing" ~/brain',
      "forge vault digest daily ~/brain --write",
      "forge vault diff --snapshot ~/brain",
      "forge vault diff ~/brain",
    ],
  },
  aios: {
    summary:
      "the final checks of an AI operating-system guide (from the ai-os-designer skill), run by code: the nine sections, three to five agent blueprints each with purpose, system prompt, responsibilities, inputs, outputs, tools, success criteria and guardrails, every agent in the workflow, a named human approval point, a 7-day plan covering every day, and no placeholder text",
    usage: "forge aios check <guide.md> [--json]",
    strict: false,
    flags: [{ flag: "--json", desc: "machine-readable result" }],
    exit: ["0  the guide passes every check", "1  a check failed, or bad input"],
    examples: ["forge aios check docs/ai-os/support-desk.md"],
  },
  method: {
    summary:
      "the product-development pipeline's deterministic gates. `check value`: the uniqueness/value/pain-point gate over intent/<change>/value.json — FAIL on a missing field, placeholder or [NEEDS CLARIFICATION]; WEAK on fewer than two alternatives, no do-nothing/manual baseline, only claimed (not observed/committed) evidence, fewer than three people, no one who paid time/money/reputation (the Mom Test), a vanity metric or an unmeasured target; RICE with author confidence only ever lowered. `check ux`: the agentic-UX gate over intent/<change>/agent-ux.json — each action's oversight against the consequence × reversibility matrix (a proposed synthesis, Dec 2026), limits enforced outside the model, stop and pause, failure states, a handoff owner, memory inspect/correct/forget with off meaning off, AI disclosure; WEAK on blanket confirmation, untested recovery, a thin approval card, or missing thresholds and launch gates. Neither calls a model; a PASS means only 'no deterministic objection', and every run prints what it cannot verify",
    usage: `forge method check value|ux <change> [--json]`,
    strict: false,
    subcommands: ["check"],
    flags: [{ flag: "--json", desc: "the full result, notVerified list included" }],
    exit: ["0  PASS — no objection", "2  WEAK — gaps named", "1  FAIL — or a missing/invalid file"],
    examples: ["forge method check value my-change", "forge method check ux my-change --json"],
  },
  sdlc: {
    summary:
      "the AI-native SDLC artifact chain from Anthropic's playbook: start a change as intent/<date>-<slug>/intent.md, hold intent.md, spec.md and plan.md to their required parts, read each change's stage and stage times from git, run a deterministic control band (rolling mean and σ, Western Electric rules, tiers from bands.json) that writes a breach as the next intent.md, and the spec-driven steps: a constitution of MUST/SHOULD rules, spec.md and plan.md scaffolded from the intent, clarify (what is still vague), tasks.md from the plan with [P] for tasks that share no file, analyze (every requirement has a task and a test, every constitution rule answered), converge (the diff against the task list), bug records whose verdict needs a test that failed before and passes now, and GitHub issues from the tasks; it never calls a model",
    usage:
      'forge sdlc intent "<title>" [--source idea|ticket|incident]  |  forge sdlc check <file>...  |  forge sdlc status  |  forge sdlc band --config <bands.json> --data <readings.csv|json> [--write-intent]  |  forge sdlc fence --config <fences.json> --agent <name>|--account <login> [--base <ref>]  |  forge sdlc living --config <fences.json> [--base <ref>]  |  forge sdlc usage add --issue <n> --phase <p> --agent <a> --tokens <n> --cost <usd>  |  forge sdlc usage report [--issue <n>]  |  forge sdlc constitution  |  forge sdlc spec|plan|clarify|tasks|analyze <change>  |  forge sdlc converge <change> [--base <ref>] [--dry-run]  |  forge sdlc bug "<symptom>"  |  forge sdlc bug check <bug.md> [--run "<test command>"]  |  forge sdlc issues <change> [--create]  [--json]',
    strict: false,
    flags: [
      { flag: "--source <s>", desc: "intent: idea (default), ticket or incident" },
      {
        flag: "--config <file>",
        desc: "band: the band config (metric, baseline rolling_<days>d, rules, tiers with action/tools/routes, systems)",
      },
      { flag: "--data <file>", desc: "band: readings as CSV (timestamp,value) or JSON" },
      {
        flag: "--write-intent",
        desc: "band: at the diagnose or propose tier, write the breach as the next intent.md (never overwrites)",
      },
      {
        flag: "--agent <name>",
        desc: "fence: the agent whose change is checked against its folders in fences.json; usage add: the agent of the phase",
      },
      {
        flag: "--account <login>",
        desc: 'fence: the account that opened the pull request; fences.json "accounts" maps it to an agent (its author cannot choose it, unlike a branch name)',
      },
      {
        flag: "--base <ref>",
        desc: "fence, living: compare with this ref's merge base (default HEAD~1; in CI the PR base, e.g. origin/main)",
      },
      { flag: "--issue <n>", desc: "usage: the issue or change the tokens belong to" },
      { flag: "--phase <p>", desc: "usage add: refine, design, build, test, …" },
      { flag: "--tokens <n>", desc: "usage add: tokens used in the phase" },
      { flag: "--cost <usd>", desc: "usage add: cost of the phase in US dollars" },
      { flag: "--dry-run", desc: "converge: report without adding tasks to tasks.md" },
      {
        flag: '--run "<cmd>"',
        desc: "bug check: run the test now (no shell; the command and its arguments)",
      },
      {
        flag: "--create",
        desc: "issues: file the open tasks with gh and write each issue number onto its task",
      },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  done; check, fence and living passed; band within limits or at the log tier",
      "1  bad input, a file that exists, a check that failed, a change outside the agent's fence, code changed without its living context, analyze found a CRITICAL gap, or a bug is not verified",
      "2  band: a breach at the diagnose or propose tier",
    ],
    examples: [
      'forge sdlc intent "Claims status self-service"',
      "forge sdlc check intent/2026-11-29-claims-status-self-service/intent.md",
      "forge sdlc band --config bands.json --data ci_failure_rate.csv --write-intent",
      "forge sdlc spec claims-status && forge sdlc plan claims-status && forge sdlc tasks claims-status",
      "forge sdlc analyze claims-status",
      'forge sdlc bug check intent/bugs/2026-11-29-pager-skips-page-2/bug.md --run "node --test test/orders.test.js"',
    ],
  },
  "mail-audit": {
    summary:
      "can a domain's mail be delivered and trusted, from its DNS: MX and null MX, SPF (one record, the 10-lookup and 2-void-lookup limits counted through every include and redirect, risky terms), DKIM keys at the selectors you name (revoked, RSA size, Ed25519), DMARC (policy, reports, pct, testing, alignment), Google's and Yahoo's sender rules, MTA-STS (the record and the policy file, its mx lines against the real MX hosts), TLS-RPT and BIMI; each finding cites its RFC or the vendor's page. It makes live DNS queries and at most one HTTPS GET, of the MTA-STS policy",
    usage: "forge mail-audit <domain> [--selector <s>]… [--json]",
    strict: true,
    flags: [
      {
        flag: "--selector <s>",
        multiple: true,
        desc: "a DKIM selector to check, such as google or s1 (repeat for more, at most 10); without one DKIM is not checked",
      },
      { flag: "--json", desc: "machine-readable result: findings and a summary" },
    ],
    exit: ["0  no error-level finding", "1  an error-level finding, or bad input"],
    examples: [
      "forge mail-audit example.com",
      "forge mail-audit example.com --selector google --selector s1",
      "forge mail-audit example.com --json",
    ],
  },
  appstore: {
    summary:
      "pre-submission checks for the App Store and Google Play: purpose strings, the privacy manifest and required-reason APIs (ITMS-91053), tracking, account deletion, login options, a restore path for In-App Purchase, Play's target API level and restricted permissions, cleartext and debuggable builds; each finding cites Apple's or Google's own page; reads files only, and a clean scan is not an approval",
    usage:
      'forge appstore scan [<dir>] [--platform ios|android|all] [--with "<command>"] [--json]  |  forge appstore rules [--platform ios|android] [--json]',
    strict: false,
    flags: [
      { flag: "--platform <p>", desc: "ios, android or all (default all)" },
      {
        flag: '--with "<command>"',
        desc: "also run a checker you installed (such as your own compliance toolkit) in the project folder and report its exit code and output",
      },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  no error-level finding (and the --with command exited 0)",
      "1  an error-level finding, a failed --with command, or bad input",
    ],
    examples: [
      "forge appstore scan",
      "forge appstore scan ./mobile --platform ios --json",
      "forge appstore rules --platform android",
    ],
  },
  loop: {
    summary:
      "a two-model agent loop: a smart model plans the task and checks each step, a fast model does each step; on the Gemini Enterprise Agent Platform it is Google's Neon-plans, Hydrogen-works pattern chained by previous_interaction_id, elsewhere forgekit's own providers (Claude, OpenAI, Gemini API); text in, text out, it runs no tool or command",
    usage:
      'forge loop "<task>" [--backend gemini|http] [--planner <model>] [--worker <model>] [--planner-thinking low|medium|high|xhigh] [--worker-thinking <level>] [--max-steps <n>] [--max-fixes <n>] [--json]',
    strict: false,
    flags: [
      {
        flag: "--backend gemini|http",
        desc: "gemini: the Agent Platform Interactions API (needs GOOGLE_CLOUD_PROJECT and gcloud); http: forgekit's providers. Default: gemini when GOOGLE_CLOUD_PROJECT is set",
      },
      {
        flag: "--planner <model>",
        desc: "the planning and checking model (default gemini-4-neon, or the opus tier)",
      },
      {
        flag: "--worker <model>",
        desc: "the step model (default gemini-4-hydrogen, or the haiku tier)",
      },
      {
        flag: "--planner-thinking <l>",
        desc: "gemini: the planner's thinking_level (default high)",
      },
      {
        flag: "--worker-thinking <l>",
        desc: "gemini: the worker's thinking_level (default medium)",
      },
      { flag: "--max-steps <n>", desc: "at most this many steps (default 8)" },
      { flag: "--max-fixes <n>", desc: "retries per step after a FIX (default 2)" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    env: [
      "GOOGLE_CLOUD_PROJECT  the Google Cloud project for the gemini backend",
      "GOOGLE_CLOUD_LOCATION  its location: global (default), us or eu",
    ],
    exit: [
      "0  every step was approved",
      "1  no backend, a refused or failed call, or a step left blocked",
    ],
    examples: [
      'forge loop "Make a 3-step plan to move our REST service to gRPC in Go"',
      'forge loop "Write migration notes for the v2 API" --backend http --max-steps 4',
    ],
  },
  batch: {
    summary:
      "parallel builds in six moves: map a repo-wide change and split it into units with exclusive file ownership, approve the plan, give each unit its own git worktree and branch (with .worktreeinclude files, a port and setup), brief or run a worker per unit, check each unit, then merge them in a throwaway worktree and run the combined checks; never merges into your branch or pushes",
    usage:
      'forge batch plan "<change>" (--files <paths…> | --grep <regex>) [--max-units <n>] [--check "<cmd>"] [--id <id>] [--json] | forge batch show|approve|isolate|status|integrate|clean <id> | forge batch brief <id> <unit> | forge batch check <id> [--unit <u>] | forge batch run <id> --host claude --budget-usd <n> [--max-workers <n>]',
    strict: false,
    flags: [
      { flag: "--files <paths…>", desc: "plan: the files the change touches (list them last)" },
      { flag: "--grep <regex>", desc: "plan: every tracked file matching this pattern" },
      { flag: "--max-units <n>", desc: "plan: at most this many units (default 30)" },
      { flag: '--check "<cmd>"', desc: "plan and integrate: the check each unit must pass" },
      { flag: "--id <id>", desc: "plan: the batch id (default: from the change text)" },
      { flag: '--setup "<cmd>"', desc: "isolate: run in each new worktree, e.g. npm ci" },
      { flag: "--port-base <n>", desc: "isolate: unit ports start here (default 4100)" },
      { flag: "--unit <u>", desc: "check: one unit only" },
      { flag: "--host claude", desc: "run: start Claude Code workers (paid)" },
      { flag: "--budget-usd <n>", desc: "run: the total spend cap, split across units (required)" },
      { flag: "--max-workers <n>", desc: "run: at most this many at once (default 4)" },
      { flag: "--by <name>", desc: "approve: who approved (default: git user.name)" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  done; for check and integrate, everything passed",
      "1  refused (not approved, overlapping owners, no budget), a failing check, or a merge conflict",
    ],
    examples: [
      'forge batch plan "migrate src/ to the v2 logger" --grep "logger\\.v1"',
      "forge batch approve migrate-src-to-the-1a2b",
      'forge batch isolate migrate-src-to-the-1a2b --setup "npm ci"',
      "forge batch brief migrate-src-to-the-1a2b u01-src-api",
      "forge batch check migrate-src-to-the-1a2b",
      "forge batch integrate migrate-src-to-the-1a2b",
    ],
  },
  humanize: {
    summary:
      "measure a draft against the humanizer method — decoration, idle sentences, claim backing, reader fit and distance from the author's own voice — audit its claims against a facts file, store an author's voice profile, run a rewrite loop where a language model only proposes edits and code accepts the ones that keep every backed claim and add none, and gate a rewrite on four checks (facts kept, no taboo phrase, readable rhythm, limited drift) with presets and a project taboo list that grows",
    usage:
      'forge humanize score <file> [--facts <file>] [--reader <file>] [--json] [--author <files…>] | forge humanize audit <file> --facts <file> [--llm] [--json] | forge humanize calibrate --author <files…> | forge humanize rewrite <file> --facts <file> [--preset <p>] [--reader <file>] [--out <file>] [--json] [--author <files…>] | forge humanize check <draft> <rewrite> [--preset <p>] [--facts <file>] [--reader <file>] [--json] | forge humanize taboo list|add "<phrase>" [--category <c>]',
    strict: false,
    flags: [
      {
        flag: "--facts <file>",
        desc: "the facts the author stands behind, one per line; claims are checked against it",
      },
      {
        flag: "--reader <file>",
        desc: "text the reader wrote; its words are the reader's vocabulary",
      },
      {
        flag: "--author <files…>",
        desc: "the author's own writing samples (list them last); default: .forge/voice-profile.json",
      },
      { flag: "--llm", desc: "check claims with a language model instead of the lexical test" },
      { flag: "--out <file>", desc: "rewrite: write the new text here" },
      {
        flag: "--preset <p>",
        desc: "check and rewrite: general, blog, email, docs or social (sentence range, rhythm minimum, drift limit)",
      },
      { flag: "--category <c>", desc: "taboo add: the phrase's category (default custom)" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  done; for check, every gate check passed",
      "1  a usage error, a missing file, or (check) a gate check failed",
    ],
    examples: [
      "forge humanize score draft.md --facts facts.md --reader replies.md",
      "forge humanize audit draft.md --facts facts.md",
      "forge humanize calibrate --author post1.md post2.md post3.md",
      "forge humanize rewrite draft.md --facts facts.md --preset blog --out draft.new.md",
      "forge humanize check draft.md draft.new.md --preset blog --facts facts.md",
      'forge humanize taboo add "game-changing synergy" --category hype',
    ],
  },
  impact: {
    summary:
      "hazard-aware blast radius — SCC-aware propagation + data-driven threshold from PageRank centrality and ledger incident history",
    usage:
      'forge impact <symbol|file> [--json] [--basic] [--all-relations] | forge impact --diff [--staged | --since <ref>] [--json] | forge impact --record [--command "<test command with {file}>"] [--jobs <n>] [--json]',
    flags: [
      { flag: "--json", desc: "machine-readable report" },
      {
        flag: "--diff",
        desc: "impact of the working diff (vs HEAD, plus untracked files): coupled invariants the graph cannot see — a set a require-all validator quantifies over, a store a sibling binary writes — then the graph's dependents",
      },
      { flag: "--staged", desc: "diff mode over the index instead of the working tree" },
      { flag: "--since <ref>", desc: "diff mode against this git ref instead of HEAD" },
      {
        flag: "--all-relations",
        desc: "also walk sibling and forward relations (recall instrument; much larger, noisier answer)",
      },
      {
        flag: "--basic",
        desc: "skip hazard-aware enhancements (fixed threshold, no SCC expansion)",
      },
      {
        flag: "--record",
        desc: "run each test file under V8 coverage and save which functions it executes (.forge/runtime-map.json); later queries list the tests that run the target, including ones the import graph misses",
      },
      {
        flag: '--command "<cmd {file}>"',
        desc: "with --record: the per-file test command (default: the project's runner, e.g. node --test {file})",
      },
      { flag: "--jobs <n>", desc: "with --record: test files run at once (default 4)" },
    ],
    examples: [
      "forge impact --record",
      "forge impact src/atlas.js",
      "forge impact computeTax --json",
      "forge impact src/val.js --basic",
      "forge impact --diff",
    ],
  },
  collide: {
    summary:
      "parallel-session conflict radar — who else recently touched the files (or their import neighbors) you are editing",
    usage: "forge collide [<file>…] [--json]",
    strict: true,
    flags: [
      {
        flag: "[<file>…]",
        desc: "check these files instead of the working diff",
      },
      {
        flag: "--json",
        desc: "machine-readable report: risk, the sessions found, and the files in play",
      },
    ],
    exit: ["0  always once the check ran: a collision is advice to coordinate, not a failure"],
    examples: ["forge collide", "forge collide src/auth.js --json"],
  },
  rank: {
    summary:
      "load-bearing code — PageRank centrality × past-incident history, circular-dependency clusters, chokepoint files",
    usage: 'forge rank [--top <n>] [--task "<terms>"] [--json]',
    strict: true,
    flags: [
      {
        flag: "--top <n>",
        int: { min: 1 },
        desc: "how many files and symbols to list (default 15)",
      },
      {
        flag: '--task "<terms>"',
        desc: "rank around a task: the symbols and files it names seed a personalised PageRank, so the list shows what that task leans on",
      },
      { flag: "--json", desc: "machine-readable full report" },
    ],
    exit: [
      "0  the report was computed",
      "1  no code atlas yet (run `forge atlas build`), or a usage error",
    ],
    examples: [
      "forge rank",
      "forge rank --top 5 --json",
      'forge rank --task "change verifyHandshake"',
    ],
  },
  substrate: "one pre-action gate: assumptions, route, impact, scope, memory, verify",
  scope: "decompose files into independent clusters (+ coupled files you didn't name)",
  anchor: {
    summary:
      "goal-drift check — are your actual (git) changes still on the stated goal? set/show/clear keep the goal across sessions",
    usage: 'forge anchor ["<goal>"] [--json] | forge anchor set "<goal>" | show | clear [--json]',
    strict: true,
    subcommands: ["set", "show", "clear"],
    flags: [
      {
        flag: '["<goal>"]',
        desc: "the goal to check the changes against; without it the goal stored by `anchor set` is used",
      },
      {
        flag: "--json",
        desc: "machine-readable result: the drift report, or {goal} for set and show, {cleared} for clear",
      },
    ],
    exit: [
      "0  the changes were checked, on goal or not (drift is advice); or the goal was set, shown or cleared",
      "1  no goal given and none stored; `set` refused (empty, or it looks like a secret); or a usage error",
    ],
    examples: [
      'forge anchor set "make the billing export resumable"',
      "forge anchor",
      'forge anchor "fix the login redirect" --json',
      "forge anchor clear",
    ],
  },
  handoff: "bounded session snapshot — rewrite .forge/state.md, re-injected each session start",
  steer: {
    summary:
      "redirect a running agent from another terminal — the next tool call it makes in this project receives your message, once",
    usage: 'forge steer "<text>" | forge steer --list | forge steer --clear [--json]',
    flags: [
      {
        flag: '"<text>"',
        desc: "the message, queued for this project (the nearest directory holding .git, else the current directory) in your own state directory, never in the project; it reaches the agent labelled as yours, at the next PreToolUse of an edit or any PostToolUse",
      },
      {
        flag: "--list",
        desc: "show the messages still waiting, and any old in-project queue file (never delivered)",
      },
      { flag: "--clear", desc: "drop every waiting message" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  the message was queued, or the queue was listed or cleared",
      "1  no message given, the message looks like a secret or an instruction override, or the queue stayed busy",
    ],
    env: ["FORGE_STEER   0 stops delivery; queued messages wait"],
    examples: [
      'forge steer "use the v2 endpoint, the v1 one is being removed"',
      "forge steer --list",
      "forge steer --clear",
    ],
  },
  choose: {
    summary:
      "choose between options from a decision file, with the maths shown: musts remove options (an unknown fact on a must removes it too), a weighted score ranks the rest, the exact weight change that would flip the pick, and the share of weightings drawn around yours (seeded) that each option wins, ending in one sentence that justifies the pick; facts come from a sourced catalog (databases: PostgreSQL, MySQL, SQLite, MongoDB, Redis) or the decision file, and nothing calls a model",
    usage:
      "forge choose <decision.json> [--catalog <name>] [--samples <n>] [--seed <n>] [--json] | questions <catalog> [--json] | catalogs [--json]",
    strict: true,
    subcommands: ["decide", "questions", "catalogs"],
    defaultSub: "decide",
    flags: [
      {
        flag: "--catalog <name>",
        for: ["decide"],
        desc: "the facts catalog to use (overrides the file's catalog field); see `forge choose catalogs`",
      },
      {
        flag: "--samples <n>",
        for: ["decide"],
        int: { min: 100, max: 100000 },
        desc: "weightings drawn around yours for the win shares (default 5000)",
      },
      {
        flag: "--seed <n>",
        for: ["decide"],
        int: { min: 0, max: 2147483647 },
        desc: "seed for the drawn weightings, so a run repeats exactly (default 1)",
      },
      { flag: "--json", desc: "machine-readable result, with the one-sentence justification" },
    ],
    exit: ["0  a result was printed (including no option meeting every must)", "1  bad input"],
    examples: [
      "forge choose questions databases",
      "forge choose decision.json",
      "forge choose decision.json --samples 20000 --seed 7 --json",
    ],
  },
  experiment: {
    summary:
      "plan and read an A/B test and a funnel with the maths shown: visitors needed per arm, a sample-ratio-mismatch check of the traffic split, two arms compared with a fixed-sample interval and one that stays valid however often you look, funnel conversion with exact intervals and the biggest drop, and a linter for UTM-tagged links against GA4's campaign parameters; it works on the counts you give and calls no network or model",
    usage:
      "forge experiment size --baseline <p> --mde <x> [--absolute] [--alpha <a>] [--power <p>] [--ratio <r>] [--json] | srm <count> <count>… [--weights <a,b,…>] [--json] | compare --a <conversions>/<visitors> --b <conversions>/<visitors> [--alpha <a>] [--json] | funnel <name>:<count>,…|<file.json|file.csv> [--alpha <a>] [--json] | utm <file> [--json]",
    strict: true,
    subcommands: ["size", "srm", "compare", "funnel", "utm"],
    defaultSub: null,
    flags: [
      {
        flag: "--baseline <p>",
        for: ["size"],
        desc: "the control's conversion rate now, as 0.05 or 5%",
      },
      {
        flag: "--mde <x>",
        for: ["size"],
        desc: "the smallest change worth finding, relative to the baseline (0.1 or 10% is a tenth more); a drop is written --mde=-10%",
      },
      {
        flag: "--absolute",
        for: ["size"],
        desc: "read --mde as percentage points added to the baseline (1% takes 5% to 6%)",
      },
      {
        flag: "--alpha <a>",
        for: ["size", "compare", "funnel"],
        desc: "the false-positive rate, two-sided (default 0.05); intervals are at 1 - alpha",
      },
      {
        flag: "--power <p>",
        for: ["size"],
        desc: "the chance of finding a real change of that size (default 0.8)",
      },
      {
        flag: "--ratio <r>",
        for: ["size"],
        desc: "visitors in B for each visitor in A (default 1)",
      },
      {
        flag: "--weights <a,b,…>",
        for: ["srm"],
        desc: "the planned split, one weight per arm in any scale, such as 50,50 or 1,2 (default equal)",
      },
      {
        flag: "--a <conversions>/<visitors>",
        for: ["compare"],
        desc: "arm A, the control, such as 120/2400",
      },
      { flag: "--b <conversions>/<visitors>", for: ["compare"], desc: "arm B, the variant" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    exit: [
      "0  a result was printed",
      "1  bad input, a sample ratio mismatch (srm), or a link with an error (utm)",
    ],
    examples: [
      "forge experiment size --baseline 5% --mde 10%",
      "forge experiment srm 50421 49390",
      "forge experiment compare --a 480/10000 --b 560/10000",
      "forge experiment funnel visit:10000,cart:1200,checkout:400,paid:210",
      "forge experiment utm links.txt --json",
    ],
  },
  decide: "append-only decision log — D-#### ADR-lite entries in .forge/decisions.md",
  know: {
    summary:
      "route any fact to its storage home (decision / ledger / recall / …) — total, never dropped; a checkable policy can be compiled into a commit check",
    usage:
      'forge know "<fact>" [--dry-run] [--json] | forge know --enforce "<rule>" [--warn] [--json] | forge know --rules [--json] | forge know --check [--json] | forge know --remove <id> [--json]',
    flags: [
      { flag: "--dry-run", desc: "show where the fact would go without writing it" },
      {
        flag: "--force",
        desc: "store it even when Jev's semantic layer (forge memory) judges it a one-off or a duplicate",
      },
      {
        flag: '--enforce "<rule>"',
        desc: 'compile a policy into a check `forge precommit` runs on every commit: a banned import ("never import moment"), a construct ("no console.log in src", "avoid default exports"), a quoted literal, or another package manager\'s lockfile ("use pnpm, not npm"); anything else is refused and stays memory',
      },
      { flag: "--warn", desc: "with --enforce: a violation warns instead of refusing the commit" },
      { flag: "--rules", desc: "list the enforced rules (.forge/rules.json)" },
      { flag: "--check", desc: "check the working changes against the enforced rules now" },
      { flag: "--remove <id>", desc: "drop an enforced rule" },
      { flag: "--json", desc: "machine-readable result" },
    ],
    examples: [
      'forge know "we picked Postgres over Mongo for transactions"',
      'forge know --enforce "never import moment"',
      'forge know --enforce "use pnpm, not npm"',
      "forge know --check",
    ],
  },
  diagnose: {
    summary:
      "doom-loop check — record a failure; the same signature three times mints a diagnosis and an escalation",
    usage:
      'forge diagnose "<error text>" [--file <path>] [--symbol <name>] [--task "<task>"] [--json]',
    strict: true,
    flags: [
      {
        flag: '"<error text>"',
        desc: "the failure as it was printed; numbers, paths and hex ids are normalised away before the signature is taken",
      },
      { flag: "--file <path>", desc: "the file the failure points at, part of the signature" },
      { flag: "--symbol <name>", desc: "the symbol the failure points at, part of the signature" },
      {
        flag: '--task "<task>"',
        desc: "the task this failure came from, the same text `forge route` was given; when a routing decision for it is on record, the escalation names that decision's tier",
      },
      {
        flag: "--json",
        desc: "machine-readable result: signature, count, thrash, and the escalation when there is one",
      },
    ],
    exit: [
      "0  the failure was recorded, whether or not it crossed the thrash threshold; stopping the retry loop is the agent's move",
      "1  no error text given, or a usage error",
    ],
    examples: [
      "forge diagnose \"TypeError: cannot read properties of undefined (reading 'id')\" --file src/user.js",
      'forge diagnose "$(npm test 2>&1 | tail -5)" --task "fix the flaky date test" --json',
    ],
  },
  imagine: {
    summary:
      "consequence simulation — predicted breaks and the smallest test suite for a task, optionally run in an isolated checkout",
    usage: 'forge imagine "<task>" [--run [--sandbox auto|required|off] [--allow-dirty]] [--json]',
    strict: true,
    flags: [
      {
        flag: '"<task>"',
        desc: "what you are about to change. Name the symbol (`pushCloud`) or file (`src/cloud_client.js`) it touches: a task that names neither has no targets, and nothing is predicted",
      },
      {
        flag: "--run",
        desc: "also run the selected tests in a detached git worktree of HEAD and report what they measured",
      },
      {
        flag: "--sandbox <auto|required|off>",
        values: ["auto", "required", "off"],
        requires: "--run",
        desc: "process confinement of the run: auto uses an installed sandbox runtime (srt) when present, required refuses to run without one, off never uses it (default auto)",
      },
      {
        flag: "--allow-dirty",
        requires: "--run",
        desc: "run even with uncommitted changes; the run still measures HEAD, so those changes are not in it",
      },
      {
        flag: "--json",
        desc: "machine-readable prediction; with --run it also carries dryRun with the measured counts and the isolation that applied",
      },
    ],
    exit: [
      "0  a prediction was made (including none, when the task names no known symbol or file); with --run, the suite ran and produced a verdict, passing or failing",
      "1  with --run: a dirty working tree without --allow-dirty, --sandbox required with no runtime, or a run that produced no verdict; or a usage error",
    ],
    examples: [
      'forge imagine "add a retry to pushCloud"',
      'forge imagine "rename parseConfig in src/config.js" --run',
      'forge imagine "change verifyHandshake" --run --sandbox required --json',
    ],
  },
  lean: {
    summary:
      "scope-minimality check — measure the working diff's footprint against what the task asked for",
    usage: 'forge lean "<task>" [--json]',
    strict: true,
    flags: [
      {
        flag: '"<task>"',
        desc: "the task as it was given; abstractions the diff adds that the task does not mention are reported as unrequested",
      },
      { flag: "--json", desc: "machine-readable footprint and warnings" },
    ],
    exit: [
      "0  the footprint was measured; warnings are advice and never fail the command",
      "1  no task given, or a usage error",
    ],
    examples: [
      'forge lean "fix the off-by-one in paginate"',
      'forge lean "add a --top flag" --json',
    ],
  },
  uicheck: {
    summary:
      "deterministic UI checks — contrast <fg> <bg> · fingerprint <file...> · design <file...> · visual <file-or-url> · interact <file-or-url> · scroll <file-or-url> · journey <file-or-url>",
    usage:
      "forge uicheck contrast <fg> <bg> [--large] [--json] | fingerprint <file...> [--theme <file>]... [--mint] [--json] | design <file...> [--theme <file>]... [--taste <name>] [--json] | visual <file-or-url> [--taste <name>] [--remote] [--json] | interact <file-or-url> [--record] [--enforce] [--remote] [--json] | scroll <file-or-url> [--at 0,25,50,75,100] [--widths 1280,390] [--remote] [--json] | journey <file-or-url> --spec <file> [--remote | --webmcp-preview] [--json]",
    strict: true,
    subcommands: ["contrast", "fingerprint", "design", "visual", "interact", "scroll", "journey"],
    defaultSub: "contrast",
    flags: [
      {
        flag: "--large",
        for: ["contrast"],
        desc: "grade against the large-text / UI-component bar (AA 3:1) instead of normal text (AA 4.5:1)",
      },
      {
        flag: "--theme <file>",
        for: ["fingerprint", "design"],
        multiple: true,
        desc: "the Tailwind theme source — a v4 @theme stylesheet or a tailwind.config — that resolves token utilities (rounded-card, shadow-lift, bg-brand); repeatable; replaces auto-discovery; a named file that does not exist is an error",
      },
      {
        flag: "--taste <name>",
        for: ["design", "visual"],
        desc: "gate thresholds and checks from a taste profile (default: the style pinned by a forge-taste DESIGN.md)",
      },
      {
        flag: "--mint",
        for: ["fingerprint"],
        desc: "store the vector as the project's design claim, the gate's reference point (refused when the vector is empty)",
      },
      {
        flag: "--remote",
        for: ["visual", "interact", "scroll", "journey"],
        desc: "allow a non-loopback URL. Without it only files and localhost are opened, because fetching an arbitrary URL can leak data",
      },
      { flag: "--spec <file>", for: ["journey"], desc: "keyboard and role checkpoints (JSON)" },
      { flag: "--webmcp-preview", for: ["journey"], desc: "Chrome WebMCP experiment, local only" },
      {
        flag: "--at <list>",
        for: ["scroll"],
        desc: "scroll checkpoints as percentages of the page's scroll range (default 0,25,50,75,100)",
      },
      {
        flag: "--widths <list>",
        for: ["scroll"],
        desc: "viewport widths in pixels (default 1280,390: desktop and phone)",
      },
      {
        flag: "--record",
        for: ["interact"],
        desc: "record the verdict as behavioural evidence for the completion gate",
      },
      {
        flag: "--enforce",
        for: ["interact"],
        desc: "make a failing interaction check exit 1 (also FORGE_ENFORCE=1); without it interact is advisory",
      },
      {
        flag: "--json",
        desc: "machine-readable result (contrast: ratio, level and the composited hexes compared; fingerprint: the feature vector; design and visual: verdict pass | fail | insufficient-signal; interact: the checks)",
      },
    ],
    env: [
      "FORGE_ENFORCE=1      interact: a failing check exits 1, as with --enforce",
      "FORGE_PLAYWRIGHT     visual/interact/scroll/journey: path to an existing playwright-core install",
    ],
    exit: [
      "0  the check passed; visual, interact or scroll found no browser runtime (skipped, reported as such); interact failed without --enforce; scroll found only warnings",
      "1  contrast below AA; design or visual verdict fail or insufficient-signal; --mint refused; interact failed with --enforce; scroll found sideways overflow on a phone; journey failed or incomplete; a named --theme file missing; or a usage error",
    ],
    examples: [
      'forge uicheck contrast "#777" "#fff"',
      'forge uicheck contrast "oklch(0.55 0.1 250)" "#fff" --large --json',
      "forge uicheck design src/components/Card.tsx",
      "forge uicheck design src/components/*.tsx --theme src/app/globals.css",
      "forge uicheck interact http://localhost:3000 --enforce",
    ],
  },
  dash: {
    summary:
      "open a local project dashboard to inspect runs, check agent setup and review project memory",
    usage: "forge dash [--port <n>] [--url] [--json]",
    strict: true,
    flags: [
      {
        flag: "--port <n>",
        int: { min: 0, max: 65535 },
        desc: "listen on this port of 127.0.0.1 (default 4242); 0 picks any free port",
      },
      { flag: "--url", desc: "print a new one-time link to your dashboard on --port, then exit" },
      { flag: "--json", desc: "one JSON line for scripts once listening; never the write token" },
    ],
    exit: [
      "0  stopped with Ctrl+C or SIGTERM after serving; the server closes before the process exits; with --url, the link was printed",
      "1  the port is in use or not allowed; with --url, no dashboard of yours runs on that port or its launch file is not private; or a usage error",
    ],
    examples: ["forge dash", "forge dash --port 0 --json", "forge dash --url --port 4242"],
  },
  report: {
    summary:
      "emit a static, self-contained HTML snapshot of .forge/ — opens offline, no server, no script",
    usage: "forge report [--out <path> [--force]] [--json]",
    strict: true,
    flags: [
      {
        flag: "--out <path>",
        desc: "write here instead of .forge/report.html. The directory must exist, and a file that is not a ForgeKit report is not overwritten",
      },
      {
        flag: "--force",
        requires: "--out",
        desc: "overwrite the --out file even though it is not a ForgeKit report",
      },
      { flag: "--json", desc: "machine-readable result: {path, bytes}, or {error} when refused" },
    ],
    exit: [
      "0  the report was written",
      "1  --out names a directory, a missing directory, or a file that is not a ForgeKit report (without --force); or a usage error",
    ],
    examples: [
      "forge report",
      "forge report --out ~/Desktop/forge-report.html",
      "forge report --json",
    ],
  },
  recap: {
    summary:
      "a month of agent work counted from records on disk — spend, sessions, commits, verify verdicts, harness runs and trip wires, sprint grades, lessons, ledger claims, guides — each vs the window before (n/a when that window has no record); empty sources left out and listed; writes nothing but --out",
    usage:
      "forge recap [--month <YYYY-MM|this>] [--since <date> [--until <date>]] [--out <file.md>] [--json]",
    strict: true,
    flags: [
      {
        flag: "--month <YYYY-MM|this>",
        desc: "calendar month, local time (default: last full month); `this` = month-to-date vs the same days of last month",
      },
      {
        flag: "--since <date>",
        desc: "custom window start: YYYY-MM-DD or ISO date-time; compared with the same length just before",
      },
      {
        flag: "--until <date>",
        requires: "--since",
        desc: "custom window end (default now); a YYYY-MM-DD includes that day",
      },
      {
        flag: "--out <file.md>",
        desc: "also write the Markdown page; replaces an existing file only if it is a recap",
      },
      { flag: "--json", desc: "machine-readable {window, previous, metrics, sources}" },
    ],
    exit: [
      "0  the recap was printed",
      "1  a usage error: unknown flag, bad window, or an --out file that is not a recap",
    ],
    examples: [
      "forge recap",
      "forge recap --month 2026-10 --out recap-2026-10.md",
      "forge recap --month this --json",
      "forge recap --since 2026-10-05 --until 2026-10-20",
    ],
  },
  brand: "print the active brand token map",
  docs: {
    summary:
      "docs↔code drift — check (registry reconcile) / render (regenerate machine-owned tables + diagrams) / sync (diff-driven stale-docs sweep) / impact (reusable doc-reference graph: which docs mention what THIS diff changed)",
    usage:
      "forge docs [check | render | sync | impact] [--check] [--since <ref> | --staged] [--strict] [--json]",
    flags: [
      {
        flag: "--since <ref>",
        desc: "impact: diff against this git ref (default: session baseline, then HEAD)",
      },
      {
        flag: "--staged",
        desc: "impact/sync: diff the staged index instead of the working tree",
      },
      {
        flag: "--min-confidence <n>",
        desc: "impact: drop reference hits below this confidence (0..1)",
      },
      {
        flag: "--strict",
        desc: "exit non-zero when stale/impacted docs are found (for CI; advisory otherwise)",
      },
      {
        flag: "--check",
        desc: "render: report stale generated blocks without writing (exit 1 on strict drift)",
      },
    ],
    examples: [
      "forge docs check",
      "forge docs render",
      "forge docs sync",
      "forge docs impact",
      "forge docs impact --since main",
    ],
  },
  hikmah: {
    summary: "bind a local Hikmah kernel ledger and recall its verified public lessons",
    usage:
      "forge hikmah on --binary <absolute-path> --store <absolute-path> | recall <query> | status | off",
  },
  prompts: {
    summary: "choose a workspace development profile or show a portable prompt and specialist role",
    usage:
      "forge prompts list | use engineering|quran|off | status | show <master|pain-id|role-id> [--profile engineering|quran]",
    examples: ["forge prompts use engineering", "forge prompts show master --profile quran"],
  },
  integrations: {
    summary:
      "choose project integrations, register custom packages and connect hosted or self-managed MCP endpoints",
    usage:
      'forge integrations list [--json] | select [id] | connect <id> [--url URL] [--token-env NAME] | local <id> --binary PATH [--arg ARG] | register <descriptor.json> | unregister <id> | find "<task>" | install <id> | auto on <id>... | auto off|status | add <id> [--yes] | remove <id>',
    examples: [
      'forge integrations find "test a browser checkout flow"',
      "forge integrations install playwright",
      "forge integrations auto status",
    ],
  },
};

// Groups order the --help surface from the stable reliability loop down to experiments.
// "Labs" is the audit's P1-01 signal: those commands are experimental, not part of the
// core loop — grouped here so new users see the load-bearing beams first (nothing is
// removed; the full surface still ships). A command leaves Labs when it meets the
// production bar in docs/CLI-CONTRACTS.md: a strict, complete help entry with documented
// exit statuses, a versioned --json contract checked in CI (src/contracts.js), and tests
// of its failure cases.
export const GROUPS = {
  Core: [
    "init",
    "sync",
    "doctor",
    "tools",
    "catalog",
    "docs",
    "update",
    "config",
    "dash",
    "report",
    "recap",
  ],
  Substrate: [
    "substrate",
    "preflight",
    "evidence",
    "team",
    "develop",
    "sources",
    "impact",
    "scope",
    "context",
    "route",
    "orchestration",
    "harness",
    "steer",
    "sprint",
    "guides",
    "research",
    "crawl",
    "squeeze",
    "advisor",
    "verify",
    "certify",
    "demo",
    "precommit",
    "test-select",
    "ship",
    "imagine",
    "lean",
    "anchor",
    "diagnose",
    "collide",
  ],
  Memory: [
    "hikmah",
    "cortex",
    "memory",
    "recall",
    "remember",
    "brain",
    "ledger",
    "claim",
    "handoff",
    "choose",
    "experiment",
    "decide",
    "know",
    "deja",
    "reuse",
  ],
  Quality: [
    "scan",
    "vuln-rank",
    "vet",
    "skill-audit",
    "skills",
    "spec",
    "harden",
    "radar",
    "hooks",
    "uicheck",
    "rank",
    "mail-audit",
  ],
  Config: [
    "prompts",
    "discover",
    "brand",
    "atlas",
    "stack",
    "integrations",
    "cost",
    "cache",
    "budget",
    "models",
    "taste",
  ],
  Sync: ["cloud", "relay"],
  // Every Labs command met the production bar on 2026-11-27. A new experimental command
  // goes back into a "Labs (experimental)" group here until it meets the bar too.
  // These bring Anthropic's November 2026 Claude features into forgekit.
  "Labs (experimental)": [
    "codemode",
    "sheet",
    "data",
    "board",
    "meeting",
    "humanize",
    "batch",
    "loop",
    "appstore",
    "method",
    "sdlc",
    "aios",
    "vault",
    "standup",
    "brief",
    "gantt",
    "discover-audit",
    "peer",
    "release-check",
    "skill",
    "gemini",
    "quota",
    "md",
  ],
};

/**
 * What bare `forge --help` shows a new user: the eight commands of the everyday loop (set up,
 * remember, check impact, verify, guard installs and commits), each with a plain one-line why
 * instead of its full summary. `forge --help --all` prints every group above. Two reviews of
 * 1.20.0 found 61 commands on one screen too many to find a first step in; this list is that
 * first step, and nothing outside it is removed or hidden.
 * @type {{name: string, why: string}[]}
 */
export const START_HERE = [
  { name: "init", why: "set up ForgeKit for the coding agents this repo uses" },
  { name: "doctor", why: "check that hooks, providers and MCP wiring work (--fix repairs)" },
  { name: "sync", why: "rewrite every agent's config after you edit the shared rules" },
  { name: "remember", why: "save a fact for every agent (run sync to deliver it)" },
  { name: "impact", why: "list the files an edit to a symbol will probably touch" },
  { name: "verify", why: "run the repo's test suites and report what passed verification" },
  { name: "precommit", why: "stop a commit that leaks a secret or changes code without docs" },
  { name: "vet", why: "check a package is real and not known malicious before installing" },
];

/** Commands that exist but are deliberately not advertised in --help or docs tables. */
export const HIDDEN_COMMANDS = ["cortex-mcp"];

/**
 * The one-line summary for a command — works for both string and object entries.
 * The single value-reader of COMMANDS (printHelp) goes through here so the table can
 * hold either shape. Unknown name → "".
 * @param {string} name
 * @returns {string}
 */
export function commandSummary(name) {
  const e = COMMANDS[name];
  if (!e) return "";
  return typeof e === "string" ? e : (e.summary ?? "");
}

/**
 * Normalized per-command help — always the full shape regardless of how the entry was
 * authored. A string entry yields its summary with empty usage/flags/examples/env.
 * @param {string} name
 * @returns {{summary:string, usage:string, flags:FlagEntry[], examples:string[], env:string[],
 *   exit:string[], strict:boolean, subcommands:string[], defaultSub:string|null}|null}
 *   null for an unknown command
 */
export function commandHelp(name) {
  const e = COMMANDS[name];
  if (!e) return null;
  if (typeof e === "string")
    return {
      summary: e,
      usage: "",
      flags: [],
      examples: [],
      env: [],
      exit: [],
      strict: false,
      subcommands: [],
      defaultSub: null,
    };
  return {
    summary: e.summary ?? "",
    usage: e.usage ?? "",
    flags: Array.isArray(e.flags) ? e.flags : [],
    examples: Array.isArray(e.examples) ? e.examples : [],
    env: Array.isArray(e.env) ? e.env : [],
    // A strict command has every flag it reads listed above, so src/cli/args.js refuses any
    // other; `exit` documents its exit statuses; `subcommands` and `defaultSub` let a flag
    // name the forms it applies to (`for`).
    exit: Array.isArray(e.exit) ? e.exit : [],
    strict: e.strict === true,
    subcommands: Array.isArray(e.subcommands) ? e.subcommands : [],
    defaultSub: e.defaultSub ?? null,
  };
}

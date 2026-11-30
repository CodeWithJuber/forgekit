# Spec: plan review gate (wave 11)

## Requirements

### Plan model and checks: `src/plan_review.js` (pure, no I/O, no clock)

- **FR-001** `parsePlan(markdown)` returns `{ steps: [{ n, text, files, depth }], hash }`.
  - **Steps:** numbered lines (`1.`, `1)`), bullets (`-`, `*`) and `###` headings become
    steps, in order. `files` holds path-like tokens and backticked paths found in the step.
  - **Hash:** the SHA-256 of the text with trailing whitespace trimmed, so the same plan hashes
    the same.
  - **Input:** non-string or empty input gives `{ steps: [], hash }` and never throws. Input
    over 256 KB is cut at that size (exported `PLAN_MAX_BYTES`) and the result says so.
- **FR-002** `classifyStep(step)` returns `{ risk, consequence, reversibility, minimum, external,
  untrusted, sensitive, needsApproval, reasons, unclassified }`.
  - **risk:** one of the harness risk classes (read, write-local, execute, write-external,
    spend, communicate, delete), picked from exported, frozen, hand-set word lists:
    - send/email/post/publish/notify → communicate or write-external;
    - pay/buy/charge/purchase/invoice → spend;
    - delete/drop/remove/truncate/wipe → delete;
    - deploy/push/release/migrate production → write-external;
    - run/install/execute → execute;
    - edit/create/write/rename → write-local;
    - read/inspect/search/list → read.
  - **consequence and reversibility:** derived from the risk class and modifier words
    ("production", "all", "customer", "--force", "irreversible", "backup", "draft", "dry run").
  - **minimum:** `minimumOversight` from `src/method_ux.js`.
  - **Flags:** `external` for an effect off the machine; `untrusted` when the step reads a web
    page, email, issue or tool output; `sensitive` when it touches secrets, credentials, `.env`,
    customer or payment data.
  - **needsApproval:** the minimum is approve-before-commit or stricter, or the Rule of Two
    holds (untrusted + sensitive + external).
  - **No signal:** a step with no matching word is `unclassified: true` with `risk: null`, never
    guessed. `reasons` names the words that decided.
- **FR-003** `reviewPlan(markdown)` returns `{ hash, steps: [{ ...step, ...classification }],
  risky, ruleOfTwo, unclassified, summary }`. Risky means `needsApproval`. `ruleOfTwo` is true
  when the plan as a whole has an untrusted read, a sensitive touch and an external effect.
- **FR-004** `renderCard(review, { maxLines = 40 })` returns compact Markdown for a chat:
  - a header with the short hash, the step count and the risky count;
  - risky steps first, as a table: step, action, cell, why (reasons);
  - a Rule of Two warning when it holds;
  - the unclassified steps by number;
  - a "Not checked" line: whether the plan is correct, steps the word lists could not place, and
    effects outside the listed steps;
  - the reply line: `approve`, `approve: <notes>`, or describe the change.

  It never repeats more of the plan than the risky steps, and stays within `maxLines` by
  summarizing the rest.

### The gate: `src/plan_gate.js` (decisions; the record store is the I/O edge)

- **FR-005** Claude Code `PermissionRequest` with `tool_name: "ExitPlanMode"`:
  `planGateDecision({ event, policy, records, now })` returns either an allow decision
  (`behavior: "allow"`, `updatedInput` = the event's `tool_input` unchanged) or a deny
  (`behavior: "deny"`, `message` = the card).
  - **Allow** when a fresh approval record matches this session id and the plan hash. The record
    is consumed.
  - **Deny** otherwise, under policy `always`, or under `risky` (the default) when the plan has a
    step that needs approval.
  - **No decision** under `risky` with no risky step, under `off`, and under `native` (see
    below), so Claude Code shows its own dialog.
  - The plan text comes from `tool_input.plan`, else from the file at `tool_input.planFilePath`
    (absolute, `.md`, a regular file of at most `PLAN_MAX_BYTES`).
  - Errors give "no decision", never a hang.
- **FR-006** Prompt reply (`UserPromptSubmit`):
  - **Reply forms:** a prompt that is exactly `approve`, or starts with `approve:` (any case,
    trimmed), while a plan review is pending for this session.
  - **On approve:** an approval record `{ session, hash, notes, at, by: "prompt" }` is written,
    and the hook adds context telling the agent that the plan with that hash was approved, that
    it should call `ExitPlanMode` again with the plan unchanged, and what the notes say.
  - **Any other prompt** passes unchanged and the pending review stays open; the agent revises,
    which gives a new hash.
  - **Records:** the pending review itself (hash, card, at) is recorded when the deny is sent.
- **FR-007** Records and safety:
  - **Storage:** records live in the private harness workspace (`privateWorkspaceFile`, mode
    0600 files in a 0700 folder).
  - **Lifetime:** approvals expire after `FORGE_PLAN_APPROVAL_MINUTES` (default 30, at most
    1440) and are used once.
  - **The agent never approves:**
    - `forge harness plan approve` refuses to run when it detects an agent session (the
      `CLAUDECODE` env var, or the hook env forgekit sets), with the fix "reply `approve` in the
      chat";
    - tool output never reaches the prompt path.
  - **Mismatch:** an approval for another hash or session never allows.
- **FR-008** Policy comes from `FORGE_PLAN_REVIEW` (`off`, `risky` (default), `always`,
  `native`), or the same key in `.forge/config.json`.
  - `native` writes the pending review and shows the card as additional context, but never
    decides, so Claude Code's own dialog (with its clear-context choice) stays in charge.

### Commands, metrics, surfaces

- **FR-009** `forge harness plan check <file> [--json]` reviews any Markdown plan file. Exit
  codes:
  - 0: no step needs approval;
  - 2: at least one does;
  - 1: unreadable file.
- **FR-010** `forge harness plan status [--json]` lists pending and recent reviews: short hash,
  age, risky count, decision. `forge harness plan approve|reject <hash> [--notes "..."]` records
  a decision from a terminal (refused inside an agent session, FR-007).
- **FR-011** `forge harness ux` gains plan metrics, each as `{ num, den, value }`:
  - plans reviewed;
  - plan acceptance (approved with no revision ÷ plans decided);
  - revisions before approval (mean);
  - overrides (rejected ÷ decided);
  - median time from card to decision.
- **FR-012** `forge dash` gains a plan view (read-only list plus approve/reject buttons). It
  uses the existing write token and loopback guards; there is no new server.
- **FR-013** Codex: the Stop hook reads the turn's latest `<proposed_plan>` block and applies
  the same decision, answering `{"decision":"block","reason": card}`. It honours
  `stop_hook_active` so it never loops.
- **FR-014** Hook manifests: `hooks/hooks.json` gains a `PermissionRequest` entry with matcher
  `ExitPlanMode`. `src/hosts.js` lists the event for Claude Code. The plugin validates
  (`claude plugin validate .`).

## Design

- **Pure core, thin edges.** `plan_review.js` is pure and fully unit-tested on fixture plans.
  `plan_gate.js` takes plain data (event, records, now), and the hook entry and CLI give it
  real files and the clock. This mirrors `method_ux.js` and `harness_ux.js`.
- **Reuse:**
  - `minimumOversight` and `HARD_CATEGORIES` from `method_ux.js`;
  - the risk class names from `harness_policy.js`;
  - `privateWorkspaceFile` and `redactSecrets` for records and notes;
  - the dash write-token guard;
  - `harness_ux.js` for metrics.
- **The handshake, not a wait:** deny once with the card, record on the person's reply, allow
  once on the matching hash. No hook ever waits for a person, so there is nothing to time out
  or orphan.

## Areas of concern

- **The word lists are a heuristic.** They say what they matched, and never call an unmatched
  step safe. The card's "Not checked" line is printed every time.
- **Allowing `ExitPlanMode` skips Claude Code's own dialog.** `native` mode keeps that dialog
  for people who want it.
- **Codex hooks are experimental upstream.** The Codex path follows forgekit's existing Codex
  hook wiring and is covered by fixtures, not a live Codex run.
- **Wording of approval replies.** Only `approve` and `approve:` count, so ordinary chat can
  never approve by accident.

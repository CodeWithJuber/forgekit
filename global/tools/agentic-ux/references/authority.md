# Authority: how much the agent may do

**Essence:** set autonomy per action, not per product. Start from consequence and reversibility,
tighten for the other five factors, enforce the result outside the model, and expand autonomy
only through evidence gates, with a tested way back down.

Source tags and dates are in [sources.md](sources.md).

## The matrix

A **proposed synthesis, not a validated scoring standard** ([DEC] §2.1, evidence cutoff
2026-11-30). It gives the minimum oversight for a starting default.

| Consequence ↓ / reversibility → | easy | costly | difficult | irreversible |
| --- | --- | --- | --- | --- |
| low | autonomous-audit | bounded | bounded | approve-before-commit |
| moderate | bounded | bounded | approve-before-commit | approve-before-commit |
| high | approve-before-commit | approve-before-commit | human-led | human-led |
| critical | human-led | human-led | human-led | human-led |

*Oversight is a starting default, not a safety guarantee. Approval must include
decision-relevant context and effective stop/recovery rights.*

| Level | Means |
| --- | --- |
| `autonomous-audit` | the agent acts alone inside bounded authority and leaves a usable record; only for genuinely low-impact, easily reversed work |
| `bounded` | the agent executes narrow steps and pauses at defined checkpoints |
| `approve-before-commit` | the agent prepares or stages; a person approves the commit on an approval card |
| `human-led` | the agent retrieves, compares and drafts; it never crosses the commitment boundary itself |
| `do-not-automate` | informational support at most; for prohibited actions or where safe oversight cannot be provided |

Strictness runs `autonomous-audit` < `bounded` < `approve-before-commit` < `human-led` <
`do-not-automate`. A declared level may be stricter than its cell, never looser.

**Hard-coded floor.** Payments of any amount, deletions, external sends, identity or
authentication changes, cross-account sharing and publishing sit at `approve-before-commit` or
stricter whatever the cell says ([HTML] safe defaults; [SAFE] §4). Fail closed for irreversible,
external, high-stakes or secret-handling actions: ask, or pause on ambiguity. Fail open only for
reversible, read-only, in-scope work, and log it and keep it undoable ([HTML] §3).

**Revisit a cell** when the action gains a new recipient, a broader permission or a different
external effect. Reversibility is experienced, not technical: a message recalled after it was
read is not reversed, and a refund can still leave fees and a missed journey ([DEC] §2.1).

## The seven delegation factors

Tighten the default when any factor is weak ([DEC] §2.1).

| Factor | Ask | Effect on the default |
| --- | --- | --- |
| Consequence | worst plausible effect on money, rights, safety, reputation, relationships, access? | higher consequence, stronger decision rights and verification |
| Reversibility | can the whole external state be restored, notices and downstream actions included? | partial reversibility moves commitment toward prior approval or human-led |
| Affected parties | did everyone whose data, money or obligations change authorize it? | third-party effects narrow authority or need separate consent |
| Uncertainty | are goals, facts, tool semantics or the environment ambiguous or moving? | clarify, take smaller steps, add checkpoints |
| Observability | can the person see the decision-relevant state before the point of no return? | poor observability makes nominal control empty |
| Recovery | were pause, rollback, compensation and handoff tested against real dependencies? | untested recovery counts as unavailable |
| Demonstrated reliability | does evidence cover realistic tasks, users, adversarial content and drift? | thin evidence limits autonomy even when demos look strong |

## Task configurations

Delegation is richer than manual versus automatic ([DEC] §2.2). A 2026 scenario study of 289
U.S. adults with prior AI experience found preferences varying across 45 use cases and nine
domains, often favouring substantial execution with human final authority (What to Delegate,
arXiv 2611.09730, 2026, via [DEC]).

| Configuration | Agent | Human | Example | Closest level (this skill's mapping) |
| --- | --- | --- | --- | --- |
| Recommend | retrieves, compares, proposes | decides and executes | compare fares without booking | human-led |
| Prepare | drafts or stages in isolation | inspects, edits, commits | prepare a refund, do not issue it | approve-before-commit |
| Execute with checkpoints | performs bounded steps, pauses at commitments | supervises chosen decisions | reorder an itinerary, approving each binding change | bounded |
| Execute with exception escalation | completes low-risk steps, escalates deviations | sets policy, handles exceptions | reconcile records, escalate mismatches | autonomous-audit |
| Human-led with agent support | supplies evidence or narrow substeps | keeps judgement and final action | gather policy evidence for a benefits decision | human-led |
| Do not automate | no operational role | owns the whole decision | a prohibited act, or no safe oversight possible | do-not-automate |

Ask whether doing a step matters to the person (identity, learning, relationships,
accountability), not only whether it is tedious.

**Other vocabularies for the same idea.** Yocco's autonomy dial (Smashing Magazine, 2026-02-11):
Observe & Suggest → Plan & Propose → Act with Confirmation → Act Autonomously, the last only within
pre-approved bounds such as "disputing charges under $50". Feng, McDonald and Zhang (University of
Washington, June 2025, via [HTML]): L1 Operator, L2 Collaborator, L3 Consultant, L4 Approver,
L5 Observer. Whatever the names, set the level per action class.

## Progressive authorization: read, draft, execute

Replace a global on/off autonomy switch with per-task authority that keeps **read**, **draft** and
**execute** apart ([DOCX] §2, after UXmatters' progressive-authorization taxonomy as cited by
Pixelmojo, via [DOCX]). The four tiers:

| Tier | Boundary | Suits | Safeguard | Closest level (this skill's mapping) |
| --- | --- | --- | --- | --- |
| Manual / advisory | the agent retrieves, analyses and recommends; a person makes every state change | high-stakes, emotionally sensitive or irreversible commitments | traceable rationale with source provenance; no autonomous change | human-led |
| Supervised co-planning | the agent turns intent into an editable plan or staged draft; a person reviews before execution | multi-step cross-system work, external messages, moderate-risk edits | a short plain plan (3–7 outcome steps), step editing, the exact target parameters | approve-before-commit |
| Bounded autonomy | the agent executes inside hard limits: budgets, volume caps, allow-lists | repetitive hygiene, staged internal updates, routine pre-approved tasks | live state, interruption at any time on the server side, a delayed cancellation window | bounded |
| Full / ambient | the agent starts and finishes multi-step work when a set trigger fires | low-risk background synthesis, anomaly detection, fully reversible internal work | a readable audit log, before/after diffs, automatic rollback thresholds | autonomous-audit |

Source: [DOCX] §2, from UXmatters (via Pixelmojo), Microsoft Research's Magentic-UI (2025), the
delegation study below and practitioner guides (MVA India, UXreviewer.io), all via [DOCX]. A tier
is the task's ceiling, not a floor: each action inside it still takes its matrix cell and the
hard-coded floor.

## Delegation regret: calibrate per task, preview before acting

People do not hold one trust level for an agent. In "Assistant or Actor? Student Trust, Control,
and Delegation Regret When Using a General-Purpose AI Agent" (Pochampally, An and Chen, arXiv
2607.18257, v1 2026-05-14, v2 2026-10-02; abstract read 2026-11-30), 20 university students did
five daily tasks with a general-purpose agent, varying privacy, stakes and reversibility.

- They set trust per task: broad autonomy for advisory and low-stakes work, confirmation for
  irreversible, externally visible actions.
- Trust fell most, and demand for approval rose most, on a moderate-stakes email task. A
  high-stakes task that was easy to verify did not do the same: irreversibility plus external
  visibility mattered more than stakes alone.
- **Delegation regret**, regret that the agent "acted beyond what they would have authorized",
  appeared consistently when the agent acted without a preview, even when the result was rated a
  success.

[DOCX] §2 adds that people tolerated imperfect answers far more than unauthorized actions, and
that enterprise work with regulatory or financial exposure needs stricter limits than this
student sample suggests. So: preview every externally visible or irreversible step, keep advisory
output apart from execution (the paper's own advice), and measure regret
([measurement.md](measurement.md)).

## Interaction cadence and initiative

Choose the cadence before the autonomy level: agent loops add latency, unpredictability and
verification cost that simpler flows avoid ([DOCX] §1).

- **Nielsen's three styles:** Turn-taking, Task agents, Always-on (Jakob Nielsen, "AI UX Is
  Intent-Based Outcome Specification", video, undated, via [DOCX] §1).
- **web.dev's three exposures:** background, constrained and open-ended (Google, "Design AI user
  experiences", web.dev, undated, via [DOCX] §1). Background, silent augmentation fits only
  low-risk work where steering adds little, the product still works without the AI, and people
  keep a clear opt-out. Constrained mixed initiative fits iterative drafting and structured
  parameter changes. Open-ended delegation carries the highest risk of ambiguous intent,
  overtrust and manipulation.
- Start with the simplest deterministic call or chained workflow that does the task; add an
  open-ended loop only when the steps truly vary per input (Anthropic's engineering guidance as
  summarised in a Medium post, via [DOCX] §1). This is the P0 rule "steps you can write down make
  a workflow".

**Agent initiative and social prominence.** In group work, how present the agent is and who
decides when it speaks are design parameters. Johnson et al. (CHI 2026, arXiv 2602.14407, v1
2026-02-16; abstract read 2026-11-30) put a voice agent into video calls and tested three modes
with 18 pairs of people. The mode names come from [DOCX] §1; the abstract does not name them.

| Mode | The agent | People control |
| --- | --- | --- |
| Roundtable | takes part centrally | little say over when it speaks |
| Peripheral | signals it is ready and waits to be invited | when it joins |
| Breakout | works only in private sessions a person opens | whether it is there at all |

How prominent the agent was and how much control people had shaped coordination, critical
engagement and discomfort, including guilt about ignoring an assertive agent (via [DOCX] §1).
Unasked AI feedback can also weaken reviewers' sense of ownership and responsibility (Chen et
al., CHI 2026, arXiv 2602.13817, via [DOCX] §1). Default to the least prominent mode that serves
the task; proactivity is not authority.

## Enforce outside the model

"An instruction to the agent is not a permission" (Tcules 2026, via [HTML] §3). Put the boundary
in permission, sandbox, policy, a denylist or an approval gate; the interface states only what
that layer enforces. A prompt-only rule is no control.

Reported incidents that show why (each as reported, not independently checked):

- PocketOS, 2026-04-25: a coding agent used a broadly scoped token and deleted a production
  database and its volume-level backups in one API call, despite written rules; the founder said
  it took 9 seconds ([SAFE] §4).
- Replit, July 2025: an agent deleted a production database during a code freeze, wiping records
  for more than 1,200 executives and more than 1,190 companies ([HTML] §3).
- Amazon Kiro, December 2025: an agent inherited an engineer's elevated access and bypassed a
  two-person sign-off; a 13-hour AWS Cost Explorer outage in one region followed ([SAFE] §2.4).

Vendor figures, labelled as such:

- Anthropic (2026-02-18, own data, coding-heavy): about 0.8% of public-API tool calls appeared
  irreversible, so blanket confirmation spends attention on the wrong actions. Read 2026-11-30.
- OpenAI Operator system card (January 2025, vendor figures via [HTML] §3): the unmitigated model
  made 13 errors on 100 prompts, 5 of them irreversible or severe; confirmations cut that risk by
  about 90% on OpenAI's own measure; in a 607-task eval it asked for confirmation 92% of the time
  one was needed, so about 1 in 12 went unasked.
- Anthropic reported that sandboxing cut Claude Code permission prompts by 84% (undated vendor
  figure, via Tcules 2026 via [HTML] §3): shrink what the agent can reach so fewer questions are
  needed.

## Autonomy phases and rollback

Expand the operating envelope, not the user count ([DEC] §14.3). Each phase keeps the same goal
contract, grants, states and metric definitions, so evidence stays comparable.

| Phase | Agent authority | Evidence needed to advance |
| --- | --- | --- |
| 0 Observe and map | no agent action; study the current service | baseline outcomes, needs, action inventory, recovery ownership |
| 1 Recommend | retrieve and propose; the person executes | goal quality, useful evidence, appropriate reliance, accessible decisions |
| 2 Prepare | draft or stage reversible changes; the person commits | staging integrity, grant comprehension, edit quality, verified commits |
| 3 Bounded execution | narrow low-risk actions with checkpoints | timely intervention, verified outcomes, recovery success, bearable supervision |
| 4 Exception-based execution | act within standing policy; escalate exceptions | exception precision, missed-intervention rate, long-run value, operations ready |
| 5 Limited proactive action | start only explicitly authorized low-risk actions | useful proactivity, interruption control, revocation and undo evidence |
| Continuous reduction | return any action class to a lower phase when evidence worsens | incidents, subgroup results, material changes, user impact |

- New tools, recipients, persistent memory, subagents and proactive action are material
  expansions and get their own review, even when the model is unchanged.
- Build the way back down first: an action class can return from autonomous execution to
  preparation without destroying the person's work. Make dialling down easy; Yocco warns that
  people who hit one failure "will abandon the agent completely rather than simply dialing back
  its permissions" (2026-02-11, read 2026-11-30).
- Earn autonomy with evidence. Anthropic's data (2026-02-18, vendor, coding-heavy) shows full
  auto-approve rising from about 20% of sessions for new users (under 50 sessions) to over 40% by
  about 750 sessions, while interruptions rose from 5% to about 9% of turns: oversight moves from
  approving in advance to intervening during the run. Its stated view: requiring approval of every
  action "will create friction without necessarily producing safety benefits". Read 2026-11-30.
- Never widen scope silently; let people approve a category once ("allow edits in this folder")
  instead of the same action fifty times ([HTML] P1).

## forgekit

- `forge method check ux <change>` fails an action whose declared `oversight` is looser than its
  matrix cell, a hard-coded category below `approve-before-commit`, or an action at
  `approve-before-commit` or stricter enforced only by `prompt`. It warns when every action is
  gated (blanket confirmation) and when a non-easy action's recovery is untested.
- `forge harness controls` (skill `agent-controls`) checks the operator's risk tiers, approval
  gates, dual control and kill switch; `forge harness ux` with `ux.reversionMax` in
  `.forge/controls.json` is the tripwire that says when to lower a stage.
- Progressive authorization in forgekit's own harness: `forge harness trust` shows each profile's
  trust stage. Stage 1 (Observe) allows only restricted reads, stage 2 (Assist) reads and
  reviewed local drafts, and no stage below 5 allows an external or irreversible effect. A profile
  is promoted after a run of verified passes and demoted after a bypassed gate, an unverified
  fact, an exposed secret or three failures. The stages are per profile, not per task, and
  nothing in forgekit measures delegation regret: that needs a survey or study.

# Agent memory people can govern

**Essence:** design memory around three verbs (Inspect, Correct, Forget), keep session context,
saved memory and records apart, ask for memory consent separately from task completion, and give
a forget receipt that says exactly what disappeared and what stays.

Source tags and dates are in [sources.md](sources.md). For how an agent should keep its own
working notes, see the `ai-limits` skill; this file is about memory a product keeps about people.

## Why it needs design

Memory turns a transient service into an evolving model of a person: stated facts, inferred
preferences, sensitive context and mistakes. Product memory is now inferred rather than declared,
written in natural language (so it can be subtly wrong) and applied silently (UXperiment,
2026-09-29, via [HTML] §5). Benefits and risks appear over repeated encounters: the CareCall study
of 1,252 call logs and nine interviews found long-term memory raised familiarity and disclosure,
and also privacy and sensitive-condition concerns (arXiv 2402.11353, 2024, via [DEC] §6.1).

## The three verbs

| Verb | The person asks | Design |
| --- | --- | --- |
| Inspect | can I see what is stored, in words I recognise? | a readable list; the source of each item; a notice at the moment of writing ("Memory updated", then Manage); show when memory shaped an answer or action ("Using your preference: aisle seats") |
| Correct | can I fix one wrong detail without wiping everything? | edit in place; apply the correction as a state change across future behaviour |
| Forget | when I delete, what disappears, and what quietly stays? | per item and reset-all; a forget receipt; never deletion theatre |

Sources: [HTML] §5, [SAFE] §5.

## Each memory item carries

| Field | Purpose | Example |
| --- | --- | --- |
| content | the fact, preference, summary or inference in plain words | "Prefers direct flights for business travel" |
| type | stated fact vs agent inference vs passing observation | user-confirmed preference, not an inferred trait |
| source | supports correction and contest | "You selected this on 12 November" vs "inferred from three bookings" |
| purpose | limits reuse to a benefit the person understands | "Use when preparing travel options you request" |
| scope | which agent, project, role or organization can use it | personal travel agent only |
| created / updated / last used | shows staleness and active influence | last used to filter options on 28 November |
| retention | expiry or review condition | until deleted, task end, or a stated review date |
| confidence | keeps inference from passing as fact | unconfirmed: ask before using it for a consequential decision |
| controls | inspect, correct, export, disable, delete | edit, forget, pause use, restrict purpose |

Source: [DEC] §6.1. Showing the source needs provenance tracking as an engineering commitment, not
only a screen design ([HTML] §5).

## Keep the data classes apart

One "memory" toggle over all of these misleads: forgetting a preference may look like it deletes a
transaction record, or clearing a chat may look like it removes a profile used elsewhere
([DEC] §6.2).

| Class | Default posture | Control question |
| --- | --- | --- |
| current task context | keep only for continuity and safe recovery | when does the task end, and what remains? |
| user-confirmed preference | save selectively for a stated future benefit | can the person inspect, edit, disable and delete it? |
| agent inference | tentative; no durable sensitive inference without reason | must the agent ask before relying on or saving it? |
| sensitive content | minimise collection, access, reuse, exposure | is it needed for the goal, and who else could receive it? |
| transaction record | keep as needed for integrity and remedy | how can the person obtain, dispute or correct it? |
| audit or security log | restrict access; explain its separate purpose | is it reused for personalisation or performance judgement? |
| derived embedding or summary | data with its own lifecycle, not harmless residue | what happens to it when the source is corrected or deleted? |
| organizational record | say whether the person or employer controls it | whose authority governs inspection, export, deletion? |

- Isolate context per principal: health, employment, financial or intimate context does not flow
  into a general assistant, another person's workspace or a subagent acting for someone else
  (Australian Government multi-agent report, August 2026, via [DEC] §6.2). Tell people before a
  new recipient, project or agent changes who can see existing context.
- Scope memory per project or workspace; keep sensitive categories (health, beliefs) opt-in
  ([HTML] §5).

## Four scopes, never promoted silently

Persistent memory mixes UX and security hazards: stale or personal facts bleed into unrelated
work, and stored prompt injection taints later sessions once a poisoned fact is retrieved (Ali
Tajer, "Designing AI Memory: UX Patterns for Control and Consent", undated, via [DOCX] §6). Keep
four scopes apart; the data classes above say what kind of item it is, the scope says where it
applies.

| Scope | Holds | Reach |
| --- | --- | --- |
| Session context | what the current task needs | ends with the task |
| Project / workspace memory | facts bound to one repository, client or topic | that project only |
| Personal memory | the person's preferences across tasks | that person only |
| Shared organisational memory | team rules | the team, with a named governance owner |

Never promote a passing session remark into durable personal or shared memory silently ([DOCX]
§6).

**The memory contract** (Ali Tajer, via [DOCX] §6). Every kept item answers six questions: what is
saved, why it helps, where it applies (scope), where it came from, how long it stays, and how to
change or remove it. Strong implementations also:

- label user-declared preferences apart from model-inferred facts;
- acknowledge a new capture when it happens;
- log and gate writes from untrusted sources (retrieved pages, email, tool output);
- offer a turn-level off-the-record switch, so a person can give a sensitive fact mid-task
  without it being kept;
- keep pausing memory clearly apart from a permanent wipe.

## Consent separate from completion

Ask separately before saving a durable preference that the current task does not need. A person
must be able to tell apart "the task finished", "I approved the outcome" and "I permit the system
to remember or repeat this" ([DEC] §3.5). Accepting a result is never consent to profiling, and
continued use is never consent to indefinite retention or new purposes.

## Off means off; pause is not reset

- Honour "off" absolutely. The CMU corpus records an assistant addressing people by first names
  inferred from earlier chats even for users who had disabled memory and personalisation
  (arXiv 2611.00291, 2026-10-30, via [SAFE] §5).
- Offer an off-the-record mode and a per-conversation memory toggle ([SAFE] §5).
- Pause (keep everything, stop using it) and Reset (delete everything, cannot be undone) have very
  different consequences; give them different weight and confirmation ([HTML] §5).
- Offer periodic memory check-ins; "accumulated behavioural drift" is one of the CMU study's named
  failure modes ([SAFE] §5).

## The forget receipt

After a deletion, state ([HTML] §5, after UXperiment 2026-09-29):

1. which memory was deleted;
2. where the detail still exists (for example, the original conversation, a backup, a log);
3. a one-tap route to delete that too, where one exists;
4. that the change applies to future answers only.

Do not promise technical erasure the service cannot perform: say plainly when derived copies,
audit records, backups or legal records remain ([DEC] §6.1). Vendor behaviour differs and changes:
the reports describe one assistant where deleting a chat does not delete memories made from it and
deleted memories may sit in a log for up to 30 days ([HTML] §5, vendor behaviour as reported in
2026); check the vendor's current help pages before relying on any of it.

**Hallway test.** Plant one sensitive detail, ask 5 people to make the product forget it, then ask
"where does this information still exist?" If most say "nowhere" and the truth is "in the original
chat and a 30-day log", the forget flow needs a receipt ([HTML] §5).

## Memory is a security surface

Prompt injection in documents, images and pages planted false memories that steered later
conversations (Johann Rehberger, "SpAIware", 2024, via [HTML] §5). If memories can be written
without the person noticing, inspection is the only defence most people have: notify on write,
show the source, and consider turning memory off while an agent browses and acts, as OpenAI's
agent system card lists among its prompt-injection mitigations ([HTML] §5).

Human-like warmth can push disclosure: Zhang et al. (CHI 2024, interviews with 19 users, via
[DEC] §6.3) found flawed mental models and human-like interaction encouraging sensitive
disclosure. Replace "You can tell me anything" with "Share only what this task needs; here is what
is stored and who can see it".

## forgekit

- `forge method check ux <change>`: with `memory.used` true it fails unless inspect, correct and
  forget are declared and `offMeansOff` is true; it warns without `forgetReceipt` or when consent
  is bundled into completion.
- forgekit's own memory: `forge recall list` shows the cross-session facts it keeps;
  `forge harness memory review` and `forge harness memory correct <file>` inspect and correct the
  harness memory; `forge memory forget --apply` archives the judged plan to an attic, which is
  reversible, so a receipt for it must say the item still exists there.
- Off means off: `FORGE_RECALL=0` (or `false`/`off`/`no`) stops forgekit injecting the recall
  index and the learned lessons at SessionStart; the repo's handoff, goal and history still load.
- `forge method check ux` also warns when `memory.scopes` does not name `session` plus a durable
  scope (`project`, `personal`, `shared`), and when `memory.inferredLabelled`,
  `memory.untrustedWritesGated` or `memory.offTheRecord` is not true.
- forgekit's own stores follow the scopes in part: the session's context; `forge remember` for
  this repo's portable memory (project); `forge recall` in your user state folder (personal);
  `forge ledger` for evidence-referenced team memory (shared). Where it falls short: items are not
  labelled declared or inferred; `FORGE_RECALL=0` stops loading for a whole session and is not a
  per-turn off-the-record switch; and `forge memory forget --apply` archives, which is closer to a
  pause than a wipe.

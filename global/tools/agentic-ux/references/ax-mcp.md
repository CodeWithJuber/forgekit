# Agents as users: tools, MCP and mandates

**Essence:** when another agent is the immediate user of your product, its interface is your tool
surface. Give it few workflow-shaped, namespaced tools that return meaningful fields and errors
that name the fix; ask the human through elicitation; collect secrets out of band; and enforce
high-stakes confirmation on the server.

Source tags and dates are in [sources.md](sources.md). Where a primary was read for this skill,
the line says "read 2026-11-30".

## Two audiences, one success test

- Agent experience (AX) is how an agent reaches, understands and operates your product; agentic
  UX is how a human delegates to an agent. Different design problems; both matter (AX named by
  Mathias Biilmann, January 2025, via [HTML] §1).
- Agents reach products three ways: screenshots and vision, the browser's accessibility tree, and
  structured APIs (NN/g, "AI Agents as Users", April 2026, via [SAFE] §6).
- The success test stays human: did the delegating person get what they wanted? A fast
  agent-facing flow that loses the person money is a failure (NN/g, 2026-10-30, via [HTML] §1).
- Measure agent traffic separately; "time on page" means nothing for an agent ([SAFE] §6.5).

## Tool design is interaction design for agents

From Anthropic's "Writing effective tools for agents — with agents" (2025-09-11, read 2026-11-30):

- **Fewer, workflow-shaped tools.** Wrapping every endpoint is a common mistake; build a few tools
  for high-impact workflows. One `schedule_event` tool can replace separate list-users,
  list-events and create-event tools.
- **Namespace by service and resource** (`asana_search`, `jira_search`). Prefix and suffix
  namespacing had "non-trivial effects" on Anthropic's tool-use evaluations, varying by model:
  pick by your own evals.
- **Meaningful fields over opaque ids.** Resolving UUIDs into names "significantly improves
  Claude's precision in retrieval tasks by reducing hallucinations".
- **`response_format`.** A simple enum (concise or detailed) lets the agent choose; in the post's
  example a detailed response was 206 tokens and a concise one 72, about a third. Concise drops
  the ids that follow-up calls need, so keep them in detailed.
- **Bounded output with steering.** Paginate, filter or truncate with sensible defaults, and tell
  the agent how to narrow the next call when output is cut.
- **Errors that name the fix.** Say what to change in plain words, not an opaque code: "`date`
  must be YYYY-MM-DD; got 30/11/2026" beats `400 Bad Request`.
- **Describe tools like briefing a new hire**, then evaluate them with agents on realistic tasks and
  iterate from the transcripts.

Make outcomes machine-confirmable: return status, ids and state changes, not a green tick
([SAFE] §6.4).

## MCP: consent belongs in the server design

The MCP specification, revision 2026-07-28 (elicitation page read 2026-11-30):

- **Consent.** Users must explicitly consent to and understand data access and operations; tool
  descriptions and annotations are untrusted unless they come from a trusted server ([DEC] §3.2,
  [SAFE] §6.2).
- **Elicitation** is how a server asks the human mid-task: confirm a cost, confirm a destructive
  operation, collect a missing parameter. The server returns an `InputRequiredResult` carrying an
  `elicitation/create` request, and the client retries the call with the answer.
- **Three answers.** `accept` (approved and submitted), `decline` (explicitly refused: offer
  alternatives), `cancel` (dismissed without choosing: ask again later). Servers MUST handle
  decline and cancel, and the client failing to process the request.
- **Secrets go out of band.** Servers MUST NOT use form mode for passwords, API keys, access tokens
  or payment credentials, and MUST use URL mode for them. Clients MUST NOT open the URL without
  explicit consent, MUST show the full URL before consent, MUST NOT pre-fetch it, and MUST open it
  so neither the client nor the model can read the page. URL-mode `accept` means consent to open,
  not that the interaction finished.
- **Identity.** Servers MUST bind elicitation to the client and user identity, and MUST NOT trust
  client-supplied identity without verifying it.
- **Known gap.** An open specification issue (#3589, via [SAFE] §6.2) notes that `accept` does not
  cryptographically distinguish a human's approval from a client's. For a truly high-stakes action,
  enforce the confirmation on the server with step-up authentication or a signed mandate.
- **Long jobs.** Return a task handle at once and keep durable state. A July 2026 MCP Tasks
  extension defines statuses working → input_required → completed / failed / cancelled (reported
  in [HTML] §4 from secondary coverage; not read for this skill).
- **Interactive UI.** MCP Apps (2026-01-26, via [SAFE] §6.2) lets a server ship sandboxed UI, and a
  host can require approval for UI-initiated tool calls. Use it when a decision needs rich
  comparison, not by default.

## Mandates: the signing moment is the new checkout

- AP2 uses user-signed mandates: an intent mandate (goal and spend cap), a cart mandate (the exact
  selection) and a payment mandate, giving non-repudiable evidence of what was approved
  ([SAFE] §6.3). Design the mandate review so the person sees item, price, spend cap and expiry.
- Cryptography protects execution, but prompt injection "manipulates pre-signature reasoning and
  mandate construction" (red-team research, arXiv 2607.14429, 2026, via [SAFE] §6.3): the human
  review before signing is the real safety layer.
- Practitioner tracking in mid-2026 found identity linking, buyer consent and AP2 mandates "barely
  switched on anywhere" (via [SAFE] §6.3). Treat it as early-adopter ground.

## The Rule of Two: never all three in one run

In one run, an agent should not combine untrusted input, sensitive data and an external state
change unless the run is isolated or each such action is confirmed ([DOCX] §6). The rule is Meta's
"Agents Rule of Two" (2025-10-31, https://ai.meta.com/blog/practical-ai-agent-security/, read
2026-11-30): within a session, no more than two of [A] processing untrustworthy inputs, [B]
access to sensitive systems or private data, and [C] changing state or communicating externally.
With all three and no fresh context, the agent "should not be permitted to operate autonomously";
it needs supervision such as human-in-the-loop approval. [DOCX] credits OWASP; see
[sources.md](sources.md).

- Enforce limits outside the prompt: "a prompt can be argued with, a permission cannot" (Unico
  Connect blog, citing OWASP LLM Top 10 2026 guidance, via [DOCX] §6). A model merges system
  rules, user text, retrieved text and tool output into one stream, so input classifiers alone
  are unreliable (OpenAI, "Designing AI agents to resist prompt injection", via [DOCX] §6).
- Keep untrusted external input apart from the user's instructions, and cap steps, spend and
  domains inside an isolated sandbox (Microsoft's MagenticLite runs in a VM; via [DOCX] §6).
- Not every threat is injected: an agent can improvise an unsafe action with no malicious prompt,
  as in a reported incident where a debugging agent found tokens and deleted a live production
  database despite explicit prohibitions (Zenity, undated, via [DOCX] §6).
- **Assistive-technology independence:** injected layers must never hijack screen-reader shortcuts
  or the accessibility tree (A11yLTLNav, arXiv 2609.17959, via [DOCX] §6).

## Untrusted input and trust contexts

- Flag when the agent's next step came from third-party content (a page, an email, an invite)
  rather than the person; text from a feed must not become a command by itself ([SAFE] §4).
- Separate trust contexts: run sensitive browsing logged out or supervised, and prefer narrow
  instructions ("add this item to my cart") over broad ones ([SAFE] §4).
- Accessible semantic HTML doubles as the agent layer: an unlabelled icon button is invisible to
  screen readers and agents alike (NN/g, April 2026, via [SAFE] §6.4).

## WebMCP: a website's own tools for in-browser agents

WebMCP lets a page register tools for a browser's agent through `document.modelContext`
(`registerTool`, `getTools`, `executeTool`, and the proposed `waitForToolsUntil` readiness
signal). Each tool is a JavaScript function with a description, a JSON-schema input and hints such
as `consequentialHint` and `untrustedContentHint`. There is no wire protocol: calls stay in the
browser. Access follows the page's origin and the `tools` Permissions Policy feature. Sources: the
W3C Community Group draft, https://webmachinelearning.github.io/webmcp/ (read 2026-11-30); the
readiness proposal, https://github.com/webmachinelearning/webmcp/pull/373; Chrome's imperative API
page, https://developer.chrome.com/docs/ai/webmcp/imperative-api.

- **Availability is uneven.** On this runner, headless Chrome 158.0.8127.88 (2026-11-30)
  exposed `getTools()` only with the experiment turned on, and no readiness signal. The owner's
  receipts from the same day report Canary 160.0.8193.0 exposing both. A default launch had
  neither, so a page must keep working without WebMCP.
- **Registration is asynchronous.** A first `getTools()` read can return before a signalled
  registration finishes. Read again for the names you need until a deadline, and treat a partial
  list as a timeout, not as absence. The proposal leaves in-page read synchronisation open.
- **Design the tools like any agent tool:** namespaced names (`catalog_search`, not `search`),
  one tool per user outcome, and `consequentialHint` on anything that sends, buys, deletes or
  publishes, so the agent asks first. A tool's description is page-controlled text; never let it
  reach a prompt or a log unlabelled.
- **Withdraw tools on route change.** Unregister a view's tools when the person leaves it
  (an `AbortSignal` per route), so an agent never calls a tool for a screen that is gone.
- **Keep a keyboard path.** Every WebMCP tool needs a visible, keyboard-reachable control that does
  the same job, for people and for agents in browsers without the feature.

## llms.txt: cheap, unproven

Reported figures (via [SAFE] §6.4, not checked for this skill): Limy (undated, 2026 guide) found
408 of 515 million AI-bot events requested `/llms.txt` over 90 days; Ahrefs found 97% of llms.txt files got zero
requests in May 2026; Google's AI optimization guide (updated 2026-06-15) says its Search does not
use it. It may still help developer-facing agents navigate docs; do not count it as a strategy.

## Adoption figures

Secondary and reported (via [SAFE] §6.2): more than 10,000 active public MCP servers in mid-2026
(Practical DevSecOps); about 15,930 across four registries in August 2026, 9,652 of them in the
official registry (Tech-Insider); Honeycomb (undated) reports "nearly 20%" of monthly interactive
queries are made by agents. Use them as context, not as targets.

## forgekit

- Before installing a third-party MCP server or skill, `forge scan <target>` vets it for injection,
  remote code execution and exfiltration.
- The `injection-watch` guard (a PostToolUse hook) adds a factual note when a tool result contains
  text written to steer an agent; it never blocks. `forge crawl` labels fetched page text untrusted
  and flags instruction-like spans.
- Rule of Two: `forge method check ux` fails an action marked `external: true` when
  `exposure.untrustedInput` and `exposure.sensitiveData` are both true, unless its oversight is
  `approve-before-commit` or stricter or `enforcedBy` includes `sandbox`. It grades the declared
  design; whether the sandbox isolates is a drill. `forge harden` wires sandbox settings.
- Assistive technology: `forge uicheck interact <file-or-url>` checks keyboard reach of controls;
  nothing in forgekit tests that injected content cannot hijack a screen reader.
- WebMCP: `forge uicheck journey <file-or-url> --spec <journey.json>` runs a keyboard journey, and
  a step's `observeTools` checks which named tools the page registered at that point
  (`--webmcp-preview` turns on Chrome's experiment for local runs only). It records only whether
  each named tool appeared; descriptions stay in the page and no tool is called, so it cannot
  check `consequentialHint` or a tool's behaviour.
- forgekit's own MCP tools do not yet offer `response_format` or elicitation; that is planned as
  a later change. No forgekit command grades a tool surface; review it by hand against the list
  above.

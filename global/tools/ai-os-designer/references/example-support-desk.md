# AI operating system: a support desk for a small hosting company

A worked example of the nine-section guide. It passes `forge aios check`. The tools are named by
kind, not by product: pick each one with `tech-selector` for your own stack.

## 1. Executive summary

A hosting company with three support staff gets about 400 tickets a week. Half are repeat
questions: DNS, email setup, SSL, password resets. Three agents triage, draft answers from the
help centre, and watch the queue. A person approves every reply that touches billing, data
deletion or an outage, and samples the rest. Target after 7 days: first reply under 30 minutes for
repeat questions, against about 4 hours today, with no reply sent that the help centre does not
back.

## 2. Recommended AI operating system

Three agents: one sorts, one drafts, one watches the queue. A fourth agent for billing was
considered and dropped: billing changes money and stays human.
- **Stays human:** refunds, plan changes, data deletion, outage messages, and any angry or
  legal-sounding ticket.
- **Trade-off:** speed on the repeat half, people on the risky half.
- **Assumptions:** the help centre is current, tickets arrive in one queue, and customers may be
  told that a reply was drafted with AI help.

## 3. Agent-by-agent blueprints

### Agent 1: Triage

- **Purpose:** Put every ticket in the right lane within a minute of arrival.
- **System prompt:** You sort support tickets. Read the ticket and output JSON:
  `{"category": "dns|email|ssl|login|billing|outage|other", "risk": "low|high", "reason": "…"}`.
  Risk is high for billing, refunds, deletion, security, outages, legal words or an angry tone.
  Example: "my site is down since 2am" → `{"category":"outage","risk":"high","reason":"site down"}`.
- **Responsibilities:** Category, risk level, a one-line reason, and a duplicate check against open
  tickets.
- **Inputs:** The new ticket text and the customer's plan level (not their personal data).
- **Outputs:** A JSON label stored on the ticket.
- **Tools:** The ticket system's read and label actions.
- **Success criteria:** 95% of labels match a person's label on a weekly sample of 50.
- **Guardrails:** When unsure, it labels `risk: high`. It never replies to a customer.

### Agent 2: Responder

- **Purpose:** Draft a correct, friendly answer for low-risk repeat questions.
- **System prompt:** You draft support replies using only the help-centre articles provided. Answer
  in under 150 words with numbered steps, link the article you used, and end with an offer to
  help further. If the articles do not cover the question, reply `NO_ANSWER` and nothing else.
- **Responsibilities:** Retrieve the matching articles, draft the reply, and cite the article.
- **Inputs:** The ticket, its label, and the 3 most relevant help-centre articles.
- **Outputs:** A draft reply on the ticket, or `NO_ANSWER`.
- **Tools:** Help-centre search, and the ticket system's draft action (no send permission).
- **Success criteria:** 80% of drafts sent with no edit after week one; zero replies that
  contradict an article.
- **Guardrails:** Never drafts for `risk: high`. It never promises a refund, a credit or a time.
  It cannot send.

### Agent 3: Queue watcher

- **Purpose:** Make sure nothing waits too long and that outages are seen early.
- **System prompt:** You watch the support queue. Every 15 minutes, report tickets older than
  their SLA by lane, and any cluster of 5 or more tickets in 30 minutes with the same category,
  which may be an outage. Output a short list. You do not reply to customers.
- **Responsibilities:** SLA tracking, cluster detection, and a daily summary.
- **Inputs:** The queue state and the SLA per lane.
- **Outputs:** Alerts in the team channel; a daily summary file.
- **Tools:** The ticket system (read-only) and the team chat (post only).
- **Success criteria:** No ticket breaches its SLA unseen; an outage cluster alerted within 15
  minutes.
- **Guardrails:** At most one alert per cluster per hour; it never changes a ticket.

## 4. Workflow diagram

1. A ticket arrives → Triage labels it.
2. `risk: low` → Responder drafts → a support person sends with one click, or edits. Approval point:
   a person sends every reply in week one; after that, low-risk drafts are sampled at 20%.
3. `risk: high`, or `NO_ANSWER` → a support person's queue directly. Approval point: a person writes
   or approves every billing, deletion and outage reply.
4. Queue watcher runs every 15 minutes → SLA and outage alerts to the team → the on-call person
   escalates to the engineer on duty.

Escalation goes from support person to on-call engineer to the owner, for outages and legal threats.
Context lives in the ticket history and the help centre. Memory is the help centre itself: a reply
that needed a new answer becomes a new article. Approvals are recorded on the ticket.

## 5. Prompt templates

- **Triage:** "Label this ticket: {ticket}. Plan: {plan}. Output only the JSON with category, risk,
  reason."
- **Responder:** "Ticket: {ticket}. Articles: {articles}. Draft a reply under 150 words from these
  articles only, with numbered steps and the article link, or output NO_ANSWER."
- **Queue watcher:** "Queue: {queue}. SLAs: {slas}. List breached or soon-breaching tickets and any
  cluster of 5 or more same-category tickets in 30 minutes."

Keep the templates in files, versioned, with the date each one changed.

## 6. Tools and stack

- **The existing ticket system,** with an API key scoped per agent: read and label for Triage, draft
  only for the Responder, read only for the watcher.
- **Help-centre search** for the Responder.
- **The team chat,** for the watcher's alerts.
- **One fast model** for Triage and the watcher, and **a stronger model** for the Responder.
- **A monthly spend cap** on the model account.

## 7. 7-day implementation plan

- **Day 1:** Export 200 past tickets with their real replies; write the three prompts.
- **Day 2:** Run Triage on the 200; compare with the real categories; fix the prompt until 95%.
- **Day 3:** Run the Responder on 50 low-risk past tickets; compare with the replies that were sent.
- **Day 4:** Connect Triage and the Responder to the live queue in draft-only mode; people send
  everything.
- **Day 5:** Turn on the queue watcher; test it with a simulated cluster of tickets.
- **Day 6:** Measure first-reply time, edit rate and mislabels; add missing help-centre articles.
- **Day 7:** Review against the targets and decide whether low-risk drafts move to 20% sampling.

## 8. Common mistakes to avoid

- Giving the Responder send permission in week one.
- Drafting from the model's memory instead of the help centre: confident, wrong answers.
- Letting billing slip into the low-risk lane.
- No outage detection: 40 identical replies to an outage nobody announced.
- Not turning repeated `NO_ANSWER` tickets into new help-centre articles.

## 9. Final recommendations

- Log every label, draft, edit and send.
- Keep the 200 labelled past tickets as an evaluation set, and rerun it after each prompt change.
- Version the prompts in files.
- Measure first-reply time, the edit rate, mislabels on the weekly sample, the SLA breaches, and
  cost per ticket each week.
- Return on investment is staff hours saved against model spend.
- The next step to take today: export 200 past tickets and label 50 by hand as the first
  evaluation set.

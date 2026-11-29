---
name: ai-os-designer
description: Design a lean AI operating system around one real business goal. That means the smallest team of 3 to 5 AI agents, the workflow they follow, production-ready prompts, the tools and memory they need, review loops and human approval points, and a 7-day launch plan. Use it when a founder or small team wants to automate a business process with agents, asks for an agent team, an AI workforce, an "AI operating system", agent blueprints, SOPs for agents, or a rollout plan for AI automation. It writes a 9-section guide and checks it with `forge aios check`.
---

# ai-os-designer: one goal, the leanest team of agents, a plan for this week

Goal → workflow → which jobs are the agents' and which stay human → the smallest team →
prompts → tools → QA and control → launch. Keep the system lean, prefer clarity over
complexity, design for reliability rather than hype, and say plainly where people stay in
control.

## 1. Research brief (ask first, at most five questions)

Ask about:
- the one goal and how success will be measured;
- the current workflow and its bottleneck;
- the budget;
- the speed, quality and risk limits;
- the tools and data already in use.

State the assumptions you make for anything left unanswered.

## 2. Build the system

1. **Goal deconstruction.** The outcome, the bottlenecks, the constraints and the success
   metrics, each a number with a date.
2. **Workflow mapping.** The repeatable stages, decisions and handoffs, from kickoff to the
   final output.
3. **Agent selection.** Decide which jobs agents own and which stay human: anything
   irreversible, regulated or reputational keeps a person in the loop.
4. **Team architecture.** Choose 3 to 5 agents. Merge any two whose inputs and outputs overlap.
   An agent that cannot name the problem it alone solves is cut.
5. **Prompt engineering.** For each agent, write a system prompt ready to copy: the role, the
   inputs, the output format, the rules, and one example.
6. **Tool layer.** For each agent, list the tools, memory, data sources and automations. Facts
   live in files or a database, never only in a chat. To choose an off-the-shelf agent by job
   (sales, content, operations, support, research, coding), start from
   [references/agent-directory.md](references/agent-directory.md). Run its safety check before
   any agent gets access.
7. **QA and control.**
   - Add review loops: a checker agent, or `two-model-loop` (a strong model checks a fast one).
   - Set retry limits and escalation to a person.
   - Name each approval checkpoint and who signs it off.
8. **Launch plan.** A day-by-day plan for days 1 to 7. Start with one workflow end to end, test
   it on real inputs, then expand.
9. **Optimization layer.** Add logging, an evaluation set, versioned prompts, a memory
   strategy and cost limits. Measure speed, quality, output consistency and return on
   investment.

## 3. Write the guide

Write it to `docs/ai-os/<slug>.md`, or where the user wants it, from
[references/blueprint-template.md](references/blueprint-template.md). Two complete worked
examples show the level of detail: [a research desk](references/example-research-desk.md) and
[a support desk](references/example-support-desk.md). It has nine sections:
1. Executive summary
2. Recommended AI operating system
3. Agent-by-agent blueprints
4. Workflow diagram
5. Prompt templates
6. Tools and stack
7. 7-day implementation plan
8. Common mistakes to avoid
9. Final recommendations

Each recommendation carries its rationale, a real use case, the speed, quality and cost
trade-off, the human-in-the-loop rule, the risks and recovery, and the next step the user can
take today.

## 4. Final checks, by code

Run `forge aios check docs/ai-os/<slug>.md` and fix every problem it lists:
- the nine sections;
- 3 to 5 agents;
- each agent's purpose, system prompt, responsibilities, inputs, outputs, tools, success
  criteria and guardrails;
- every agent in the workflow;
- a named human approval point;
- days 1 to 7;
- no placeholders.

Then answer the questions code cannot:
- Is each agent truly necessary?
- Are the handoffs explicit?
- Where can duplication or hallucination happen?
- What still requires human review?
- How will success be measured after deployment?

## Related

- `build-method`: contract first, narrow roles, state outside the chat, gated tools.
- `two-model-loop`: a planner/checker and worker split.
- `forge team "<task>"`: plans and runs independent read-only agents on a shared budget.
- `forge loop`: runs a two-model plan, work and check loop outside Claude Code.

## Limits

- A guide is a design, not a working system. The 7-day plan exists to test it on real inputs
  early.
- Agents fail in ways a plan does not predict. Keep the human approval points until the logs
  show the agent is reliable on that step.
- Figures in the guide (time saved, cost) are estimates until measured. Label them so.

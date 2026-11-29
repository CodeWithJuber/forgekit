# Agent directory: 30 tools by job

From the infographic "30 AI Agents Worth Knowing in 2026" (credited to m-softtech), received
2026-11-29. The tools, what they automate and who they suit are as the infographic states them,
not tested by forgekit. Capabilities, integrations and pricing change: check each tool's own
site before you pick it, and record the date you checked.

## How an agent works

1. **Goal:** what you want to achieve.
2. **Context:** the relevant background and information.
3. **Tools and data:** apps, files, the web and other sources.
4. **Actions:** plan, use tools, complete the steps.
5. **Result:** the final outcome.

## Which one do I need

| You want to | Look at |
| --- | --- |
| Find customers | sales and go-to-market agents |
| Automate repetitive work | workflow agents |
| Answer customer questions | support agents |
| Research a topic | research assistants |
| Create content | marketing and content AI |
| Build software | coding agents |
| Run a business workflow | operations agents |

## The directory

| Category and flow | Tool | What it automates | Best for |
| --- | --- | --- | --- |
| **Sales and lead generation** (find → research → personalise → outreach) | Apollo | prospecting and outreach | B2B sales |
| | Clay | lead research and enrichment | go-to-market teams |
| | Outreach | sales engagement | sales teams |
| | Regie.ai | sales content and engagement | revenue teams |
| | ZoomInfo | B2B data and intelligence | prospect research |
| **Content and marketing** (research → write → optimise → repurpose) | Jasper | marketing content | marketing teams |
| | Copy.ai | content and workflow automation | marketing operations |
| | Writer | business writing and workflow | teams |
| | Surfer | SEO content and workflow | SEO and content teams |
| | Rephrai (as named in the infographic) | social content workflow | creators and brands |
| **Automation and operations** (trigger → think → act → update) | Zapier Agents | app workflows | business automation |
| | Make | visual workflow automation | advanced users and teams |
| | Bardeen | browser automation | power users |
| | Relevance AI | AI agents and workflows | custom agents |
| | Airtable | data and workflow automation | operations teams |
| **Customer support** (question → answer → resolve → escalate) | Intercom | AI customer service | support teams |
| | Zendesk AI | service automation | support teams |
| | Ada | AI chatbot agent | automated support |
| | Gorgias | e-commerce support with AI | online stores |
| | Freshdesk | support automation | support teams |
| **Research and productivity** (ask → research → analyse → synthesise) | Perplexity | AI research | researchers |
| | NotebookLM | source-grounded research | students and researchers |
| | ChatGPT | research and analysis | general work |
| | Claude | long-form writing | knowledge work |
| | Gemini | Google ecosystem workflows | Google users |
| **Coding and building** (plan → code → test → debug → ship) | GitHub Copilot | AI coding | developers |
| | Claude Code | agentic coding | developers |
| | Codex | AI coding agent | software development |
| | Replit | app building | developers |
| | Cursor | AI coding environment | developers |

## Agent or chatbot

- A **chatbot** mostly responds to your message.
- An **AI agent** can plan steps, use tools, connect to your systems and carry out parts of a
  workflow.

Capabilities vary a lot between products. Test the step you need, not the demo.

## Before you give an agent access: safety and quality check

Do not automate blindly. Before an agent touches an important system:
- Check what permissions it has, and grant the fewest that do the job.
- Review the connected apps it can reach.
- Protect sensitive data: customer records, credentials, payment details.
- Test it on low-risk tasks first.
- Keep human approval for high-impact actions. The `agent-controls` skill and
  `forge harness controls` cover the approval gate, dual control and the kill switch.

## Steps

1. Name the job from "Which one do I need" and the step of its flow that hurts most.
2. Shortlist two or three tools from that category. Check each tool's current site for
   capabilities, integrations, pricing and data handling, and note the date.
3. Run the safety and quality check above on the shortlist.
4. Trial the best one on one real, low-risk workflow for a week, and measure the time saved and
   the error rate.
5. Record the choice and the reason (`forge decide`), then add it to the guide's Tools and stack
   section.

## Limits

- This is a snapshot of one infographic, not a market survey. Better or newer tools may exist.
  Search before you commit to a vendor.
- "Best for" is the infographic's judgement, not a measured result.

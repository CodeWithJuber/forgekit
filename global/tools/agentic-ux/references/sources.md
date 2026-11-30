# Sources, evidence classes and disagreements

**Essence:** every number in this skill names its source and date, keeps its "vendor" or
"reported" label, and sits under one of three evidence classes. Where the reports disagree, this
file says so and says which way the skill leans.

## How to read a citation

- `[DEC]`, `[SAFE]`, `[HTML]`, `[DEEP]`, `[DOCX]` name the five reports below, all read in full
  on 2026-11-30. "via [X]" means the original was cited by that report and was **not** opened for
  this skill, unless the line also says "read 2026-11-30".
- [DOCX] has unnumbered sections; this skill numbers them in order: §1 intent, cadence and
  initiative; §2 delegation, co-planning and regret; §3 calibrated trust and ethics; §4
  asynchronous oversight, escalation and cost; §5 error recovery and cognitive debt; §6 security
  and memory; §7 evaluation and team practice; "checklist" is its closing list.
- A date is the source's own publication date. "Undated" means the report gave none.
- "Vendor" marks a company's figures about its own product; "reported" marks a figure the report
  took from secondary coverage. Both are directional, not benchmarks.
- "CMU corpus" means the incidents in Wang, Xiao, Zhu and Shen, "When AI Agents Act on Our Behalf:
  A Taxonomy of Human-Agent Interaction Failure" (arXiv 2611.00291, v1 2026-10-30). The reports
  call it a CMU study; the arXiv page does not show the institution.

## The five reports

| Tag | Title | Date | Used for | Notes |
| --- | --- | --- | --- | --- |
| [DEC] | Agentic UX Best Practices for December 2026: delegation, oversight, trust, recovery, memory, accessibility, evaluation | evidence cutoff 2026-11-30 | the primary source: control loop, matrix, goal contract, grants, preview, ten states, stop semantics, recovery playbook, eleven-field handoff, scorecard, launch gates, 26 anti-patterns, EU timeline | labels every recommendation established / consolidating / emerging; sets no universal percentages on purpose |
| [SAFE] | Agentic UX Best Practices (December 2026): The Experience Layer Only (file: "Designing for Safe Delegation") | December 2026 | mandate / supervision / recovery checklist, incidents, AX and MCP tool design, Yocco's metrics, the CMU study | much practitioner and vendor content; its own caveats call Yocco's targets unvalidated |
| [HTML] | Agentic Era UX Best Practices — December 2026 (an HTML page) | research run 2026-11-30 | eight HITL decisions, safe defaults, approval anatomy, four moments of a long wait, six-field needs-input card, Inspect / Correct / Forget, nine-mode failure taxonomy, Glasgow scorecard, 13 anti-patterns, P0/P1/P2 checklist | tags each source "verified live" or "index / secondary" and lists what it could not verify |
| [DEEP] | Agentic AI UX Best Practices (2026), a deep research report | undated | empathetic failure messages, global vs local transparency for many agents, 4 anti-patterns | no links; its statistics (for example "Paimann et al.: 95% / 86%") cannot be traced, so this skill uses none of them |
| [DOCX] | Best Practices for Agentic UX as of December 2026 (file: "Agentic_Era_UX_Best_Practices.docx") | undated; covers guidance "published through late November 2026" | progressive authorization, cadence and initiative, delegation regret, co-planning and the intention queue, automation bias vs alert fatigue, targeted transparency, the policy plane, AI dark patterns, asynchronous oversight, early escalation, cost limits, three-tier reversibility, error-UX standards, cognitive debt, the Rule of Two, four memory scopes, new metrics, the encoding loop | 51 numbered works cited, most practitioner or vendor blogs without dates; says it weights HCI studies and field experiments above vendor commentary and that controlled longitudinal benchmarks "remain scarce"; some notes do not match their claims (disagreement 16) |

The owner also supplied two diagrams, the control loop and the autonomy matrix with its footnote;
they match [DEC]'s figures and are reproduced in SKILL.md and [authority.md](authority.md).

## Primary sources read for this skill (2026-11-30)

| Source | Date | What it confirmed |
| --- | --- | --- |
| European Commission, "Regulatory framework for AI" page | last updated 2026-11-27 | the EU dates in disagreement 2 below |
| Anthropic, "Measuring AI agent autonomy in practice", https://www.anthropic.com/research/measuring-agent-autonomy | 2026-02-18 | 500k Claude Code sessions and 998,481 API tool calls; auto-approve about 20% → over 40%; interrupts 5% → about 9%; 0.8% irreversible; stop reasons 35/21/13/12/11%; 32% of interruptions supply context; 99.9th-percentile turn from under 25 to over 45 minutes, October 2025 → January 2026; the approve-every-action quote |
| arXiv 2611.00291 abstract | v1 2026-10-30 | 695 incidents, two public repositories, 12 modes, three stages; the abstract names no modes |
| MCP specification, elicitation page | revision 2026-07-28 | `InputRequiredResult` and retry; accept / decline / cancel; form mode never for secrets; URL-mode consent and full-URL rules; identity binding |
| Anthropic, "Writing effective tools for agents — with agents" | 2025-09-11 | consolidated tools, namespacing, meaningful fields, `response_format` (206 vs 72 tokens), truncation, actionable errors |
| Victor Yocco, "Designing For Agentic AI: Practical UX Patterns For Control, Consent, And Accountability", Smashing Magazine, https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/ | 2026-02-11 | the dial's four settings; Proceed / Edit / Handle it Myself; reversion > 5%, plan acceptance > 85%, override > 10%, framed as "representative benchmarks" to "adjust" by domain risk |
| Meta, "Agents Rule of Two: A Practical Approach to AI Agent Security", https://ai.meta.com/blog/practical-ai-agent-security/ | 2025-10-31 | within a session an agent should have no more than two of: [A] processes untrustworthy inputs, [B] has access to sensitive systems or private data, [C] can change state or communicate externally; with all three and no fresh context it "should not be permitted to operate autonomously" and needs supervision such as human-in-the-loop approval |
| Wang, Zhu, Feng, Lu and Jia, "Agentic AI and Human-in-the-Loop Interventions: Field Experimental Evidence from Alibaba's Customer Service Operations", arXiv 2605.14830 abstract | v1 2026-05-14 | randomized field experiment on Taobao; shorter chats, little change in retrials, lower ratings on AI-eligible chats; human intervention preserved quality for technical escalations, less so for emotional ones; early intervention sustained worker effort; the abstract gives no figures |
| Pochampally, An and Chen, "Assistant or Actor? Student Trust, Control, and Delegation Regret When Using a General-Purpose AI Agent", arXiv 2607.18257 abstract | v1 2026-05-14, v2 2026-10-02 | 20 university students, five daily tasks with OpenClaw; trust set per task; irreversibility plus external visibility mattered more than stakes; delegation regret when the agent acted without a preview, even on a success |
| Johnson, Huang, Nguyen, Nam and Nebeling, "I Felt Bad After We Ignored Her", arXiv 2602.14407 abstract (CHI 2026) | v1 2026-02-16 | a voice agent in video calls; three modes varying presence and participation control; 18 dyads; the abstract does not name the modes |
| Zhuang et al., "AgentRewind: Recoverable Execution for Long-Horizon LLM Agents", arXiv 2608.14380 abstract | v1 2026-08-14 | aligned checkpoints of agent context and a controlled environment; MettleBench; better success and checklist progress than "the compared baselines" (not named in the abstract) |
| Etemadi and Robles, "SmartLens: Turning AI Agent Changes into Learning, Review, and Risk Signals in the IDE", arXiv 2611.34377 abstract | v1 2026-11-25 | attributes changes to the agent, the developer or both; goals Learn, Understand (review priority) and Risk; 8 of 12 scripted scenarios attributed correctly; the abstract does not say "cognitive debt" |

## Evidence classes

[DEC]'s three labels, applied here:

- **Established:** durable standards or repeated human-centred practice. Microsoft HAX guidelines
  (2019); Google PAIR People + AI Guidebook (third edition, April 2025); WCAG 2.2; OAuth security
  best practice RFC 9700 (2025); NIST AI RMF 1.0 (2023) and Generative AI Profile NIST AI 600-1
  (2024-07-26).
- **Consolidating:** several current sources converge; the best implementation still depends on
  context. The control loop, per-action authority, scaling oversight to consequence and
  reversibility, stop and recovery semantics, the handoff case, inspectable memory, the MCP
  2026-07-28 consent rules, peer-reviewed reliance studies (Buçinca et al., CSCW 2021; Bansal et
  al., CHI 2021; Tankelevitch et al., CHI 2024; Zhang et al., CHI 2024), and industry and
  government governance guidance (OpenAI's practices for governing agentic systems; Microsoft
  security guidance; the Australian Government multi-agent risks report, August 2026).
- **Emerging or contested:** preprints, scenario studies, vendor data, practitioner frameworks and
  position papers. Oversight Strategies (arXiv 2604.04918, 2026), What to Delegate (arXiv
  2611.09730, 2026), He et al. (arXiv 2502.01390, 2025), CareCall (arXiv 2402.11353, 2024), the CMU
  taxonomy (2026-10-30); Anthropic's autonomy data (vendor, coding-heavy); Yocco (2026), Tcules
  (2026), Orbix, TopUX, PixelMojo (2026), Glasgow Research (2026-10-01, updated 2026-11-28),
  UXperiment (2026-09-29), Linear's agent guidelines; position papers such as Mitchell et al.
  (arXiv 2502.02649) and Kapoor et al. (ICML 2025), which argue values, not measured effects.
- **[DOCX]'s sources:** consolidating are web.dev's AI UX patterns, NN/g's articles, OpenAI's
  prompt-injection guidance and Meta's Rule of Two (2025-10-31); emerging are its preprints and
  conference papers (the Alibaba field experiment, a working paper; the delegation-regret study;
  Johnson et al. and Chen et al., CHI 2026; AgentRewind; SmartLens; A11yLTLNav, arXiv
  2609.17959), Microsoft Research's Magentic-UI report (2025), and its many practitioner and vendor
  blogs (MVA India, UXreviewer.io, Gokhan Meric, Pixelmojo, Ali Tajer, Veeam, NimbleBrain, Moring
  AI, Fast.io, Unico Connect, reloadux, Figr, Institute PM, think.design).

## Where the reports disagree

1. **Thresholds.** [SAFE], [HTML] and [DEEP] repeat Yocco's figures (reversion 5%, plan acceptance
   85%, override 10%). [DEC] invents no universal percentage, and the Glasgow scorecard (via
   [HTML]) finds "no defensible universal benchmark". [DOCX] names new metrics with neither a
   formula nor a threshold. Yocco himself says to adjust his by domain risk. **This skill:** teams
   declare their own threshold with a rationale and a baseline; Yocco's numbers appear only as
   labelled proposals.
2. **EU AI Act dates.** [DEC]: the AI Omnibus entered into force 2026-07-27; transparency rules
   apply from August 2026; 2026-12-02 is when the ninth prohibited practice (non-consensual
   intimate content and child sexual abuse material) applies; Annex III high-risk rules from
   2027-12-02; Annex I product rules from 2028-08-02. [SAFE]: Article 50 has applied since
   2026-08-02; a "Digital Omnibus" delayed only Annex III, to 2027-12-02; legacy generative systems
   have until 2026-12-02 for machine-readable marking. [HTML]: Article 50 from 2026-08-02. The
   Commission's page (last updated 2026-11-27, read 2026-11-30) confirms [DEC]'s dates and says
   nothing about a 2026-12-02 marking deadline, so [SAFE]'s marking date is unconfirmed here. None
   of this is a compliance determination; whether a system is covered needs counsel.
3. **Approval for every action.** Anthropic (2026-02-18) argues a blanket mandate "will create
   friction without necessarily producing safety benefits"; [DEEP] wants "nothing to happen without
   consent" for consequential actions; [HTML] lists the question as debated, since regulators and
   enterprise buyers may still require approval in high-stakes domains. **This skill:** gate by the
   matrix and the hard-coded categories; never gate everything.
4. **Confidence displays.** [DEEP] recommends simple confidence scores or coloured icons; [HTML]
   prefers a coarse traffic light validated against outcomes and never an uncalibrated percentage;
   [DEC] prefers concrete statements over one number and wants any number validated. **This
   skill:** concrete uncertainty first; a coarse signal only with measured outcome rates per level.
5. **Undo.** [DEEP] calls for one-click undo on every step; [DEC] lists "undo as a generic promise"
   as an anti-pattern; [HTML] asks for undo with honest limits. **This skill:** distinguish exact
   rollback, compensation, pending third-party requests and irreducible loss.
6. **Failure messages.** [DEEP] recommends a humble apology and cites the service-recovery paradox
   without a source; [DEC] replaces "We're sorry I made a mistake" with the concrete error,
   residual effect, remedy, owner and prevention evidence; [HTML] says truth before comfort.
   **This skill:** an apology may accompany the facts, never replace them.
7. **How much of many agents to show.** [DEEP] suggests hierarchy charts and letting people add or
   remove subagents; [DEC] warns that streams of agent role-play are theater and asks for
   accountability over choreography; [HTML] and [SAFE] want one accountable surface with drill-down.
   **This skill:** an authority summary by default, detail on demand.
8. **State vocabularies.** [DEC] uses ten states; [HTML] cites Linear's four (thinking / waiting for
   input / executing / finished); [SAFE] cites four end states (finished / partial / needs input /
   failed). A difference of grain, not of substance; the ten states map onto the others.
9. **Autonomy vocabularies.** Yocco's four dial settings, Feng et al.'s five levels (June 2025),
   Orbix's ladder (Suggest → Draft → Ask first → Act and report → Background) and [DEC]'s six task
   configurations and phases 0–5 describe the same idea; all agree it is set per action.
10. **Anthropic's turn-length window.** [HTML] says late September 2025 → early January 2026;
    [SAFE] says October 2025 → January 2026; the primary says October 2025 → January 2026.
11. **The CMU modes.** The abstract names none of the 12. [SAFE] names four: unclear provenance
    (224 of 695), overextension of delegated authority, accumulated behavioural drift, and unhealthy
    emotional and cognitive dependency. This skill cites those four and leaves the rest to the paper.
12. **llms.txt.** Cheap and harmless versus effectively unused; [SAFE] lists it as contested.
13. **How much transparency.** [DOCX] §3 reports a CSCW 2025 study (TOAST scale, three
    transparency levels; via a Pixelmojo blog post) in which more transparency raised trust,
    satisfaction and willingness to use AI design agents. The same report, [DEC] and [HTML] warn
    against exposing every sub-action, and Bansal et al. (CHI 2021, via [HTML]) found explanations
    raised acceptance whether or not the AI was right. Higher trust is not calibrated reliance.
    **This skill:** targeted transparency: by default the two or three consequential decision
    points, the rule that governed them and the provenance; full logs on demand.
14. **Per task or per action.** [DOCX] and the delegation-regret study (arXiv 2607.18257) set
    authority per task; [DEC] and this skill set it per action class. Same direction (no global
    switch), different grain. **This skill:** a task's tier is a ceiling; each action in it still
    takes its matrix cell. The study's finding that irreversibility plus external visibility
    mattered more than stakes alone fits the matrix's reversibility axis.
15. **Who wrote the Rule of Two.** [DOCX]'s checklist says "OWASP's Rule of Two"; its body cites a
    security blog (Unico Connect) citing OWASP LLM Top 10 2026 guidance. The rule was published by
    Meta on 2025-10-31 (read 2026-11-30), as "no more than two of three" properties within a
    session; with all three, no autonomous operation, but supervision such as human-in-the-loop
    approval. [DOCX]'s remedy is "isolation or per-action confirmation". **This skill:** cites
    Meta; accepts isolation (a sandbox or a fresh context) or approval before commit.
16. **Notes that do not match their claims in [DOCX].** The cognitive-debt paragraph names arXiv
    2611.34377 but ends on note 5 (the Alibaba paper); that abstract (SmartLens, read 2026-11-30)
    does not say "cognitive debt" or "learning prompts", and labels its goals Learn, Understand
    and Risk, not G1 and G2. The Roundtable / Peripheral / Breakout names are not in the Johnson
    et al. abstract (18 dyads). [DOCX] gives the delegation study's sample only as "AI-literate
    university students"; the abstract says 20. The Alibaba figures (3.2%, 16.8%, 1.8%, −0.412
    points) are not in its abstract, so this skill cites them "via [DOCX]". **This skill:** cites
    the arXiv id named in the text and labels the report's own terms as its own.
17. **Adoption figures.** [DOCX]'s headline numbers are second- or third-hand: a Medium post citing
    Gartner (40% of enterprise applications with task-specific agents by end-2026, up from under
    5% in 2025), an agency article citing a Userflow vendor survey of 107 product leaders (44% name
    trust in AI output as users' main struggle), and an iMasters summary of NN/g's survey of 521
    UX professionals (99% have workplace AI access, 66% use an agentic tool). [SAFE] cites the same
    NN/g survey (521, 11% use synthetic users), so the sample size agrees. **This skill:** uses
    none of them as targets.

## Not verified for this skill

Everything marked "via" or "reported", in particular: the Operator system-card figures; the 84%
sandboxing figure (via [HTML] §3); the First Page Sage survey; the incident details (PocketOS,
Replit, Kiro, OpenClaw, Cowork, Antigravity); MCP server counts; llms.txt request counts; the MCP
Tasks extension; and vendor memory behaviour. From [DOCX]: the Alibaba figures, the TOAST study,
Nielsen's and web.dev's cadence taxonomies, MagenticLite, the "prompt can be argued with" quote,
every practitioner framework (memory contract, error-UX standards, three-tier reversibility,
metrics) and the NN/g survey figures. Product behaviour changes fast: check a vendor's current
documentation before citing a product as current.

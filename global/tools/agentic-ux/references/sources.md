# Sources, evidence classes and disagreements

**Essence:** every number in this skill names its source and date, keeps its "vendor" or
"reported" label, and sits under one of three evidence classes. Where the reports disagree, this
file says so and says which way the skill leans.

## How to read a citation

- `[DEC]`, `[SAFE]`, `[HTML]`, `[DEEP]` name the four reports below, all read in full on
  2026-11-30. "via [X]" means the original was cited by that report and was **not** opened for
  this skill, unless the line also says "read 2026-11-30".
- A date is the source's own publication date. "Undated" means the report gave none.
- "Vendor" marks a company's figures about its own product; "reported" marks a figure the report
  took from secondary coverage. Both are directional, not benchmarks.
- "CMU corpus" means the incidents in Wang, Xiao, Zhu and Shen, "When AI Agents Act on Our Behalf:
  A Taxonomy of Human-Agent Interaction Failure" (arXiv 2611.00291, v1 2026-10-30). The reports
  call it a CMU study; the arXiv page does not show the institution.

## The four reports

| Tag | Title | Date | Used for | Notes |
| --- | --- | --- | --- | --- |
| [DEC] | Agentic UX Best Practices for December 2026: delegation, oversight, trust, recovery, memory, accessibility, evaluation | evidence cutoff 2026-11-30 | the primary source: control loop, matrix, goal contract, grants, preview, ten states, stop semantics, recovery playbook, eleven-field handoff, scorecard, launch gates, 26 anti-patterns, EU timeline | labels every recommendation established / consolidating / emerging; sets no universal percentages on purpose |
| [SAFE] | Agentic UX Best Practices (December 2026): The Experience Layer Only (file: "Designing for Safe Delegation") | December 2026 | mandate / supervision / recovery checklist, incidents, AX and MCP tool design, Yocco's metrics, the CMU study | much practitioner and vendor content; its own caveats call Yocco's targets unvalidated |
| [HTML] | Agentic Era UX Best Practices — December 2026 (an HTML page) | research run 2026-11-30 | eight HITL decisions, safe defaults, approval anatomy, four moments of a long wait, six-field needs-input card, Inspect / Correct / Forget, nine-mode failure taxonomy, Glasgow scorecard, 13 anti-patterns, P0/P1/P2 checklist | tags each source "verified live" or "index / secondary" and lists what it could not verify |
| [DEEP] | Agentic AI UX Best Practices (2026), a deep research report | undated | empathetic failure messages, global vs local transparency for many agents, 4 anti-patterns | no links; its statistics (for example "Paimann et al.: 95% / 86%") cannot be traced, so this skill uses none of them |

The owner also supplied two diagrams, the control loop and the autonomy matrix with its footnote;
they match [DEC]'s figures and are reproduced in SKILL.md and [authority.md](authority.md).

## Primary sources read for this skill (2026-11-30)

| Source | Date | What it confirmed |
| --- | --- | --- |
| European Commission, "Regulatory framework for AI" page | last updated 2026-11-27 | the EU dates in disagreement 2 below |
| Anthropic, "Measuring AI agent autonomy in practice" | 2026-02-18 | 500k Claude Code sessions and 998,481 API tool calls; auto-approve about 20% → over 40%; interrupts 5% → about 9%; 0.8% irreversible; stop reasons 35/21/13/12/11%; 32% of interruptions supply context; 99.9th-percentile turn from under 25 to over 45 minutes, October 2025 → January 2026; the approve-every-action quote |
| arXiv 2611.00291 abstract | v1 2026-10-30 | 695 incidents, two public repositories, 12 modes, three stages; the abstract names no modes |
| MCP specification, elicitation page | revision 2026-07-28 | `InputRequiredResult` and retry; accept / decline / cancel; form mode never for secrets; URL-mode consent and full-URL rules; identity binding |
| Anthropic, "Writing effective tools for agents — with agents" | 2025-09-11 | consolidated tools, namespacing, meaningful fields, `response_format` (206 vs 72 tokens), truncation, actionable errors |
| Victor Yocco, "Designing For Agentic AI: Practical UX Patterns For Control, Consent, And Accountability", Smashing Magazine | 2026-02-11 | the dial's four settings; Proceed / Edit / Handle it Myself; reversion > 5%, plan acceptance > 85%, override > 10%, framed as "representative benchmarks" to "adjust" by domain risk |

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

## Where the reports disagree

1. **Thresholds.** [SAFE], [HTML] and [DEEP] repeat Yocco's figures (reversion 5%, plan acceptance
   85%, override 10%). [DEC] invents no universal percentage, and the Glasgow scorecard (via
   [HTML]) finds "no defensible universal benchmark". Yocco himself says to adjust them by domain
   risk. **This skill:** teams declare their own threshold with a rationale and a baseline;
   Yocco's numbers appear only as labelled proposals.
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

## Not verified for this skill

Everything marked "via" or "reported", in particular: the Operator system-card figures; the 84%
sandboxing figure; the First Page Sage survey; the incident details (PocketOS, Replit, Kiro, OpenClaw, Cowork,
Antigravity); MCP server counts; llms.txt request counts; the MCP Tasks extension; and vendor
memory behaviour. Product behaviour changes fast: check a vendor's current documentation before
citing a product as current.

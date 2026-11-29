---
name: signals-and-story
description: Methods for signals, shared decisions and stories. Use to design hooks, event rules, sound or desktop notices and team digests that alert only the person who can act and stop when their purpose ends, to run a consultation or brainstorm that gathers independent views and ends in one owner's recorded decision, or to script a video, podcast, case study or founder story from true facts that keeps the promise it opens with.
---

# signals-and-story — alert, consult, tell

Three methods for what reaches people's attention. Pick the one row that fits, open its file,
and follow its steps in order. The `[Pn]` tags in each file point to that method's principles.

| Situation | Open | In one line | Forgekit |
| --- | --- | --- | --- |
| Automating a reaction to an event, or alerts have become noise | [references/alerts-and-event-rules.md](references/alerts-and-event-rules.md) | Every rule has a trigger, condition, action and release; grade each event; alert only the one who can act, once, in two lines. | `forge sdlc band` |
| An open decision where others hold relevant knowledge, or a team is stuck | [references/consultation-and-brainstorming.md](references/consultation-and-brainstorming.md) | Ask widely and in writing before showing your preference, force three options, test cheaply, then one owner decides and commits. | `forge decide` |
| A video, episode, talk or written piece needs a narrative | [references/story-and-script.md](references/story-and-script.md) | One purpose, true facts only, an opening promise paid off at the end, paced for the medium, checked before release. | `forge humanize score` |

## Skills

Skill names and their "Use when" triggers are proposed; the source gives neither. Each method
file names the label every skill was drawn from.

| Skill | Method | What it does |
| --- | --- | --- |
| `event-rules` | [Alerts and event rules](references/alerts-and-event-rules.md) | Keep automated responses as a small table of trigger, condition, action and release. |
| `event-rule-kit` | [Alerts and event rules](references/alerts-and-event-rules.md) | A template and test kit for rules, each with an owner, a purpose and an end condition. |
| `sound-alerts` | [Alerts and event rules](references/alerts-and-event-rules.md) | Sound for two events only: blocked or critical, and finished. |
| `desktop-notify` | [Alerts and event rules](references/alerts-and-event-rules.md) | Deduplicated desktop notices for "action needed" and "done", in working hours only. |
| `team-digest` | [Alerts and event rules](references/alerts-and-event-rules.md) | A daily team digest, with escalation for critical events nobody acknowledged. |
| `guided-brainstorm` | [Consultation and brainstorming](references/consultation-and-brainstorming.md) | Frame the question, gather independent views, force three options, test cheaply, record one owner's decision. |
| `creative-direction` | [Consultation and brainstorming](references/consultation-and-brainstorming.md) | The same loop for campaigns: a brief, three directions, a small audience test, one chosen direction. |
| `video-script` | [Story and script](references/story-and-script.md) | A true story in scenes, with a visuals column and timings. |
| `podcast-outline` | [Story and script](references/story-and-script.md) | Segments with signposts and recaps, one question carried from opening to pay-off. |
| `story-arc` | [Story and script](references/story-and-script.md) | A true-story arc built from a fact list, with a release check. |

## Shared rules

- **Pick one method.** If two seem to fit, take the one whose "use when" names your situation
  most exactly; the others stay closed.
- **Attention is borrowed.** An alert, a meeting or a story spends other people's time; each
  must earn it with something they can act on, decide or remember.
- **Nothing invented.** No made-up facts in a story, no fake urgency in an alert, no
  pretended consensus after a consultation.
- **Record the decision.** When a method ends in a choice, write it down with its reason and
  any dissent (`forge decide "<decision — reason>"` in a repo).

## Sources

The methods are rewritten as general procedures with principles, limits and stop rules.
Figures such as the 10 and 20 minute escalation steps, five alerts a day and 140 spoken words a
minute are common practice, not derived rules.

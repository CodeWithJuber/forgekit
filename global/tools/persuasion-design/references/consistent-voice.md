# Consistent voice

Essence: say the same true thing everywhere, and do what you say.

See also: [humanizer](../../writing-voice/references/humanizer.md), whose P1 rules out pretence and
whose P5 rests every claim on what the writer did, knows or will do. This file adds one
reference document, an audit across channels, evidence that each promise is delivered, and a
scheduled re-audit.

**Principles.** P1: one reference; every statement traces to it. P2: statements in different places agree; unclear ones are read by the clear ones. P3: promise only what is done; conduct is part of the voice.

**Limits.** If words and practice disagree, fix whichever is wrong; rewording alone is not a fix. A uniform tone over untrue content is not consistency.

**Steps.**

1. Write the reference: what we promise, what we do not do, key terms with definitions, and three to five tone descriptors with do and do-not examples. [P1]
2. Collect current statements across channels: the main pages plus the most recent messages in each channel. [P2]
3. Compare each to the reference. A contradiction of fact or promise blocks release; tone drift is a fix that does not block. [P1, P2]
4. For each promise, find evidence it is delivered. With no evidence, remove the promise or escalate to fix the practice. [P3]
5. Rewrite ambiguous statements to match the clearest existing one. [P2]
6. Check new text before release, and reject any promise not in the reference. `forge humanize score <file> --author <samples>` measures a draft's distance from the author's own voice. [P1]
7. Change the reference only by deliberate decision, and re-audit on a schedule. [P1, P3]

**Checklist:** a written reference with promises, exclusions, terms and tone; statements collected from every channel; contradictions blocked; evidence for every promise; ambiguous lines aligned to the clearest; a re-audit date.

**Failure modes:** "24/7 support" on the homepage and "business hours" in the help centre; a tone guide followed perfectly over a promise nobody keeps; rewording a broken promise instead of fixing the service; a reference document nobody has opened in a year.

**Example.** The site says "replies within one hour"; the help desk logs show a median of six. The promise is not reworded. The team either staffs to meet it or changes it to "replies the same working day" everywhere, then updates the reference.

## Skills

- `voice-check` (from Brand Voice Enforcer). **Purpose:** test every public statement against one reference and against actual practice. **Use when:** before publishing copy, when auditing a site, docs or channels for drift, or after a change to a promise or policy.

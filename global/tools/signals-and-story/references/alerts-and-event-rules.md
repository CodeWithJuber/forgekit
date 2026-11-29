# Alerts and event rules

Essence: clear triggers with clear endings, and few, timely, actionable alerts to the one who can act.

**Principles.** P1: a rule names its trigger, its action and its release. P2: a signal that expects a reply gets one at least equal to it. P3: a good alert is addressed, specific, gives the action and the reason, and blames no one. P4: send where it can help. P5: warn when it is your duty and there is still a chance, even if success is unsure.

**Limits.** Too many alerts become noise, and noise hides the one that matters. A rule with no end condition keeps blocking work after its purpose has passed.

**Steps.**

1. Write each rule as trigger, condition, action, release. No release condition, no rule. [P1]
2. Give each rule one owner and one purpose. Test it on three past cases before enabling it. [P1]
3. Grade every event: Critical (loss or harm within 15 minutes if ignored), Action (someone must act today), Info (nothing to do). [P5]
4. Who: only the person able to act, with one owner and one backup. Everyone else reads the log. [P4]
5. Channel: Critical gets sound plus a push to the owner, the backup after 10 minutes unacknowledged and the team chat at 20. Action gets a desktop notice in working hours. Info goes into one daily team digest, never a sound. [P2, P4]
6. Wording, two lines at most: what happened, where, what to do, by when, and a link. No blame. [P3]
7. Frequency: one alert per incident. Repeats within 30 minutes merge into a count, and one "resolved" message closes it. Beyond five non-critical alerts per person per day, the overflow goes to the digest. [P2, P4]
8. Stay silent, but log it, when nobody can act, it is a duplicate, planned maintenance is on, or it is non-critical outside working hours. [P4]
9. Monthly: downgrade or delete any alert ignored three times running, and add a rule for any harm that arrived unannounced. [P5]

For a metric, `forge sdlc band --config bands.json --data readings.csv` grades readings against a rolling control band and its tiers, and can write a breach as the next intent file; it never acts by itself.

**Checklist:** every rule has trigger, condition, action and release; one owner and purpose each; tested on three past cases; every event graded; owner and backup named; channel matches grade; two-line wording; repeats merged; a monthly prune.

**Failure modes:** a hook that blocks every commit long after the migration it guarded; the whole team paged for one person's job; "something went wrong" with no place or action; fifty identical alerts in ten minutes; sounds for routine information.

**Example.** A nightly backup fails. The rule grades it Action, not Critical, because the next run is in 24 hours. The owner gets one desktop notice at 9 am, "Backup of the orders database failed at 2:10 am UTC, disk full; free space and rerun today", and one "resolved" message after the rerun.

## Skills

- `event-rules` (from CCHooks). **Purpose:** keep automated responses as a small rule table of trigger, condition, action and release. **Use when:** automating a reaction to an event (a tool call, a file change, a failed check), or reviewing existing hooks.
- `event-rule-kit` (from Claude Hooks SDK). **Purpose:** a template and test kit for writing such rules, each with an owner, a purpose and an end condition. **Use when:** writing a new hook or rule, or testing rules on past cases before enabling them.
- `sound-alerts` (from Claudio). **Purpose:** reserve sound for two events only: blocked or critical, and finished. **Use when:** a long unattended run needs a person to notice a stop or a completion.
- `desktop-notify` (from CC Notify). **Purpose:** send deduplicated desktop notices for "action needed" and "done", in working hours only. **Use when:** a person works alongside an agent and must know when input is required.
- `team-digest` (from Discord Notifier). **Purpose:** post a daily team digest and escalate critical events nobody acknowledged. **Use when:** a team channel needs status without noise, or critical events need a backup path.

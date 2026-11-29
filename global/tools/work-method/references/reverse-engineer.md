# Reverse engineer: explain a hidden mechanism from evidence

Essence: fix the test before you look, let the physical trace decide, look again to break your own answer, and enter only where you have permission.

### Principles

- **P1** Fix the test before you look.
- **P2** Let the physical trace decide, not the standing of whoever makes the claim.
- **P3** Look again, hunting for the flaw in your own account.
- **P4** Test candidates one at a time and discard what fails.
- **P5** Learn from what is openly observable, then confirm by doing.
- **P6** Say only what you know, and grade your certainty.
- **P7** Enter only with permission and by the proper door; no prying, no taking.

### Limits

- **Not yours to examine:** anything you do not own or lack permission to inspect; other people's private data, messages or accounts, even if reachable; anything reached by defeating a lock, licence or access control. Curiosity is not a justification.
- **Not yours to copy:** reproducing someone's work and presenting or selling it as your own. Learn the idea; do not lift the artefact.
- **Limit of inference:** evidence shows what happens under the conditions you tested. It does not show intent, untested cases, or the parts you could not see. A matching rebuild shows your explanation is sufficient, not that the original works the same way.

### Generic method

**Use when** you can observe a thing's behaviour but not its mechanism, and you need an explanation you can defend.

**Inputs:** the thing; proof of your right to examine it; one specific question; permitted ways to observe; a notebook.

1. **Permission and scope check.** Write who owns it, what gives you the right to inspect it, and what is off limits. If you cannot name the permission, stop and ask. Never bypass a lock. [P7]
2. **Check your instruments.** Test each tool on something whose answer you already know. Stop if a tool fails. [P6]
3. **State one question** in one sentence, naming the observable behaviour. [P6]
4. **List 2 to 4 candidate explanations,** including the boring one. [P4]
5. **Set the tests in advance.** For each candidate write: "if true I will see X; if false I will see Y." A candidate with no possible disproof is not ready. [P1]
6. **Observe** only through permitted means. Record raw observations separately from interpretation. [P2, P5, P7]
7. **Re-examine.** Repeat each key observation at least twice, vary one condition, and actively look for a result that breaks your leading candidate. [P3]
8. **Rule out.** Strike every candidate whose prediction failed. None survive: return to step 4, three rounds at most, then report "unresolved". Two survive: design one observation that separates them. [P4]
9. **Explain with evidence.** A plain-language account in which every claim points to an observation and carries a label: observed, inferred or guessed. [P2, P6]
10. **Rebuild small.** Make a minimal version of your own from the explanation and compare its behaviour on fresh cases. A mismatch sends you back to step 7. [P5]
11. **State what remains unknown** and what would be needed to learn it. [P6]

**Stop conditions:** permission missing; the next step needs access you lack; three rounds without a survivor; the question is answered to the certainty the purpose requires.

**Checklist:** permission written down; tools checked; tests set before looking; each key observation repeated; a disconfirming case sought; every claim labelled; rebuild compared on new cases; unknowns listed; nothing private opened; nothing copied wholesale.

**Failure modes:** inventing the test after seeing the result; one look only; keeping a favourite explanation; presenting a guess as an observation; reading intent into behaviour; drifting from your own copy into someone else's data or servers; treating a working rebuild as proof of identity.

**Example.** *How does my notes app search offline?* Permission: my own device, local files only, no server probing. Candidates: (A) a local index file, (B) scanning every note each time, (C) asking a server. Tests set first: A means a file changes on every save and speed stays flat; B means speed slows as notes grow; C means failure offline. Observed twice: works offline, so C is out; speed flat at 100 and 5,000 notes, so B is out; one database file updates on save. A small word-to-note lookup reproduces 18 of 20 test searches. Unknown: typo matching and result ranking.

**What this adds over the original.** A written permission and scope check comes first. Tests are set before any looking, rival explanations are eliminated explicitly, every claim is labelled observed, inferred or guessed, and the rebuild is a test of the explanation. It also works for anything with a hidden mechanism, not only software.

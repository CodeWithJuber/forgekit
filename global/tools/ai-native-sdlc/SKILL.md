---
name: ai-native-sdlc
description: Run software work as an AI-native development loop where each stage ends by committing one artifact the next stage reads. The chain is intent.md, spec.md, plan.md, code and tests, a reviewed PR, and production monitoring that writes the next intent.md. Use it when someone wants to start a change from an idea, ticket or incident, write or review an intent, spec or plan, set up stage gates, hooks or evals, or add a control band that turns a production anomaly into new work. It also fits "AI-native SDLC" and "intent.md".
---

# ai-native-sdlc: one committed artifact per stage

Each stage ends by committing a file, and that commit starts the next stage. The chain of
commits is the audit trail: who asked for what, what the agent produced, and who approved it.
This follows Anthropic's "The AI-native SDLC playbook" (claude.com, read 2026-11-29).

| Stage | Artifact | forgekit | Who approves |
| --- | --- | --- | --- |
| Plan | `intent/<date>-<slug>/intent.md` | `forge sdlc intent "<title>"`, then `forge sdlc check` | the product owner merges or closes it |
| Design | `spec.md` beside it | a session with the policy skills loaded; `forge sdlc check spec.md` | the product owner; flagged concerns go to policy owners |
| Build | `plan.md`, then code | plan mode; `forge sdlc check plan.md`; CLAUDE.md and skills via `forge sync`; hooks block unsafe actions | the engineer approves the plan |
| Test | tests and their output | a failing test first for a bug; `forge test-select`; `forge verify`; evals when prompts or models change | the toolchain's output is the evidence |
| Deploy | the PR with review findings | `forge ship`; the `verifier` and `independent-reviewer` agents; human review for regulated and critical code | the code owner |
| Maintain | the next `intent.md` | `forge sdlc band` in a scheduled CI job | the service owner triages: fix now, schedule or dismiss |

## Plan: capture intent

1. Talk the idea through, then run `forge sdlc intent "<title>" --source idea|ticket|incident`.
   It writes the template: Problem (with the sources), Proposed outcome (how it is measured),
   Affected users and systems, Constraints, and Open questions.
2. Fill in every section in the originator's own terms. Write "none" when there are no open
   questions. Run `forge sdlc check <intent.md>` until it passes.
3. Commit it. The commit records the author and the time. The product owner accepts the intent
   by merging it, or rejects it by closing it.

## Design and Build

- Spec: attach the accepted intent.md and ask for `spec.md` with Requirements, Design and Areas
  of concern. Policies apply as skills while the spec is written, and contradictions are flagged
  rather than resolved silently.
- Plan: in plan mode, Claude reads the code without changing it. `plan.md` names the files that
  change, the order of the work, and the tests that prove it. When the implementation departs
  from the plan, update plan.md in the same commit.
- A skill is advisory and a hook is deterministic. Any policy that must always hold needs a hook
  or a review pass behind its skill.

## Test and Deploy

- For a bug, commit the failing test first, then make it pass without editing the test.
- The evidence is the toolchain's literal output (`forge verify`, the CI run), not a summary.
- Agentic review comes first. People review intent, risk, and regulated or critical code.

## Maintain: close the loop with a control band

1. Pick one metric with a stable baseline: CI failure rate, the post-deploy 5xx rate, or PR
   cycle time.
2. Write `bands.json`:

   ```json
   {"metric": "ci_test_failure_rate", "baseline": "rolling_30d", "rules": "western_electric",
    "tiers": {"1sigma": {"action": "log"},
              "2sigma": {"action": "diagnose", "tools": "Read,Grep,Bash(gh run view *)"},
              "3sigma": {"action": "propose", "routes": ["pull_request", "runbook:rollback-deploy"]}},
    "systems": ["CI pipeline"]}
   ```

3. Schedule `forge sdlc band --config bands.json --data <export> --write-intent`. Exit 2 means a
   breach at the diagnose or propose tier, and the breach is already written as
   `intent/<date>-<metric>-breach/intent.md`. Only then does the CI job run Claude, with exactly
   the tools and routes that tier allows.
4. Triage the intent like any other. When a fix ships, add an eval or a test for the incident.
   Dismissals retune the band.

## On GitHub, Slack and Vercel: agents draft, people decide

One issue goes from idea to merged code. Each agent drafts, and a person approves each phase.

1. **Refine.** In a Slack thread, the requirements agent writes the intent and the specs. The
   product owner approves in the thread.
2. **Design.** The designer agent writes the technical spec and a mockup. The team reviews the
   PR.
3. **Build.** The developer agent writes the code and the tests for each criterion. The team
   reviews the PR.
4. **Test.** The tester agent writes end-to-end, regression and accessibility tests. QA
   approves with a label such as `qa-approved`.
5. **Merge.** Nothing merges without a person's approval: use branch protection with required
   reviews.

Three checks keep the agents honest in CI:
- **Fenced agents:** `forge sdlc fence` fails when an agent's PR touches files outside its own
  folders, including the old path of a renamed file. `fences.json` maps each agent to path
  globs, and `accounts` maps the account each agent opens PRs from to that agent.
- **Living specs:** `forge sdlc living` fails when code changed and no spec, design note or code
  map changed in the same PR. Every agent then starts from the current truth.
- **Usage visible:** after each phase, `forge sdlc usage add --issue 67 --phase build --agent
  developer --tokens 3940000 --cost 0.98`. Then `forge sdlc usage report --issue 67` gives the
  tokens and cost per phase for the issue, or the PR comment.

Run the checks with rules the PR cannot change:
- Read `fences.json` from the base branch, not from the PR. Otherwise a PR can widen its own
  fence.
- Take the agent from the account that opened the PR, not from a branch name the author picks.
  Give each agent its own bot account.
- Pin the forgekit version you tested.

```yaml
# .github/workflows/agent-fences.yml
on: pull_request
jobs:
  fences:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      # PR-controlled values travel as variables, never inline in run; the rules come from base.
      - env:
          ACCOUNT: ${{ github.event.pull_request.user.login }}
          BASE: origin/${{ github.base_ref }}
        run: |
          git show "$BASE:fences.json" > "$RUNNER_TEMP/fences.json"
          npx -y -p @codewithjuber/forgekit@1.29.0 forge sdlc fence --config "$RUNNER_TEMP/fences.json" --account "$ACCOUNT" --base "$BASE"
          npx -y -p @codewithjuber/forgekit@1.29.0 forge sdlc living --config "$RUNNER_TEMP/fences.json" --base "$BASE"
```

## Measures

`forge sdlc status` reads them from git:
- intent→spec and spec→plan times (expected to fall from weeks to hours);
- intent edits after the spec (rework);
- changes still uncommitted.

## Limits

- Detection is deterministic, and a model is involved only after a breach. A badly chosen metric
  or window still alerts on noise. Start with one metric and tune it from dismissals.
- Artifacts are only as good as their review. A committed intent the product owner never read is
  not an approval.
- Production access stays denied by permissions. The highest tier proposes through a PR or a
  pre-approved runbook, never a direct change.

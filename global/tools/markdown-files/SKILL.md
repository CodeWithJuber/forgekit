---
name: markdown-files
description: Set up or check the Markdown files that tell coding agents what to do, from project rules to a task list - AGENTS.md, CLAUDE.md, SKILL.md, spec.md, plan.md and tasks.md. Use it when someone asks how to give agents context, which of these files a project needs, what goes in each, why an agent ignores the rules, or wants to move from one-off prompts to spec-driven work. It runs `forge md` and fills the gaps it finds.
---

# markdown-files: the chain an agent works from

Instead of prompting the same rules again and again, the project keeps them in files. Each file
has one job, and the developer's intent flows through them in order:

| File | Job | Needed when |
|---|---|---|
| `AGENTS.md` | Project rules every coding agent reads: stack, build and test commands, conventions, what not to touch | Any repository agents work in, unless Claude Code is the only one and `CLAUDE.md` holds the rules |
| `CLAUDE.md` | Claude Code's instructions: `@AGENTS.md`, then only what is Claude-specific | Claude Code works here |
| `SKILL.md` | A reusable capability, loaded only when its description matches the task | A procedure repeats often enough to write down once |
| `spec.md` | What to build: requirements (FR-001…) and how to tell they are met | A change bigger than a quick fix |
| `plan.md` | How to build it: files, order of the work, tests, the rules it honours | Once the spec is agreed |
| `tasks.md` | The steps, each tied to a requirement | Once the plan is agreed |

Not every project needs all six. A small script needs `AGENTS.md` at most.

## The flow

1. **Check what is there.** Run `forge md`. Each file is marked present, needed or optional, with
   what is wrong:
   - commands that `AGENTS.md` names but the repository does not have;
   - a `CLAUDE.md` that copies `AGENTS.md` instead of importing it, or runs past about 200 lines;
   - a skill whose name does not match its folder, or that has no description;
   - a change in flight with no plan or tasks yet.
2. **Context and rules.** If `AGENTS.md` is missing, `forge init` writes it, and a `CLAUDE.md`
   that imports it. In `AGENTS.md`, write the real commands with their flags, not placeholders,
   because agents run them. Keep `CLAUDE.md` to `@AGENTS.md` plus what only Claude needs.
3. **Skills.** When a procedure repeats, write it as a skill. The description says when to load
   it, so make it specific. `forge skill mint` drafts one from what the repository has already
   learned.
4. **Spec, plan, tasks.** For a real change, follow the `spec-driven` skill:
   `forge sdlc intent`, `spec`, `clarify`, `plan`, `tasks`, then `forge sdlc analyze` until no
   CRITICAL gap is left.
5. **Run it again.** `forge md` exits 0 when the chain holds.

## What the files cannot do

The files carry the developer's judgment; they do not replace it. What goes into them still
takes system design, security, testing and an understanding of the business. Review the spec and
the plan as you would review code.

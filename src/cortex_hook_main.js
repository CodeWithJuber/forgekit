#!/usr/bin/env node
// forge cortex hook entrypoint — invoked by the shell hooks with the hook JSON on stdin.
// FAIL-SAFE BY CONSTRUCTION: any error is swallowed and the process exits 0, so Cortex can
// never block or break a tool call or a session. It is advisory memory, nothing more.
//
//   modes:  capture         (PostToolUse Edit|Write|Bash) — log a signal event + the session trail;
//                                                           the edit-loop, budget and steering nudges
//           prompt          (UserPromptSubmit)            — log a user-utterance event (+ the first request);
//                                                           the person's `approve` reply to a plan card
//           failure         (PostToolUseFailure)          — log a failed shell run; evidence for the failure
//           preflight       (UserPromptSubmit)            — inject the substrate pre-action advisory
//           pre-edit        (PreToolUse Edit|Write)       — advise on lessons/risk before an edit
//           diagnostics     (format-on-edit, after it)    — the edited file's lint/type/syntax findings
//           pre-compact     (PreCompact)                  — write the compaction snapshot into state.md
//           stop            (Stop)                        — distill the session into lessons; keep its
//                                                           failure-signal summary (src/traces.js)
//           stop-gate       (Stop, synchronous)           — completion gate: block once if code moved but no doc/state did
//           session-start   (SessionStart)               — inject the orientation + learned lessons as context
//           plan-gate       (PermissionRequest ExitPlanMode) — the plan review gate: deny with the card,
//                                                           allow once on the person's approval
//           plan-stop       (Stop, synchronous)           — Codex: show a proposed plan's card once
import {
  appendSessionEvent,
  classifyEvent,
  clearSession,
  doomLoopAdvisory,
  EDIT_TOOLS,
  editLoopAdvisory,
  failureEvent,
  loopThreshold,
  processSession,
  readSession,
} from "./cortex_hook.js";
import {
  autoAdoptionNotice,
  failureQuery,
  hookEvidence,
  toolEvidenceQuery,
} from "./hook_evidence.js";
import { epochDay } from "./util.js";

// Only what EVERY mode needs is imported above; each mode loads its own modules inside its
// branch (test/hook_latency.test.js caps what `capture` loads). A failed import lands in the
// branch's existing handler, or in main()'s catch at the bottom — never a new crash.

/** The harness instruction for this hook, or "" (loaded on demand: only two modes use it). */
async function harnessInstruction(hook) {
  const { nativeHarnessInstruction } = await import("./harness_native.js");
  return nativeHarnessInstruction(hook);
}

// Opt-in: distill newly-created lessons into real prose via a cheap model call. Off by
// default (deterministic template is used); fail-safe (any error → keep the template).
async function enrichCreated(root, results) {
  if (process.env.ENABLE_CORTEX_DISTILL !== "1") return;
  const created = results.filter((r) => r?.action === "created" && r.id);
  if (!created.length) return;
  const { applyDistillation } = await import("./cortex.js");
  const { mergedLessons } = await import("./ledger_read.js");
  const { distill } = await import("./cortex_distill.js");
  for (const r of created) {
    const lesson = mergedLessons(root, epochDay()).find((l) => l.id === r.id);
    if (!lesson) continue;
    const better = distill({
      context: lesson.trigger,
      signals: lesson.provenance?.signals ?? [],
    });
    if (!better) continue;
    applyDistillation(root, r.id, better);
    // A7 auto-routing: a distilled lesson whose prose reads like a settled decision or
    // a durable repo fact ALSO lands in that home (decisions.md / ledger) — confidently
    // (≥0.5) routed knowledge reaches the shelf the next session actually reads.
    // Fail-open like everything in this file: routing must never break the distill loop.
    try {
      const { routeFact, storeFact } = await import("./knowledge_router.js");
      const text = `${better.correctedBehavior} — ${better.whatWentWrong}`;
      const route = routeFact(text);
      if ((route.home === "decision" || route.home === "ledger-fact") && route.confidence >= 0.5)
        // Autonomous: a distilled lesson may be checked, never archive a team fact.
        storeFact(root, text, { route, archive: false });
    } catch {}
  }
}

/**
 * Does the user have a skill or command by this name? A project or user-level
 * `skills/<name>/SKILL.md` or `commands/<name>.md`; existsSync only, no directory walks.
 * @param {string} root the project directory
 * @returns {Promise<(name: string) => boolean>}
 */
async function knownCommand(root) {
  const { existsSync } = await import("node:fs");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const dirs = [join(root, ".claude"), process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")];
  return (name) =>
    dirs.some(
      (d) =>
        existsSync(join(d, "skills", name, "SKILL.md")) ||
        existsSync(join(d, "commands", `${name}.md`)),
    );
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const mode = process.argv[2];
  let hook = {};
  try {
    hook = JSON.parse((await readStdin()) || "{}");
  } catch {
    return; // no/garbled payload → nothing to do
  }
  const root = hook.cwd || process.cwd();
  const sid = hook.session_id || "default";
  const today = epochDay();
  // Claude Code's Code Mode (before v2.1.328) hands background code output to
  // UserPromptSubmit with source "poll_event". That is tool output, not something the user
  // typed: log no utterance and inject no advisory for it.
  if ((mode === "prompt" || mode === "preflight") && hook.source === "poll_event") return;

  if (mode === "capture" || mode === "prompt") {
    // The person's reply to a plan card answers first; logging the utterance below can fail
    // without losing it.
    if (mode === "prompt") await planReply(root, hook);
    const edit = mode === "capture" && EDIT_TOOLS.has(hook.tool_name);
    if (edit && failureQuery(hook)) return;
    const event = classifyEvent(hook);
    appendSessionEvent(root, sid, event);
    // The session trail: what THIS session touched (edit targets, the paths a Bash command
    // names, passing e2e runs). It outlives the Stop-time clear of the event log, so the
    // completion gate can tell this session's changes from another agent's.
    if (mode === "capture" && hook.session_id) {
      try {
        const { recordTrail } = await import("./session.js");
        recordTrail(root, sid, hook);
      } catch {}
    }
    // The task the completion gate checks the work against: the first prompt that asks for
    // something (not "thanks", not a question, not a subagent's report), kept once.
    if (mode === "prompt" && hook.session_id && typeof hook.prompt === "string") {
      try {
        const { isDialogueTurn } = await import("./intent.js");
        const { promptTask } = await import("./prompt_wrappers.js");
        const text = promptTask(hook.prompt, await knownCommand(root));
        if (text && !isDialogueTurn(text, hook.intent)) {
          const { recordFirstRequest } = await import("./session.js");
          recordFirstRequest(root, sid, text);
        }
      } catch {}
    }
    if (mode === "capture") {
      const notes = await toolEventNotes(root, sid, hook);
      // The edit-loop nudge: the Nth edit of one file this session (Edit, MultiEdit, Write and
      // NotebookEdit together; shell calls never dilute it), said once per threshold crossing.
      if (edit && event?.file)
        notes.push(
          editLoopAdvisory(readSession(root, sid), event.file, {
            threshold: loopThreshold(),
            root,
          }),
        );
      if (edit && hook.tool_name !== "NotebookEdit") {
        const { editReview } = await import("./edit_review.js");
        notes.push(editReview(root, hook));
      }
      const combined = notes.filter(Boolean).join("\n\n");
      if (combined) emit("PostToolUse", combined);
    }
  } else if (mode === "failure") {
    // Claude Code reports a non-zero shell exit HERE, never as PostToolUse: log it like a
    // captured run so the identical-failure check and the snapshot see it.
    appendSessionEvent(root, sid, failureEvent(hook));
    const notes = await toolEventNotes(root, sid, hook);
    const text = await hookEvidence(root, toolEvidenceQuery(hook, hook.pending_query, true));
    const combined = [...notes, text].filter(Boolean).join("\n\n");
    if (combined) emit("PostToolUseFailure", combined);
  } else if (mode === "stop") {
    const events = readSession(root, sid);
    if (events.length) {
      const results = processSession(root, events, today);
      // Anti-repetition: a first-try success mints no mistake episode, so its trace
      // would vanish at clearSession. Mint one `summary` claim of the solved task FIRST
      // (before the log is cleared) — `forge deja` then finds it next time. Fail-safe;
      // kill switch FORGE_DEJA=0.
      if (process.env.FORGE_DEJA !== "0") {
        try {
          const { recordSessionSummary } = await import("./deja.js");
          recordSessionSummary(root, sid, events, today);
        } catch {}
      }
      // The failure signals outlive the log too: one compact summary per stop (failed commands,
      // failed test runs, edits per file, corrective prompts) for `forge traces analyze`.
      try {
        const { recordSessionTrace } = await import("./traces.js");
        recordSessionTrace(root, sid, events);
      } catch {}
      clearSession(root, sid);
      await enrichCreated(root, results);
    }
    // Auto-sync: anything this session taught the memory (lessons, facts) reaches
    // every AGENTS.md-reading tool NOW — drift used to be detected by doctor but
    // repaired by nobody. Rewrites ONLY forge's marked block in an AGENTS.md that already
    // has one; text a person wrote outside it is never touched, and a hand-written file
    // is never adopted. Kill switch FORGE_AUTOSYNC=0. Fail-safe like everything else here.
    try {
      const { autoSyncIfDrifted } = await import("./sync.js");
      autoSyncIfDrifted(root);
    } catch {}
  } else if (mode === "stop-gate") {
    // The completion gate — the ONLY Stop-path mode that may block, so it runs through
    // its own SYNCHRONOUS guard shim (cortex.sh stop is detached and can never answer).
    // stopGate is fail-open by construction; a block's reason IS the repair checklist.
    try {
      const { stopGate } = await import("./gate.js");
      const r = stopGate(root, sid, hook);
      try {
        const { record } = await import("./metrics.js");
        record(root, {
          stage: "gate",
          outcome: r.allow ? "stop-pass" : "stop-block",
        });
      } catch {}
      if (!r.allow) {
        process.stdout.write(JSON.stringify({ decision: "block", reason: r.reason }));
        // Kept with the session's summary, so `forge traces analyze` counts the blocks by row.
        try {
          const { recordGateBlock } = await import("./traces.js");
          recordGateBlock(root, sid, r);
        } catch {}
      }
    } catch {}
  } else if (mode === "plan-gate") {
    await planGate(root, hook);
  } else if (mode === "plan-stop") {
    await planStop(root, hook);
  } else if (mode === "session-start") {
    const { restoreProjectMemory } = await import("./project_memory.js");
    restoreProjectMemory(root);
    // Prune BEFORE anchoring: pruning after would delete the very baseline a >7-day
    // resume just preserved (the anchor then re-records fresh, which is the right
    // semantics for a week-old session anyway). Then record WHERE the repo stands so
    // the completion gate can diff this session's changes against it.
    try {
      const { openTrail, pruneSessions, recordBaseline } = await import("./session.js");
      pruneSessions(root);
      recordBaseline(root, sid);
      if (hook.session_id) openTrail(root, sid);
      // The wall clock FORGE_SESSION_MINUTES measures from (written once; a resume keeps it).
      const { startClock } = await import("./session_budget.js");
      if (hook.session_id) startClock(root, sid);
    } catch {}
    // Orientation first — the one block a fresh repo also gets, so a plugin install never
    // starts silent (FORGE_ORIENT=0 hides it). Skipped on resume: the resumed transcript
    // already carries it. Fail-safe: an error just drops the block.
    let orientation = "";
    let memoryOff = false;
    try {
      const { orientationBlock, recallDisabled } = await import("./orient.js");
      orientation = orientationBlock(process.env, { source: hook.source });
      memoryOff = recallDisabled(process.env);
    } catch {}
    // Then everything a fresh session forgets: learned lessons, the persistent goal,
    // the handoff snapshot, and the repo's recent history.
    const { goalBlock } = await import("./goal.js");
    const { stateBlock } = await import("./handoff.js");
    const { rehydrationBlock } = await import("./session.js");
    const { startupBlock } = await import("./cortex.js");
    const { activePromptProfile, showDevelopmentPrompt } = await import("./development_profile.js");
    const profile = activePromptProfile(root);
    const ahead = [
      await harnessInstruction(hook),
      orientation,
      profile === "off" ? "" : showDevelopmentPrompt("master", profile).prompt,
      // FORGE_RECALL=0: learned lessons are memory written by past sessions, so they stay out.
      memoryOff ? "" : startupBlock(root, today, undefined, { record: true }),
      goalBlock(root),
      stateBlock(root),
    ];
    const history = rehydrationBlock(root);
    // The local context (stack, directory map, tool versions) ranks below the handoff
    // snapshot: it gets only the room the blocks above it leave under the SessionStart cap.
    let local = "";
    try {
      const { loadBudget } = await import("../global/guards/run.mjs");
      const cap = loadBudget().events.SessionStart ?? 12000;
      const used = Buffer.byteLength(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: [...ahead, history].filter(Boolean).join("\n"),
          },
        }),
      );
      const { localContext } = await import("./local_context.js");
      local = await localContext(root, sid, { source: hook.source, room: cap - used - 64 });
    } catch {}
    const block = [...ahead, local, history].filter(Boolean).join("\n");
    if (block) emit("SessionStart", block);
  } else if (mode === "diagnostics") {
    // After an edit, once format-on-edit has formatted the file: its lint/type/syntax
    // findings, the first 40 lines, as context. Silent when clean or no tool is installed.
    if (!EDIT_TOOLS.has(hook.tool_name) || failureQuery(hook)) return;
    const { editDiagnostics } = await import("./edit_diagnostics.js");
    const text = await editDiagnostics(root, hook);
    if (text) emit("PostToolUse", text);
  } else if (mode === "pre-compact") {
    // Before compaction: write what the session knows into state.md, which SessionStart
    // (compact) re-injects. Silent on purpose — Claude Code reads this hook's stdout as
    // instructions for the summary.
    if (!/^(0|false|off|no)$/i.test(String(process.env.FORGE_COMPACT_SNAPSHOT ?? "").trim())) {
      const { writeCompactSnapshot } = await import("./compact_snapshot.js");
      writeCompactSnapshot(root, sid, { transcriptPath: hook.transcript_path });
    }
  } else if (mode === "pre-edit") {
    // A doom loop (the same failure recurring) is the loudest thing to say — it means "stop",
    // so it takes precedence over lesson/risk advice.
    let advisorHint = "";
    try {
      const { doomLoopAdvisorHint } = await import("./advisor.js");
      advisorHint = doomLoopAdvisorHint(root);
    } catch {}
    const loop = doomLoopAdvisory(readSession(root, sid), { advisorHint });
    const advice = loop || (await preEditAdvisory(root, hook.tool_input, today));
    const docs = await staleDocsAdvisory(root, hook.tool_input?.file_path);
    const currency = await currencyAdvisory(root, hook.tool_input?.file_path);
    const { preEditReuse } = await import("./duplicate_gate.js");
    const reuseAdvice = preEditReuse(root, hook.tool_input);
    // A steering message is the person's own word: it leads.
    const steer = await steerNote(root, hook);
    const combined = [steer, advice, docs, currency, reuseAdvice].filter(Boolean).join("\n\n");
    if (combined) emit("PreToolUse", combined);
  } else if (mode === "preflight") {
    // Ambient cognitive substrate: assumption gate + (when an atlas is already cached)
    // model routing, blast-radius, memory, and minimality — surfaced before the agent acts.
    // allowBuild:false keeps it cheap and never writes .forge/ from a hook; advisory only.
    // A subagent's hand-back and a background-task notice go through UserPromptSubmit like a
    // typed prompt. They are reports, not requests: no advisory, no card, no lookups.
    // A slash command is not a task either: bare, it gets no advice (only the harness
    // instruction); with arguments, the advice is about the arguments alone.
    const { promptTask, slashCommand } = await import("./prompt_wrappers.js");
    const known = await knownCommand(root);
    if (typeof hook.prompt === "string" && slashCommand(hook.prompt, known)?.args === "") {
      const instruction = await harnessInstruction(hook);
      if (instruction) emit("UserPromptSubmit", instruction);
      return;
    }
    const task = typeof hook.prompt === "string" ? promptTask(hook.prompt, known) : "";
    if (task) {
      const { intentCard, isDialogueTurn } = await import("./intent.js");
      if (isDialogueTurn(task, hook.intent)) {
        const instruction = await harnessInstruction(hook);
        if (instruction) emit("UserPromptSubmit", instruction);
        return;
      }
      const { enforceDecision, substrateCheck, substrateContext } = await import("./substrate.js");
      const result = substrateCheck(root, task, {
        allowBuild: false,
        sessionId: hook.session_id || null,
      });
      // Best-effort metrics recording — fills the cost dashboard pipeline without
      // blocking the hook. A failing write is silently swallowed.
      try {
        const { record } = await import("./metrics.js");
        // substrateCheck() has no `gate` key — the halt signal is the assumption gate
        // (same source substrate.js recordGate uses: preflight.assumption.shouldAsk).
        // Reading the missing field recorded every prompt as "pass", so the cost
        // dashboard's halt-rate was permanently zero.
        record(root, {
          stage: "gate",
          outcome: result.assumption?.shouldAsk ? "halt" : "pass",
        });
        if (result.route?.key) {
          record(root, { stage: "route", tier: result.route.tier });
        }
      } catch {}
      const gate = enforceDecision(result);
      if (gate.block) {
        process.stdout.write(JSON.stringify({ decision: "block", reason: gate.reason }));
        return;
      }
      // Session evidence trail (fail-safe): the per-prompt goal-drift score feeds the
      // completion gate's CUSUM, and assumptions-proceeded-under are RECORDED — the
      // handoff surfaces them later, so a guess can never silently become a fact.
      try {
        const { getGoal } = await import("./goal.js");
        const goal = getGoal(root);
        if (goal) {
          const { driftIncrement, fileStamps, goalDrift } = await import("./anchor.js");
          const d = goalDrift(root, goal, {
            changed: result.goalAnchor?.changed,
          });
          // The advisory must be measured against the PERSISTED goal, not against this
          // prompt: substrateCheck() compares the working diff to the prompt text, so
          // "ok, now run the tests please" flagged every changed file as drift.
          result.goalAnchor = d;
          // …and the CUSUM series gets the per-checkpoint INCREMENT (what moved since the
          // last prompt), not the cumulative off-goal ratio, which alarmed on one static
          // off-goal file after three idle prompts.
          const stamps = fileStamps(root, d.changed);
          const prev =
            readSession(root, sid)
              .filter((e) => e.type === "drift")
              .at(-1)?.stamps ?? {};
          appendSessionEvent(root, sid, {
            type: "drift",
            score: driftIncrement(d, stamps, prev).score,
            stamps,
          });
        } else if (result.goalAnchor?.drift) {
          // No goal is set, so there is nothing to have drifted FROM.
          result.goalAnchor = { ...result.goalAnchor, drift: false, offGoal: [] };
        }
        const a = result.assumption;
        if (!a.shouldAsk && ((a.missing?.length ?? 0) > 0 || (a.questions?.length ?? 0) > 0))
          appendSessionEvent(root, sid, {
            type: "assumption",
            missing: (a.missing ?? []).map((m) => m.key),
            questions: (a.questions ?? []).slice(0, 3),
          });
      } catch {}
      const advisory = substrateContext(result);
      // Intent protocol card (exemplar k-NN, once per run of the same intent) rides the
      // SAME emit — one hook process must write one JSON object.
      let card = "";
      try {
        card = intentCard(root, sid, task);
      } catch {}
      // Anti-repetition advisory: one line when a prior solved task closely matches this
      // prompt (cache-only ledger read, never a fetch). Kill switch FORGE_DEJA=0.
      let deja = "";
      try {
        const { dejaAdvisory } = await import("./deja.js");
        deja = dejaAdvisory(root, task, today, { parsed: true });
      } catch {}
      // Advisor nudge (Claude Code's advisor tool): one line, only when an advisor is configured
      // and this prompt is a decision point — under-specified, premium-tier, or a risk area.
      let advisorLine = "";
      try {
        const { advisorNudge } = await import("./advisor.js");
        const { resolveRoutePolicy } = await import("./orchestration.js");
        const { riskMatches } = await import("./route_policy.js");
        const risk = riskMatches(task, resolveRoutePolicy(root).riskCategories).length > 0;
        advisorLine = advisorNudge(root, { ...result, risk });
      } catch {}
      const adoption = await autoAdoptionNotice(root, task);
      const evidence = hook.defer_evidence ? "" : await hookEvidence(root, task, result.reuse);
      const combined = [
        await harnessInstruction(hook),
        evidence,
        adoption,
        advisory ? [advisory, advisorLine].filter(Boolean).join("\n") : advisorLine,
        card,
        deja,
      ]
        .filter(Boolean)
        .join("\n\n");
      if (combined) emit("UserPromptSubmit", combined);
    }
  }
}

// ── the plan review gate (spec FR-005, FR-006, FR-013) ─────────────────────────────────────
// Each loads src/plan_gate.js (and through it the review core) only when its event can need
// it, so `capture` and an ordinary prompt pay nothing. Any error is no decision: Claude Code
// then shows its own dialog, which still puts the plan in front of the person.

/** The plan text of an ExitPlanMode call: `plan`, else the file at `planFilePath` when that is
 *  an absolute `.md` path to a regular file of at most PLAN_MAX_BYTES. */
async function planText(input) {
  if (typeof input?.plan === "string") return input.plan;
  const file = input?.planFilePath;
  if (typeof file !== "string" || !file.endsWith(".md")) return "";
  const { isAbsolute } = await import("node:path");
  if (!isAbsolute(file)) return "";
  const { lstatSync, readFileSync } = await import("node:fs");
  const { PLAN_MAX_BYTES } = await import("./plan_review.js");
  const st = lstatSync(file);
  return st.isFile() && st.size <= PLAN_MAX_BYTES ? readFileSync(file, "utf8") : "";
}

/** The policy for this workspace: FORGE_PLAN_REVIEW, else `planReview` in the forge config. */
async function planPolicyFor(gate, root) {
  const { readForgeConfig } = await import("./repo_config.js");
  return gate.planPolicy(process.env, readForgeConfig(root));
}

async function planGate(root, hook) {
  if (hook.tool_name !== "ExitPlanMode" || !hook.session_id) return;
  try {
    const gate = await import("./plan_gate.js");
    const policy = await planPolicyFor(gate, root);
    if (policy === "off") return;
    const d = gate.planGateDecision({
      event: hook,
      policy,
      records: gate.readPlanRecords(root),
      now: Date.now(),
      plan: await planText(hook.tool_input),
      minutes: gate.approvalMinutes(process.env),
    });
    // An approval this call could not spend allows nothing; a review that could not be
    // recorded could never be approved, so it is not denied either.
    if (d.kind === "allow" && !gate.consumeApproval(root, d.consume)) return;
    if ("pending" in d && d.pending) gate.appendPlanRecord(root, d.pending);
    const out = gate.permissionReply(d);
    if (out) process.stdout.write(out);
  } catch {}
}

/** Codex only: `forge hooks run codex Stop` names its agent. Claude Code runs this same guard
 *  from the plugin manifest with no agent named, and a <proposed_plan> block it quotes is
 *  just text there. */
async function planStop(root, hook) {
  const message = hook.last_assistant_message;
  if (hook.agent_host !== "codex") return;
  if (hook.stop_hook_active === true || typeof message !== "string") return;
  if (!message.includes("<proposed_plan>")) return;
  try {
    const gate = await import("./plan_gate.js");
    const policy = await planPolicyFor(gate, root);
    if (policy === "off") return;
    const d = gate.codexStopDecision({
      event: hook,
      policy,
      records: gate.readPlanRecords(root),
      now: Date.now(),
      minutes: gate.approvalMinutes(process.env),
    });
    if ("consume" in d && d.consume) gate.consumeApproval(root, d.consume);
    if ("pending" in d && d.pending) gate.appendPlanRecord(root, d.pending);
    const out = gate.stopReply(d);
    if (out) process.stdout.write(out);
  } catch {}
}

/** The person's `approve` to a pending card in this session: record it, tell the agent. A
 *  subagent's report and a background-task notice arrive as prompts too; they never approve. */
async function planReply(root, hook) {
  const prompt = hook.prompt;
  if (typeof prompt !== "string" || !hook.session_id || !/^\s*approve\b/i.test(prompt)) return;
  try {
    const gate = await import("./plan_gate.js");
    const reply = gate.isApprovalReply(prompt);
    if (!reply) return;
    const now = Date.now();
    // A review older than the approval window is closed: a late `approve` approves nothing.
    const minutes = gate.approvalMinutes(process.env);
    const open = gate
      .pendingReviews(gate.readPlanRecords(root), now, minutes)
      .find((r) => r.session === hook.session_id);
    if (!open) return;
    const rec = gate.recordDecision(root, {
      session: open.session,
      hash: open.hash,
      decision: "approve",
      notes: reply.notes,
      by: "prompt",
      now,
      minutes,
    });
    emit("UserPromptSubmit", gate.approvalContext(rec));
  } catch {}
}

// `context_dropped`: `forge hooks run` marks a payload whose event cannot carry context on its
// host (Cursor's preToolUse, Kimi's post-tool events). A queued steering message or a budget
// nudge is then left for the next event that can show it, instead of being spent unseen.

/** The person's queued steering messages, taken once — or "" (none, or not deliverable here). */
async function steerNote(root, hook) {
  if (hook.context_dropped === true) return "";
  try {
    const { steerContext } = await import("./steer.js");
    return await steerContext(root);
  } catch {
    return "";
  }
}

/** What every tool event says before its own advice: steering first, then the budget. */
async function toolEventNotes(root, sid, hook) {
  const notes = [await steerNote(root, hook)];
  // A budget is per session: with no session id every run would share the "default" count.
  if (hook.session_id)
    try {
      const { sessionBudget } = await import("./session_budget.js");
      notes.push(sessionBudget(root, sid, { deliver: hook.context_dropped !== true }));
    } catch {}
  return notes.filter(Boolean);
}

function emit(hookEventName, additionalContext) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName, additionalContext },
    }),
  );
}

// Advisory before an edit: surface matching lessons (cheap), and — only if none matched —
// a one-line high-risk note from the predictor. Advisory only, never blocks. Low-nag by
// design: nothing is emitted unless there's a real lesson or genuinely high risk.
async function preEditAdvisory(root, input, today) {
  const file = input?.file_path;
  if (!file) return "";
  const { lessonsForContext, recordServedLessons } = await import("./cortex.js");
  const { block, selected } = lessonsForContext(
    root,
    { files: [file], symbols: [], keywords: [file] },
    { nowDay: today, budget: 3 },
  );
  if (selected.length) {
    recordServedLessons(root, selected, { via: "pre-edit", t: today });
    return block; // learned lessons for this file win
  }
  const { riskFor } = await import("./predictor.js");
  const features = await liveEditFeatures(root, file, input, today);
  const { band } = riskFor(features, { mode: "heuristic" });
  return band === "high"
    ? `Forge Cortex — ${file} looks high-risk (${riskReasons(features).join("; ")}). Re-read and check impact before editing.`
    : "";
}

// The predictor's features for a REAL edit (review E2). The hook used to pass only the
// path, so caller_fanout / test_coverage_gap / signature_change / no_caller_update sat at
// 0 and the heuristic topped out at σ(−1.5 + 0.5) = 0.27 — the "high" band (≥ 0.66) could
// never fire. Each signal is cheap and bounded (1.5s per git call, like cortex_features'
// tryExec): one `git grep` for the files that name this module, one `git diff` for the
// working set, and the edit payload itself for the signature check. Outside a git work
// tree nothing is inferred (no test gap, no fan-out): absent evidence never raises risk.
async function liveEditFeatures(root, file, input, today) {
  const { computeFeatures, gitChurn, referencingFiles } = await import("./cortex_features.js");
  const { mergedLessons } = await import("./ledger_read.js");
  const { toPosix } = await import("./util.js");
  const { execFileSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { isAbsolute, join } = await import("node:path");
  const git = (args) => {
    try {
      return execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return "";
    }
  };
  const lines = (out) =>
    out
      .split("\n")
      .map((f) => toPosix(f.trim()))
      .filter(Boolean);
  const abs = isAbsolute(file) ? file : join(root, file);
  const inRepo = git(["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  // One shared rule for "who references this module" (cortex_features.referencingFiles),
  // so the hook and featuresForEdit can never drift on what counts as a caller.
  const { callers, tests } = inRepo ? referencingFiles(root, abs) : { callers: [], tests: [] };
  const inDiff = new Set(lines(git(["diff", "--name-only", "--relative", "HEAD"])));
  const before = () => {
    try {
      return readFileSync(abs, "utf8");
    } catch {
      return ""; // a new file rewrites no declaration
    }
  };
  return computeFeatures(
    { file },
    {
      activeLessons: mergedLessons(root, today).filter((l) => l.status === "active"),
      nowDay: today,
      churnCommits: gitChurn(root, file),
      callerCount: callers.length,
      hasTest: !inRepo || tests.length > 0,
      signatureChange: signatureChanged(input, before),
      callersInDiff: callers.length === 0 || callers.some((f) => inDiff.has(f)),
    },
  );
}

// A declaration header (function / class / def / fn / func, or a const-bound function).
// Rough on purpose — one line, no parser — and only used to ask "does this edit remove or
// rewrite an existing declaration?" (adding a new one breaks no caller).
const DECL_RE =
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s*\w+|class\s+\w+|(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|\w+\s*=>))|^\s*(?:async\s+)?def\s+\w+|^\s*(?:pub(?:\([^)]*\))?\s+)?fn\s+\w+|^\s*func\s+/;
const declarations = (text) =>
  new Set(
    String(text ?? "")
      .split("\n")
      .filter((l) => DECL_RE.test(l))
      .map((l) =>
        l
          .replace(/\s+/g, " ")
          .replace(/\s*\{\s*$/, "")
          .trim(),
      ),
  );

/** Does this Edit / MultiEdit / Write remove or rewrite an existing declaration line? */
function signatureChanged(input, before) {
  const pairs = Array.isArray(input?.edits)
    ? input.edits.map((e) => [e?.old_string, e?.new_string])
    : typeof input?.content === "string"
      ? [[before(), input.content]]
      : [[input?.old_string, input?.new_string]];
  return pairs.some(([was, now]) => {
    const kept = declarations(now);
    return [...declarations(was)].some((d) => !kept.has(d));
  });
}

/** Which features pushed the risk up — the advisory says why, not just "high". */
function riskReasons(f) {
  const out = [];
  if (f.signature_change) out.push("this edit rewrites an existing declaration");
  if (f.no_caller_update) out.push("no file that references it is in the working diff yet");
  if (f.caller_fanout > 0) out.push(`${Math.round(f.caller_fanout * 10)}+ files reference it`);
  if (f.test_coverage_gap) out.push("no test references it");
  if (f.churn >= 0.5) out.push("frequently changed");
  if (f.lesson_match || f.past_mistake_here) out.push("a past mistake matched here");
  return out.length ? out : ["churn / prior mistakes here"];
}

// Docs that reference the file about to change (atlas doc edges, CACHED graph only —
// a hook never builds). The end-to-end nudge: a code edit carries its docs with it.
async function staleDocsAdvisory(root, file) {
  if (!file || file.endsWith(".md")) return "";
  try {
    const { load, impact } = await import("./atlas.js");
    const atlas = load(root);
    if (!atlas) return "";
    // root + separator, not a bare prefix: '/home/u/repo' must not strip '/home/u/repository'.
    const rel =
      file.startsWith(`${root}/`) || file.startsWith(`${root}\\`)
        ? file.slice(root.length + 1)
        : file;
    const docs = impact(atlas, rel, { maxHops: 2 }).impactedFiles.filter((f) => f.endsWith(".md"));
    if (!docs.length) return "";
    return `Forge impact — docs that reference ${rel}: ${docs.slice(0, 5).join(", ")}. If this change alters behavior, update them in the same pass (\`forge impact ${rel}\` for the full list).`;
  } catch {
    return "";
  }
}

// Dependency-currency advisory before an edit: if the file imports a dep the last `forge
// radar` scan put in "hold" (deprecated / critical advisory), say so. CACHE-ONLY — a hook
// never fetches. Kill switch FORGE_RADAR=0. Fail-safe like everything else here.
async function currencyAdvisory(root, file) {
  if (!file) return "";
  try {
    const { radarAdvisory } = await import("./radar.js");
    return radarAdvisory(root, file);
  } catch {
    return "";
  }
}

main()
  .catch((err) => {
    if (process.env.FORGE_DEBUG === "1")
      process.stderr.write(`forge cortex: ${err?.message ?? err}\n`);
  })
  .finally(() => process.exit(0));

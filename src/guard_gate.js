// GUARD (Zhang, Kang, Ming, Chen, Yu, Zhuang, Lee — Google Cloud; arXiv 2611.23476):
// grader-free evolution of an agent's harness (rules, skills, memory) without weight updates.
// Self-editing without an external grader conflates what an edit newly BROKE with what remains
// UNSOLVED, so harnesses oscillate, forget and bloat. GUARD's fix, implemented here as pure
// functions over recorded self-check results (no model is called):
//   - each task is decomposed into pre-execution self-checks: atomic binary predicates, each
//     graded 0/1 per trajectory (Eq. 2 scores a trajectory);
//   - directional regret (Eq. 3-4) separates a check an edit newly broke (priority 2) from one
//     still unsolved (1) and one mastered (0) — mastered rules are pinned;
//   - parallel candidate playbooks are ranked by critic-free group-relative fitness (Eq. 8);
//   - the Soft-HURT gate (Eq. 11-13) promotes the winner only when its gain on the gated buffer
//     outweighs its regressions, so the buffer score never goes down (Theorem 1).
// Values marked "paper" are the paper's; "example" ones come from its appendix example.

/** Gate and fitness parameters. */
export const GUARD_DEFAULTS = Object.freeze({
  deltaNoise: 15, // paper §C.1: a per-task score change under this is noise (scores are 0-100)
  hMax: 1, // appendix: at most this many regressed tasks
  muMin: 1.5, // appendix: minimum mean gain when any task regressed
  beta: 3.5, // example: penalty per regressed task (beta > gamma)
  gamma: 1.5, // example: reward per improved task
});

/**
 * Eq. 2 — a trajectory's self-review score. `checks` maps check id → 0/1 (anything else counts
 * as a failed check: an unparseable verdict is a failure). `blocking` marks a sandbox error.
 * @param {{checks: Record<string, any>, blocking?: boolean}} t
 * @returns {{S: number, strict: number}} both 0-100
 */
export function trajectoryScore(t) {
  const ids = Object.keys(t?.checks ?? {});
  if (!ids.length) return { S: 0, strict: 0 };
  const passed = ids.filter((id) => t.checks[id] === 1 || t.checks[id] === true).length;
  const S = (100 * passed) / ids.length;
  const strict = t.blocking ? 0 : passed === ids.length ? 100 : S / 2;
  return { S, strict };
}

/** Eq. 7 — a task's scores under one playbook: the mean over its replicate trajectories. */
export function taskScore(rollouts) {
  const rs = (rollouts ?? []).map(trajectoryScore);
  if (!rs.length) return { S: 0, strict: 0 };
  return {
    S: rs.reduce((a, r) => a + r.S, 0) / rs.length,
    strict: rs.reduce((a, r) => a + r.strict, 0) / rs.length,
  };
}

/** Eq. 3 — obey(c; W): the fraction of trajectories that graded check c and passed it. */
export function obey(runs, check) {
  let graded = 0,
    passed = 0;
  for (const rollouts of Object.values(runs ?? {}))
    for (const t of rollouts ?? [])
      if (t?.checks && Object.hasOwn(t.checks, check)) {
        graded++;
        if (t.checks[check] === 1 || t.checks[check] === true) passed++;
      }
  return graded ? passed / graded : null;
}

/**
 * Eq. 4 — directional regret per check, comparing the previous playbook's runs (W_{t-2}) with
 * the current one's (W_{t-1}). hurt = max(0, obey_prev − obey_curr); gap = 1 − obey_curr;
 * priority = hurt + gap ∈ [0, 2]. hurt is 0 in round 1 or when a check was not graded under
 * both. Lists are sorted by priority, ties by hurt.
 * @param {Record<string, any[]>|null} prev task → rollouts under W_{t-2} (null in round 1)
 * @param {Record<string, any[]>} curr task → rollouts under W_{t-1}
 */
export function directionalRegret(prev, curr) {
  const checks = new Set();
  for (const rollouts of Object.values(curr ?? {}))
    for (const t of rollouts ?? []) for (const id of Object.keys(t?.checks ?? {})) checks.add(id);
  const rows = [...checks].sort().map((check) => {
    const now = obey(curr, check);
    const before = prev ? obey(prev, check) : null;
    const hurt = before == null || now == null ? 0 : Math.max(0, before - now);
    const gap = now == null ? 0 : 1 - now;
    return { check, obeyPrev: before, obey: now, hurt, gap, priority: hurt + gap };
  });
  const order = (a, b) =>
    b.priority - a.priority || b.hurt - a.hurt || a.check.localeCompare(b.check);
  return {
    regressed: rows.filter((r) => r.hurt > 0).sort(order),
    unsolved: rows.filter((r) => r.hurt === 0 && r.gap > 0).sort(order),
    // Pinned: obeyed everywhere and not hurt. The proposer must not overwrite these.
    mastered: rows.filter((r) => r.priority === 0).sort(order),
  };
}

/** Q± — the buffer tasks a candidate moved by more than the noise band, up or down. */
export function movedTasks(candidate, incumbent, deltaNoise = GUARD_DEFAULTS.deltaNoise) {
  const up = [],
    down = [];
  for (const q of Object.keys(incumbent ?? {})) {
    const d = taskScore(candidate?.[q]).S - taskScore(incumbent[q]).S;
    if (d > deltaNoise) up.push(q);
    else if (-d > deltaNoise) down.push(q);
  }
  return { up, down };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
/** Mean S and mean strict score over the gated buffer. */
export function bufferScore(runs) {
  const qs = Object.keys(runs ?? {});
  return {
    S: mean(qs.map((q) => taskScore(runs[q]).S)),
    strict: mean(qs.map((q) => taskScore(runs[q]).strict)),
  };
}

/**
 * Eq. 8 — critic-free group-relative fitness over M ≥ 2 candidate playbooks, each scored on the
 * same gated buffer as the incumbent. Perf = S̄strict + S̄/4; R = Perf − β|Q⁻| + γ|Q⁺|;
 * Â = (R − μ_R) / (σ_R + 1e-6). Â only ranks: the winner is argmax R (no gradient step).
 * @param {Record<string, Record<string, any[]>>} candidates id → task → rollouts
 * @param {Record<string, any[]>} incumbent task → rollouts
 */
export function groupFitness(candidates, incumbent, opts = {}) {
  const { beta, gamma, deltaNoise } = { ...GUARD_DEFAULTS, ...opts };
  if (!(beta > gamma && gamma >= 0)) throw new Error("GUARD needs beta > gamma >= 0");
  const ids = Object.keys(candidates ?? {});
  if (ids.length < 2) throw new Error("GUARD compares at least two candidate playbooks per round");
  const rows = ids.map((id) => {
    const b = bufferScore(candidates[id]);
    const { up, down } = movedTasks(candidates[id], incumbent, deltaNoise);
    const perf = b.strict + b.S / 4;
    return { id, perf, R: perf - beta * down.length + gamma * up.length, A: 0, up, down };
  });
  const mu = mean(rows.map((r) => r.R));
  const sigma = Math.sqrt(mean(rows.map((r) => (r.R - mu) ** 2))) + 1e-6;
  for (const r of rows) r.A = (r.R - mu) / sigma;
  rows.sort((a, b) => b.R - a.R || a.id.localeCompare(b.id));
  // ContrastEvolve (Eq. 9): the best and the worst other candidate form the next round's pair.
  return { winner: rows[0].id, contrast: { plus: rows[0].id, minus: rows.at(-1).id }, rows };
}

/**
 * Eq. 11-13 — the Soft-HURT gate. Hurt is the regressed tasks' total loss over the whole buffer
 * size. Admit iff |Q⁻| ≤ h_max, at least one task improved whenever any regressed, and the mean
 * gain exceeds max(Hurt, μ_min·[|Q⁻| > 0]).
 * @param {Record<string, any[]>} candidate task → rollouts under the winning candidate
 * @param {Record<string, any[]>} incumbent task → rollouts under W_{t-1}
 */
export function softHurtGate(candidate, incumbent, opts = {}) {
  const { deltaNoise, hMax, muMin } = { ...GUARD_DEFAULTS, ...opts };
  const qs = Object.keys(incumbent ?? {});
  if (!qs.length) throw new Error("The gated buffer is empty");
  const missing = qs.filter((q) => !candidate?.[q]?.length);
  if (missing.length)
    throw new Error(`The candidate was not run on buffer task(s): ${missing.join(", ")}`);
  const { up, down } = movedTasks(candidate, incumbent, deltaNoise);
  const hurt =
    down.reduce((a, q) => a + (taskScore(incumbent[q]).S - taskScore(candidate[q]).S), 0) /
    qs.length;
  const gain = bufferScore(candidate).S - bufferScore(incumbent).S;
  const floor = Math.max(hurt, down.length ? muMin : 0);
  const reasons = [];
  if (down.length > hMax) reasons.push(`${down.length} task(s) regressed (h_max ${hMax})`);
  if (down.length && !up.length) reasons.push("tasks regressed and none improved");
  if (!(gain > floor))
    reasons.push(`mean gain ${gain.toFixed(2)} does not exceed ${floor.toFixed(2)}`);
  return {
    admit: reasons.length === 0,
    gain: Math.round(gain * 100) / 100,
    hurt: Math.round(hurt * 100) / 100,
    improved: up,
    regressed: down,
    reasons,
  };
}

// forge sprint — a three-agent app harness (Anthropic, "Harness design for long-running
// application development"): a PLANNER expands 1–4 sentences into a product spec split into
// sprints; before any code, the GENERATOR and the EVALUATOR agree a sprint contract in a file;
// the generator builds that sprint and commits; the evaluator — never the generator — clicks
// through the running app and grades it against the contract and four hard thresholds.
//
// The agents run in the host (Claude Code crew: planner, generator, evaluator). This module is
// the deterministic gate between them. It never asks a model anything; it refuses:
//   - a spec with implementation details (product level only) or a feature in no sprint;
//   - code before a contract both roles signed, at the same version, unchanged since;
//   - a hand-off that is not a new, clean commit;
//   - a grade that is not the evaluator's, for another commit or contract, that skips a
//     criterion, cites a bug at a file:line that does not exist, or edits the code it grades;
//   - any sprint whose score on any dimension is under the bar (feedback goes back);
//   - any work past the time or spend budget.
// State lives in .forge/app/ (state.json + the files the agents hand each other).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";

export const DIMENSIONS = Object.freeze(["depth", "functionality", "design", "code"]);
const KINDS = new Set(["ui", "api", "db", "code"]);
const REL_DIR = join(".forge", "app");

export const appDir = (root) => join(root, REL_DIR);
const statePath = (root) => join(appDir(root), "state.json");
const sprintDir = (root, n) => join(appDir(root), "sprints", String(n));
export const specPath = (root) => join(appDir(root), "spec.md");
export const contractPath = (root, n) => join(sprintDir(root, n), "contract.md");
const sha = (s) => createHash("sha256").update(s).digest("hex");

function writeAtomic(file, text) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}
export function readSprintState(root) {
  return existsSync(statePath(root)) ? JSON.parse(readFileSync(statePath(root), "utf8")) : null;
}
function saveState(root, state) {
  writeAtomic(statePath(root), `${JSON.stringify(state, null, 2)}\n`);
  writeAtomic(join(appDir(root), "progress.md"), renderProgress(state));
}
function need(root) {
  const s = readSprintState(root);
  if (!s) throw new Error("No app harness here: run `forge sprint init` first");
  return s;
}

// ── git ───────────────────────────────────────────────────────────────────────────────

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args[0]} failed: ${(r.stderr || "").trim().slice(0, 200)}`);
  return r.stdout.trim();
}
/** HEAD and whether the tree is clean outside the harness's own folder. */
export function gitState(root) {
  const head = git(root, ["rev-parse", "HEAD"]);
  const dirty = git(root, [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ".",
    `:(exclude)${REL_DIR.replaceAll("\\", "/")}`,
  ]);
  return { head, clean: dirty === "" };
}

// ── 1. brief ──────────────────────────────────────────────────────────────────────────

const sentences = (t) =>
  t
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Start an app harness: the three blanks of the prompt, plus the use limits.
 * @param {string} root
 * @param {{app: string, stack: string, bar?: number, budgetUsd?: number, budgetHours?: number,
 *   maxAttempts?: number, now?: number}} input
 */
export function initSprintHarness(
  root,
  { app, stack, bar = 7, budgetUsd, budgetHours, maxAttempts = 5, now = Date.now() },
) {
  if (readSprintState(root))
    throw new Error("An app harness already exists here (.forge/app/state.json)");
  if (typeof app !== "string" || !app.trim() || app.length > 1000)
    throw new Error("Describe the app in 1-4 sentences");
  const n = sentences(app.trim()).length;
  if (n < 1 || n > 4) throw new Error(`Describe the app in 1-4 sentences (got ${n})`);
  if (typeof stack !== "string" || !stack.trim() || stack.length > 200)
    throw new Error("Name the stack");
  if (!Number.isFinite(bar) || bar < 1 || bar > 10)
    throw new Error("The quality bar is a score from 1 to 10");
  for (const [k, v] of /** @type {[string, number|undefined][]} */ ([
    ["budgetUsd", budgetUsd],
    ["budgetHours", budgetHours],
  ]))
    if (v !== undefined && !(Number.isFinite(v) && v > 0)) throw new Error(`Invalid ${k}`);
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20)
    throw new Error("maxAttempts is 1-20");
  gitState(root); // a git repository is required: the generator commits every sprint
  const state = {
    version: 1,
    app: app.trim(),
    stack: stack.trim(),
    bar,
    budget: { usd: budgetUsd ?? null, hours: budgetHours ?? null },
    maxAttempts,
    startedAt: new Date(now).toISOString(),
    spec: null,
    sprints: {},
  };
  writeAtomic(
    join(appDir(root), "brief.md"),
    [
      `# Brief`,
      "",
      `App: ${state.app}`,
      `Stack: ${state.stack}`,
      `Quality bar: ${bar}/10 on ${DIMENSIONS.join(", ")}`,
      "",
    ].join("\n"),
  );
  saveState(root, state);
  return state;
}

// ── 2. spec (planner) ─────────────────────────────────────────────────────────────────

const FILE_REF =
  /\b[\w.-]+\.(?:m?[jt]sx?|py|rb|go|rs|java|kt|sql|css|scss|html|vue|svelte|json|ya?ml)\b/i;

/**
 * Parse the planner's spec: `## Sprint <n>: title` sections listing `- F<k>: feature` lines.
 * Product level only: code fences, file names and the stack's own words are refused.
 * @param {string} text
 * @param {string} stack
 */
export function parseSpec(text, stack = "") {
  const problems = [];
  const sprints = [];
  let current = null;
  let fence = false;
  const stackWords = stack
    .split(/[\s,·/+|]+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 3);
  for (const [i, raw] of String(text).split("\n").entries()) {
    const line = raw.trim();
    const where = `spec.md:${i + 1}`;
    if (line.startsWith("```")) {
      fence = !fence;
      problems.push(`${where}: code block — keep the spec at product level`);
      continue;
    }
    if (fence) continue;
    const s = line.match(/^##\s+Sprint\s+(\d+)\b/i);
    if (s) {
      current = { n: Number(s[1]), title: line.replace(/^##\s+/, ""), features: [] };
      sprints.push(current);
      continue;
    }
    const f = line.match(/^[-*]\s*F(\d+)\s*[:.)-]\s*(.+)$/);
    if (f) {
      if (!current) problems.push(`${where}: feature F${f[1]} is in no sprint`);
      else current.features.push({ id: `F${f[1]}`, text: f[2].slice(0, 400) });
    }
    if (FILE_REF.test(line)) problems.push(`${where}: names a file — implementation detail`);
    const lower = line.toLowerCase();
    const word = stackWords.find((w) =>
      new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower),
    );
    if (word) problems.push(`${where}: names the stack ("${word}") — implementation detail`);
  }
  if (!sprints.length) problems.push("spec.md: no `## Sprint <n>` sections");
  sprints.forEach((s, i) => {
    if (s.n !== i + 1)
      problems.push(`spec.md: sprints must be numbered 1..N in order (found Sprint ${s.n})`);
    if (!s.features.length)
      problems.push(`spec.md: Sprint ${s.n} has no \`- F<k>: feature\` lines`);
  });
  const ids = sprints.flatMap((s) => s.features.map((f) => f.id));
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) problems.push(`spec.md: feature ${dup} appears twice`);
  if (ids.length > 40) problems.push(`spec.md: ${ids.length} features — keep it to 40`);
  if (sprints.length > 20) problems.push(`spec.md: ${sprints.length} sprints — keep it to 20`);
  return { sprints, features: ids.length, problems };
}

/** Accept the planner's spec. Sprints already contracted keep their features. */
export function acceptSpec(root) {
  const state = need(root);
  if (!existsSync(specPath(root)))
    throw new Error(`The planner has not written ${REL_DIR}/spec.md`);
  const text = readFileSync(specPath(root), "utf8");
  const parsed = parseSpec(text, state.stack);
  if (parsed.problems.length) return { ok: false, problems: parsed.problems };
  for (const [n, sp] of Object.entries(state.sprints)) {
    if (!sp.contract) continue;
    const now = parsed.sprints.find((s) => String(s.n) === n);
    if (!now || now.features.map((f) => f.id).join() !== sp.features.join())
      return {
        ok: false,
        problems: [`spec.md: Sprint ${n} already has a contract; its features cannot change`],
      };
  }
  state.spec = {
    hash: sha(text),
    features: parsed.features,
    sprints: parsed.sprints.length,
    acceptedAt: new Date().toISOString(),
  };
  for (const s of parsed.sprints) {
    const prior = state.sprints[s.n];
    state.sprints[s.n] = prior?.contract
      ? prior
      : {
          features: s.features.map((f) => f.id),
          titles: Object.fromEntries(s.features.map((f) => [f.id, f.text])),
          status: "planned",
          attempts: [],
        };
  }
  for (const n of Object.keys(state.sprints))
    if (!parsed.sprints.some((s) => String(s.n) === n)) delete state.sprints[n];
  saveState(root, state);
  return { ok: true, sprints: parsed.sprints.length, features: parsed.features };
}

// ── 3. contract (generator ⇄ evaluator) ──────────────────────────────────────────────

/**
 * Parse a sprint contract: `Version: <v>`, `Features: F1, F2`, criteria lines
 * `- C<k> [ui|api|db|code]: <what> — test: <how>`, and `Agreed-by: generator v<v>` /
 * `Agreed-by: evaluator v<v>` lines.
 */
export function parseContract(text) {
  const problems = [];
  const version = Number(text.match(/^\s*Version:\s*(\d+)\s*$/im)?.[1]);
  if (!Number.isSafeInteger(version) || version < 1)
    problems.push("contract.md: missing `Version: <n>`");
  const features = (text.match(/^\s*Features:\s*(.+)$/im)?.[1] ?? "")
    .split(/[\s,]+/)
    .filter((x) => /^F\d+$/.test(x));
  const criteria = [];
  for (const [i, raw] of text.split("\n").entries()) {
    const m = raw.trim().match(/^[-*]\s*(C\d+)\s*\[(\w+)\]\s*:\s*(.+)$/);
    if (!m) continue;
    const [, id, kind, body] = m;
    const test = body.match(/\btest:\s*(.+)$/i)?.[1]?.trim();
    if (!KINDS.has(kind.toLowerCase()))
      problems.push(`contract.md:${i + 1}: ${id} kind must be ui, api, db or code`);
    if (!test)
      problems.push(`contract.md:${i + 1}: ${id} says what, not how it is tested ("— test: …")`);
    criteria.push({ id, kind: kind.toLowerCase(), text: body.slice(0, 400) });
  }
  const ids = criteria.map((c) => c.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) problems.push(`contract.md: ${dup} appears twice`);
  const agreed = {};
  for (const m of text.matchAll(/^\s*Agreed-by:\s*(generator|evaluator)\s+v(\d+)\s*$/gim))
    agreed[m[1].toLowerCase()] = Number(m[2]);
  return { version, features, criteria, agreed, problems };
}

/** Check a sprint's contract; once both roles sign the current version, lock it by hash. */
export function checkContract(root, n) {
  const state = need(root);
  const sp = state.sprints[n];
  if (!sp) throw new Error(`No sprint ${n} in the spec`);
  if (sp.status === "passed") throw new Error(`Sprint ${n} already passed`);
  const file = contractPath(root, n);
  if (!existsSync(file))
    return { ok: false, agreed: false, problems: [`No ${REL_DIR}/sprints/${n}/contract.md yet`] };
  const text = readFileSync(file, "utf8");
  const c = parseContract(text);
  const problems = [...c.problems];
  if ([...c.features].sort().join() !== [...sp.features].sort().join())
    problems.push(`contract.md: Features must be exactly this sprint's: ${sp.features.join(", ")}`);
  if (c.criteria.length < sp.features.length)
    problems.push(
      `contract.md: ${c.criteria.length} criteria for ${sp.features.length} features — at least one each`,
    );
  const waiting = ["generator", "evaluator"].filter((r) => c.agreed[r] !== c.version);
  if (problems.length) return { ok: false, agreed: false, problems };
  if (waiting.length) return { ok: true, agreed: false, version: c.version, waiting };
  const hash = sha(text);
  if (sp.contract?.hash !== hash) {
    sp.contract = {
      hash,
      version: c.version,
      criteria: c.criteria.map((x) => x.id),
      agreedAt: new Date().toISOString(),
      // "Before any code is written": the commit the sprint starts from.
      baseCommit: gitState(root).head,
    };
    sp.status = "contracted";
    delete sp.built;
    saveState(root, state);
  }
  return { ok: true, agreed: true, version: c.version, hash, criteria: c.criteria.length };
}

function contractIntact(root, n, sp) {
  if (!sp.contract) return false;
  const file = contractPath(root, n);
  return existsSync(file) && sha(readFileSync(file, "utf8")) === sp.contract.hash;
}

// ── 4. hand-off (generator) ──────────────────────────────────────────────────────────

/** The generator hands a sprint to QA: a new, clean commit built against the agreed contract. */
export function handOff(root, n) {
  const state = need(root);
  const sp = state.sprints[n];
  if (!sp) throw new Error(`No sprint ${n}`);
  if (!["contracted", "failed"].includes(sp.status))
    throw new Error(`Sprint ${n} is ${sp.status}: nothing to hand off`);
  if (!contractIntact(root, n, sp))
    throw new Error(
      `Sprint ${n}'s contract changed since it was agreed: both roles sign again (forge sprint contract ${n})`,
    );
  const { head, clean } = gitState(root);
  if (!clean) throw new Error("Commit the sprint first: the tree has uncommitted changes");
  if (head === sp.contract.baseCommit)
    throw new Error("No commit since the contract was agreed: build the sprint first");
  if (sp.attempts.some((a) => a.commit === head))
    throw new Error("This commit was already graded: fix the feedback and commit again");
  sp.built = { commit: head, at: new Date().toISOString() };
  sp.status = "built";
  saveState(root, state);
  return { sprint: Number(n), commit: head };
}

// ── 5. grade (evaluator) and hard thresholds ─────────────────────────────────────────

function bugProblem(root, bug) {
  if (
    !bug ||
    typeof bug.file !== "string" ||
    typeof bug.summary !== "string" ||
    !bug.summary.trim()
  )
    return "each bug needs file, line and summary";
  const rel = normalize(bug.file);
  if (isAbsolute(rel) || rel.startsWith(".."))
    return `bug file ${bug.file} is outside the repository`;
  const abs = join(root, rel);
  if (relative(root, abs).startsWith("..") || !existsSync(abs))
    return `bug cites ${bug.file}, which does not exist`;
  const lines = readFileSync(abs, "utf8").split("\n").length;
  if (!Number.isSafeInteger(bug.line) || bug.line < 1 || bug.line > lines)
    return `bug cites ${bug.file}:${bug.line}, but the file has ${lines} lines`;
  return null;
}

/**
 * Validate the evaluator's report and decide the sprint. Pure apart from the file checks.
 * @param {string} root
 * @param {any} state
 * @param {string|number} n
 * @param {any} r the report
 */
export function judgeReport(root, state, n, r) {
  const sp = state.sprints[n];
  const problems = [];
  if (r?.role !== "evaluator")
    problems.push('the report must come from the evaluator (role: "evaluator") — no self-grading');
  if (Number(r?.sprint) !== Number(n))
    problems.push(`the report is for sprint ${r?.sprint}, not ${n}`);
  if (
    typeof r?.commit !== "string" ||
    r.commit.length < 7 ||
    !sp.built?.commit.startsWith(r.commit)
  )
    problems.push("the report grades a different commit than the one handed off");
  if (
    typeof r?.contract !== "string" ||
    r.contract.length < 12 ||
    !sp.contract?.hash.startsWith(r.contract)
  )
    problems.push("the report grades a different contract than the one agreed");
  const results = Array.isArray(r?.criteria) ? r.criteria : [];
  const byId = new Map(results.map((c) => [c?.id, c]));
  for (const id of sp.contract?.criteria ?? []) {
    const c = byId.get(id);
    if (!c) problems.push(`criterion ${id} was not graded`);
    else if (typeof c.pass !== "boolean" || typeof c.evidence !== "string" || !c.evidence.trim())
      problems.push(`criterion ${id} needs pass (true/false) and the evidence observed`);
  }
  for (const id of byId.keys())
    if (!sp.contract?.criteria.includes(id))
      problems.push(`criterion ${id} is not in the contract`);
  const bugs = Array.isArray(r?.bugs) ? r.bugs : [];
  for (const b of bugs) {
    const p = bugProblem(root, b);
    if (p) problems.push(p);
  }
  const failed = results.filter((c) => c?.pass === false).map((c) => c.id);
  for (const id of failed)
    if (!bugs.some((b) => b?.criterion === id))
      problems.push(`failed criterion ${id} has no bug filed with file:line`);
  const scores = {};
  for (const d of DIMENSIONS) {
    const v = r?.scores?.[d];
    if (!Number.isFinite(v) || v < 0 || v > 10) problems.push(`score ${d} must be 0-10`);
    else scores[d] = v;
  }
  if (problems.length) return { valid: false, problems };
  const low = DIMENSIONS.filter((d) => scores[d] < state.bar);
  return {
    valid: true,
    pass: failed.length === 0 && low.length === 0,
    failed,
    low,
    scores,
    bugs: bugs.map((b) => ({
      file: normalize(b.file).replaceAll("\\", "/"),
      line: b.line,
      summary: String(b.summary).slice(0, 400),
      criterion: b.criterion ?? null,
    })),
  };
}

/** Record the evaluator's grade. A sprint passes only with every criterion and every score at the bar. */
export function gradeSprint(root, n, report) {
  const state = need(root);
  const sp = state.sprints[n];
  if (!sp) throw new Error(`No sprint ${n}`);
  if (sp.status !== "built")
    throw new Error(`Sprint ${n} is ${sp.status}: only a handed-off sprint is graded`);
  if (!contractIntact(root, n, sp))
    throw new Error(`Sprint ${n}'s contract changed since it was agreed`);
  const { head, clean } = gitState(root);
  // The evaluator grades exactly what was handed off, and fixes nothing itself.
  if (head !== sp.built.commit || !clean)
    throw new Error("The code changed since the hand-off: the evaluator grades, it does not edit");
  const v = judgeReport(root, state, n, report);
  if (!v.valid) return { recorded: false, problems: v.problems };
  const attempt = sp.attempts.length + 1;
  writeAtomic(
    join(sprintDir(root, n), `qa-${attempt}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  sp.attempts.push({
    attempt,
    commit: sp.built.commit,
    pass: v.pass,
    scores: v.scores,
    failed: v.failed,
    low: v.low,
    bugs: v.bugs.length,
    at: new Date().toISOString(),
  });
  sp.status = v.pass ? "passed" : "failed";
  if (v.pass) sp.passedAt = new Date().toISOString();
  else writeAtomic(join(sprintDir(root, n), "feedback.md"), renderFeedback(state, n, report, v));
  saveState(root, state);
  return {
    recorded: true,
    sprint: Number(n),
    attempt,
    pass: v.pass,
    scores: v.scores,
    failed: v.failed,
    low: v.low,
    feedback: v.pass ? null : `${REL_DIR}/sprints/${n}/feedback.md`,
  };
}

function renderFeedback(state, n, report, v) {
  const out = [`# Sprint ${n} feedback (attempt ${state.sprints[n].attempts.length})`, ""];
  if (v.low.length)
    out.push(
      `Under the bar (${state.bar}/10): ${v.low.map((d) => `${d} ${v.scores[d]}`).join(", ")}`,
      "",
    );
  if (v.failed.length) {
    out.push("## Failed criteria", "");
    for (const id of v.failed) {
      const c = report.criteria.find((x) => x.id === id);
      out.push(`- ${id}: ${String(c.evidence).slice(0, 600)}`);
    }
    out.push("");
  }
  if (v.bugs.length) {
    out.push("## Bugs", "");
    for (const b of v.bugs)
      out.push(`- ${b.file}:${b.line}${b.criterion ? ` (${b.criterion})` : ""} — ${b.summary}`);
    out.push("");
  }
  if (typeof report.notes === "string" && report.notes.trim())
    out.push("## Notes", "", report.notes.slice(0, 2000), "");
  return out.join("\n");
}

// ── 6. the loop, time and the use limit ──────────────────────────────────────────────

/**
 * Where the run stands: elapsed time, estimated spend and the budget.
 * @param {any} state
 * @param {{now?: number, spendUsd?: number|null}} [opts]
 */
export function usage(state, { now = Date.now(), spendUsd = null } = {}) {
  const hours = (now - Date.parse(state.startedAt)) / 3600000;
  const overHours = state.budget.hours != null && hours >= state.budget.hours;
  const overUsd = state.budget.usd != null && spendUsd != null && spendUsd >= state.budget.usd;
  return {
    hours: Math.round(hours * 100) / 100,
    spendUsd: spendUsd == null ? null : Math.round(spendUsd * 100) / 100,
    budget: state.budget,
    over: overHours ? "time" : overUsd ? "spend" : null,
  };
}

/**
 * The next move in the loop: plan · contract · build · grade · fix · done · stop.
 * @param {string} root
 * @param {{now?: number, spendUsd?: number|null}} [opts]
 */
export function nextStep(root, opts = {}) {
  const state = readSprintState(root);
  if (!state)
    return {
      action: "init",
      detail: 'forge sprint init "<app in 1-4 sentences>" --stack "<stack>" --bar <1-10>',
    };
  const use = usage(state, opts);
  const order = Object.keys(state.sprints)
    .map(Number)
    .sort((a, b) => a - b);
  if (state.spec && order.length && order.every((n) => state.sprints[n].status === "passed"))
    return { action: "done", detail: "every feature in the spec passed", usage: use };
  if (use.over) return { action: "stop", detail: `over the ${use.over} budget`, usage: use };
  if (!state.spec)
    return {
      action: "plan",
      detail: `planner writes ${REL_DIR}/spec.md, then forge sprint spec`,
      usage: use,
    };
  for (const n of order) {
    const sp = state.sprints[n];
    if (sp.status === "passed") continue;
    if (!sp.contract || !contractIntact(root, n, sp))
      return {
        action: "contract",
        sprint: n,
        detail: `generator and evaluator agree ${REL_DIR}/sprints/${n}/contract.md, then forge sprint contract ${n}`,
        usage: use,
      };
    if (sp.status === "contracted")
      return {
        action: "build",
        sprint: n,
        detail: `generator builds sprint ${n}, commits, then forge sprint built ${n}`,
        usage: use,
      };
    if (sp.status === "built")
      return {
        action: "grade",
        sprint: n,
        detail: `evaluator grades commit ${sp.built.commit.slice(0, 12)}, then forge sprint grade ${n} <report.json>`,
        usage: use,
      };
    if (sp.status === "failed") {
      if (sp.attempts.length >= state.maxAttempts)
        return {
          action: "stop",
          sprint: n,
          detail: `sprint ${n} failed ${sp.attempts.length} times: a person decides`,
          usage: use,
        };
      return {
        action: "fix",
        sprint: n,
        detail: `generator fixes ${REL_DIR}/sprints/${n}/feedback.md, commits, then forge sprint built ${n}`,
        usage: use,
      };
    }
  }
  return { action: "plan", detail: "the spec has no open sprint", usage: use };
}

/** progress.md: what every sprint did, and what the run cost so far. */
export function renderProgress(state, { now = Date.now(), spendUsd = null } = {}) {
  const use = usage(state, { now, spendUsd });
  const rows = Object.entries(state.sprints).map(([n, sp]) => {
    const last = sp.attempts.at(-1);
    const scores = last ? DIMENSIONS.map((d) => `${d[0]}${last.scores[d]}`).join(" ") : "—";
    return `| ${n} | ${sp.features.join(", ")} | ${sp.status} | ${sp.attempts.length} | ${scores} | ${sp.built?.commit?.slice(0, 8) ?? "—"} |`;
  });
  return [
    "# Progress",
    "",
    `App: ${state.app}`,
    `Bar: ${state.bar}/10 on ${DIMENSIONS.join(", ")} · started ${state.startedAt}`,
    `Elapsed: ${use.hours} h${state.budget.hours ? ` of ${state.budget.hours} h` : ""} · spend: ${use.spendUsd == null ? "see forge sprint status" : `$${use.spendUsd}`}${state.budget.usd ? ` of $${state.budget.usd}` : ""}`,
    "",
    "| sprint | features | status | attempts | last scores | commit |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

/** The whole run: sprints, attempts, time and estimated spend against the budget. */
export function sprintStatus(root, opts = {}) {
  const state = need(root);
  const use = usage(state, opts);
  return {
    app: state.app,
    stack: state.stack,
    bar: state.bar,
    usage: use,
    next: nextStep(root, opts),
    sprints: Object.entries(state.sprints).map(([n, sp]) => ({
      sprint: Number(n),
      features: sp.features,
      status: sp.status,
      attempts: sp.attempts.length,
      lastScores: sp.attempts.at(-1)?.scores ?? null,
      contractVersion: sp.contract?.version ?? null,
    })),
  };
}

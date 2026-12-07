// forge imagine — the consequence simulator ĉ = g(a, C) (paper Eq. 4;
// docs/plans/substrate-v2/06-faculties-and-mechanisms.md §2). The atlas gives the
// exact-structure half: entities → blast radius → predicted breaks with confidence.
// This module adds impacted-test SELECTION — the minimal dry-run suite that makes
// pre-action simulation affordable at all (minutes → seconds vs "run everything") —
// and the isolated-checkout runner (spec §2.2) that EXECUTES that suite: dryRun()
// checks out HEAD into an ephemeral, detached `git worktree`, runs the suite there, parses
// the TAP summary, and always discards the checkout. Selection stays useful on its own as
// "run these, in this order"; dryRun turns the prediction into measured evidence.
//
// What the worktree is NOT (review A05): a security sandbox. A git worktree isolates the
// CHECKOUT — the files the tests see — and nothing else. Process confinement is a separate
// layer, delegated to an installed sandbox runtime (src/sandbox.js): when `srt` is on the
// PATH the suite runs inside it with the network denied, writes limited to the throwaway
// checkout and credential stores unreadable. Without it the tests run with this user's
// network, credentials, home directory and permissions, and every verdict says which of the
// two happened in its `isolation` field. Either way the run is of the COMMITTED baseline
// (HEAD), not an uncommitted patch.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build as buildAtlas, impact, load as loadAtlas } from "./atlas.js";
import { referencedEntities } from "./preflight.js";
import { unconfinedWarning, wrapCommand } from "./sandbox.js";
import { loadRankData, predictFailingTests } from "./substrate.js";
import { isTestFile } from "./test_files.js";
import { hasBin, toPosix } from "./util.js";

/**
 * Weighted greedy set cover over the covers(test, source) relation: candidates are
 * substrate's predicted-failing tests plus any test files among the impacted set
 * (those cover themselves — they are predicted to break, so the suite must include
 * them). Weight = file size, a duration proxy until measured runtimes exist (P8).
 * Each round picks the test minimizing weight / newly-covered — the classical
 * greedy H(n) ≈ ln n approximation to weighted set cover (Chvátal 1979), and exact
 * on the tiny instances a single edit produces. Impacted sources with no covering
 * test simply can't constrain the suite; the gaps surface via selectTestsReport.
 * @param {string} root
 * @param {string[]} impactedFiles
 * @returns {string[]} minimal ordered dry-run suite (best value first)
 */
export function selectTests(root, impactedFiles) {
  return selectTestsReport(root, impactedFiles).tests;
}

/** selectTests plus the sources no known test covers (the honest gap in the cover). */
export function selectTestsReport(root, impactedFiles) {
  const files = [...new Set(impactedFiles.map(String))];
  const covers = new Map(); // test → Set of covered elements (sources + itself)
  const addCover = (test, el) => {
    if (!covers.has(test)) covers.set(test, new Set());
    covers.get(test).add(el);
  };
  for (const f of files) {
    if (isTestFile(f)) addCover(f, f);
    else for (const t of predictFailingTests(root, [f])) addCover(t, f);
  }
  const universe = new Set();
  for (const els of covers.values()) for (const el of els) universe.add(el);
  const weights = new Map(
    [...covers.keys()].map((t) => {
      // Unreadable candidate → weight 1, never a throw: selection must not die on a
      // just-deleted test file; running it later fails honestly instead.
      let w = 1;
      try {
        w = Math.max(1, statSync(join(root, t)).size);
      } catch {}
      return [t, w];
    }),
  );
  const tests = [];
  const covered = new Set();
  while (covered.size < universe.size) {
    let best = null;
    let bestRatio = Infinity;
    for (const [t, els] of covers) {
      let gain = 0;
      for (const el of els) if (!covered.has(el)) gain++;
      if (!gain) continue; // also skips already-chosen tests (their gain is 0)
      const ratio = weights.get(t) / gain;
      // Deterministic tie-break by path so the suite order is stable across runs.
      if (ratio < bestRatio || (ratio === bestRatio && best !== null && t < best)) {
        best = t;
        bestRatio = ratio;
      }
    }
    if (best === null) break;
    tests.push(best);
    for (const el of covers.get(best)) covered.add(el);
  }
  const uncovered = files.filter((f) => !isTestFile(f) && !covered.has(f)).sort();
  return { tests, uncovered };
}

/** Strip a TAP `location: '/abs/file.js:1:2'` diagnostic down to its file path. */
const locFile = (line) => {
  const m = /^\s+location:\s*'(.+):\d+:\d+'/.exec(line);
  return m ? m[1] : null;
};

/**
 * @typedef {{ok: boolean, reason?: string, passed?: number, failed?: number,
 *   perFile?: Record<string, "pass"|"fail">, durationMs?: number, runner?: string,
 *   output?: string, worktree?: string, unsupported?: boolean,
 *   isolation?: Record<string, any>, sandbox?: "confined"|"unconfined", sandboxReason?: string}} DryRunVerdict
 */

/**
 * The runner's OWN summary from a TAP stream: the LAST `# pass` / `# fail` pair, which is
 * the one `node --test` prints after every file. Taking the FIRST match (as this did) meant
 * any earlier line of that shape in the output — a test echoing a fixture, a nested runner —
 * decided the verdict. `null` when the stream carries no summary at all (a crashed run).
 * @param {string} stdout
 * @returns {{passed: number, failed: number} | null}
 */
export function tapSummary(stdout) {
  const last = (/** @type {RegExp} */ re) => {
    let m = null;
    for (const x of String(stdout).matchAll(re)) m = x;
    return m;
  };
  const mPass = last(/^# pass (\d+)$/gm);
  const mFail = last(/^# fail (\d+)$/gm);
  if (!mPass || !mFail) return null;
  return { passed: Number(mPass[1]), failed: Number(mFail[1]) };
}

/**
 * Why a selected suite cannot be dry-run under `node --test`, or null when it can: a test
 * file node cannot execute natively (anything but .js/.mjs/.cjs), or a package whose
 * declared test script uses another runner. Pure w.r.t. the tree (reads package.json).
 * @param {string} dir the checkout the suite would run in
 * @param {string[]} tests repo-relative test paths
 * @returns {string|null}
 */
export function unsupportedRunner(dir, tests) {
  const foreign = tests.map(String).filter((t) => !/\.(?:c|m)?js$/.test(t));
  if (foreign.length)
    return `unsupported runner: forge's dry-run executes node:test files only, and ${foreign.slice(0, 3).join(", ")}${foreign.length > 3 ? ", …" : ""} ${foreign.length > 1 ? "are not" : "is not"} one — run the project's own runner on them`;
  try {
    const script = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))?.scripts?.test;
    if (
      typeof script === "string" &&
      script.trim() &&
      !/no test specified/.test(script) &&
      !/\bnode\s+(--[\w-]+(=\S+)?\s+)*--test\b/.test(script)
    )
      return `unsupported runner: the project's tests run under \`${script.slice(0, 60)}\`, not node:test — forge will not guess an adapter; run that command on the selected files`;
  } catch {} // no/unreadable package.json → node:test is the only runner in play
  return null;
}

/**
 * Isolated-checkout dry-run of a selected suite — the simulation half of ĉ = g(a, C)
 * (spec §2.2): run the tests in an EPHEMERAL, detached `git worktree` of HEAD and discard
 * it. The worktree isolates the CHECKOUT only. `sandbox` adds process confinement through an
 * installed runtime: "auto" (default) uses it when present, "required" refuses to run without
 * it, "off" never uses it. The verdict's `isolation` records what was enforced.
 * The worktree is HEAD, not the working tree — worktrees share the object store,
 * never uncommitted files — so callers MUST surface that a dirty tree dry-runs the
 * last commit, not the in-flight proposal (the CLI refuses dirty trees by default).
 * ok means the RUN completed and produced a verdict; failing tests are ok:true with
 * failed>0 — that IS the imagined consequence, delivered as evidence. Never throws:
 * unmet preconditions return { ok:false, reason }.
 * @param {string} root
 * `onUnconfined(warning)` is called with the warning text just before an unconfined run starts.
 * @param {{tests?: string[], timeoutMs?: number, sandbox?: string,
 *   findSandbox?: (bin: string) => boolean,
 *   onUnconfined?: (warning: string) => void}} [opts] repo-relative test paths
 * @returns {DryRunVerdict}
 */
export function dryRun(
  root,
  { tests, timeoutMs = 120000, sandbox = "auto", findSandbox, onUnconfined } = {},
) {
  if (!Array.isArray(tests) || tests.length === 0)
    return { ok: false, reason: "no tests selected — nothing to dry-run" };
  if (!hasBin("git"))
    return {
      ok: false,
      reason: "git not found — the isolated checkout is a git worktree",
    };
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: root,
      stdio: "ignore",
    });
  } catch {
    return { ok: false, reason: `not a git repository: ${root}` };
  }
  // mkdtemp reserves a unique parent; the worktree goes one level down because
  // `git worktree add` wants to create its target path itself.
  const parent = mkdtempSync(join(tmpdir(), "forge-dryrun-"));
  const wt = join(parent, "wt");
  const started = Date.now();
  /** @type {Record<string, any>|undefined} what confinement the suite actually ran under */
  let isolation;
  // The body runs in a closure so every exit path — verdict, timeout, crash — flows
  // through the same finally-cleanup AND the same verified `worktree` stamp below.
  /** @returns {DryRunVerdict} */
  const body = () => {
    try {
      execFileSync("git", ["worktree", "add", "--detach", wt, "HEAD"], {
        cwd: root,
        stdio: "pipe",
      });
    } catch (e) {
      const msg = /** @type {{stderr?: Buffer}} */ (e).stderr?.toString().trim() || String(e);
      return { ok: false, reason: `git worktree add failed: ${msg}` };
    }
    // Runner policy: this dry-run executes `node --test <files...>` and NOTHING else. A
    // project whose tests run under another runner (jest, vitest, mocha, pytest — a
    // whole-suite command that cannot be scoped per file) gets an explicit UNSUPPORTED
    // result instead of a node:test run of files written for a different runner, whose
    // "failures" would be the adapter's, not the code's (review A05).
    const runner = "node --test";
    const unsupported = unsupportedRunner(wt, tests);
    if (unsupported) return { ok: false, unsupported: true, reason: unsupported, runner };
    // TAP reporter is forced: the default reporter depends on TTY-ness, and the
    // `# pass/# fail` summary below is the contract this parser relies on. The env
    // must NOT leak a parent test-runner's context — when dryRun itself runs under
    // `node --test` (our own tests, or an agent's), an inherited NODE_TEST_CONTEXT
    // makes the child speak the runner's internal protocol instead of TAP.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // Confined runs may write only under `parent`, so tests get a temp directory there.
    const scratch = join(parent, "tmp");
    const wrapped = wrapCommand(
      process.execPath,
      ["--test", "--test-reporter=tap", ...tests.map(String)],
      { mode: sandbox, writable: [parent], ...(findSandbox ? { find: findSandbox } : {}) },
    );
    if ("error" in wrapped) return { ok: false, reason: wrapped.error, runner };
    isolation = wrapped.isolation;
    if (isolation.process === "none" && onUnconfined)
      onUnconfined(
        unconfinedWarning({
          what: `The selected tests (node --test, ${tests.length} file${tests.length === 1 ? "" : "s"})`,
          reason: isolation.reason,
        }),
      );
    if (isolation.process !== "none") {
      mkdirSync(scratch, { recursive: true });
      Object.assign(env, { TMPDIR: scratch, TMP: scratch, TEMP: scratch });
    }
    let run;
    try {
      run = spawnSync(wrapped.command, wrapped.args, {
        cwd: wt,
        env,
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL", // node --test forks workers; SIGKILL is the reliable stop
        maxBuffer: 16 * 1024 * 1024,
      });
    } finally {
      wrapped.cleanup();
    }
    const combined = `${run.stdout ?? ""}${run.stderr ? `\n${run.stderr}` : ""}`.trim();
    const output = combined.length > 2000 ? `…${combined.slice(-2000)}` : combined;
    const durationMs = Date.now() - started;
    if (run.error || run.signal) {
      const reason =
        /** @type {{code?: string}} */ (run.error)?.code === "ETIMEDOUT" || run.signal
          ? `dry-run timed out after ${timeoutMs}ms (killed with ${run.signal ?? "SIGKILL"})`
          : `runner failed to start: ${run.error}`;
      return { ok: false, reason, durationMs, runner, output };
    }
    const summary = tapSummary(run.stdout ?? "");
    if (!summary) {
      // Non-zero exit with no TAP summary = the RUN failed (crash, bad flags), which
      // is a different fact than "the tests failed" — report it as one.
      return {
        ok: false,
        reason: `runner exited ${run.status} without a TAP summary`,
        durationMs,
        runner,
        output,
      };
    }
    // perFile is best-effort: node ≥20 TAP flattens per-TEST (no per-file points), but
    // every failure block carries a `location: '<abs path>:l:c'` diagnostic — map those
    // back to the requested files; anything never implicated passed.
    /** @type {Record<string, "pass"|"fail">} */
    const perFile = Object.fromEntries(tests.map((t) => [String(t), "pass"]));
    // Precompute POSIX + basename forms of each requested test so the match survives every
    // OS's location format: TAP's `location:` uses `\` on Windows and canonicalizes its root
    // differently per-OS (macOS /var→/private/var; Windows drive-letter case / 8.3 short
    // names), so an absolute-path compare is fragile. Match by POSIX suffix, then basename.
    const wanted = tests.map((c) => {
      const posix = toPosix(String(c));
      return { orig: String(c), posix, base: posix.split("/").pop() };
    });
    let failMarks = 0;
    // Split on CRLF *or* LF: Windows `node --test` emits `\r\n`, and a stray `\r` left on the
    // `location:` line used to break the parse and drop the whole map to undefined.
    for (const block of (run.stdout ?? "").split(/^not ok /m).slice(1)) {
      const file = block.split(/\r?\n/).map(locFile).find(Boolean);
      if (!file) continue; // a location-less block (summary/parent) implicates no file — skip
      const f = toPosix(file);
      const hit = wanted.find(
        (w) => f === w.posix || f.endsWith(`/${w.posix}`) || f.endsWith(`/${w.base}`),
      );
      if (hit) {
        perFile[hit.orig] = "fail";
        failMarks++;
      }
    }
    // We ran `node --test` on EXACTLY these files, so every real failure lives in one of
    // them; a block that matches none is TAP noise, safely skipped above. Trust the map when
    // it accounts for the run's failures, and abstain only if the suite reported failures we
    // could pin to no file at all — there, partial blame would mislead more than no blame.
    const failed = summary.failed;
    // A non-zero runner exit with a zero-failure summary means the summary is not the truth
    // (spoofed output, or a crash after the summary) — report the run, never a clean verdict.
    if (failed === 0 && (run.status ?? 0) !== 0) {
      return {
        ok: false,
        reason: `runner exited ${run.status} but its TAP summary reports no failures — the output cannot be trusted`,
        durationMs,
        runner,
        output,
      };
    }
    const attributable = failed === 0 || failMarks > 0;
    return {
      ok: true,
      passed: summary.passed,
      failed,
      ...(attributable ? { perFile } : {}),
      durationMs,
      runner,
      output,
    };
  };
  let result;
  try {
    result = body();
  } finally {
    // ALWAYS discard the checkout — a leaked worktree pins refs and litters
    // `git worktree list` forever. Order matters on Windows: `git worktree remove`
    // can fail there when a just-exited `node --test` worker still holds a handle, so
    // we then rm the directory ourselves and prune LAST — pruning only reconciles
    // git's bookkeeping against the on-disk state, so it must run AFTER the directory
    // is gone or it re-registers the still-present worktree and `git worktree list`
    // reports a phantom entry. The verdict below verifies removal, never assumes it.
    try {
      execFileSync("git", ["worktree", "remove", "--force", wt], {
        cwd: root,
        stdio: "ignore",
      });
    } catch {}
    try {
      rmSync(parent, { recursive: true, force: true });
    } catch {}
    try {
      execFileSync("git", ["worktree", "prune"], {
        cwd: root,
        stdio: "ignore",
      });
    } catch {}
  }
  result.worktree = existsSync(wt) ? "leaked" : "removed";
  if (isolation) {
    result.isolation = { checkout: "git-worktree", ...isolation };
    // An explicit top-level field, so a script need not parse `isolation` to learn this.
    if (isolation.process === "none") {
      result.sandbox = "unconfined";
      result.sandboxReason = isolation.reason;
    } else result.sandbox = "confined";
  }
  return result;
}

/**
 * Imagine the consequences of a task before acting: entities → impact() blast
 * radius → predicted breaks (per-file max confidence across targets), the minimal
 * dry-run suite, and riskScore = Σ confidence — the number spec §2.3 thresholds to
 * decide whether the (follow-up) isolated-checkout dry-run is worth paying for.
 * @param {string} root
 * @param {string} task
 * @param {{atlas?: object, threshold?: number}} [opts] inject `atlas` to skip the build.
 */
export function imagineTask(root, task, { atlas, threshold = 0.1 } = {}) {
  const graph = atlas || loadAtlas(root) || buildAtlas({ root });
  const entities = referencedEntities(task);
  const targets = [...new Set([...entities.symbols, ...entities.files])].slice(0, 8);
  const { sccIndex, hazards } = loadRankData(root);
  const reports = targets.map((t) => impact(graph, t, { threshold, sccIndex, hazards }));
  const byFile = new Map();
  for (const r of reports) {
    for (const x of r.impacted) {
      const f = x.node?.file;
      if (f) byFile.set(f, Math.max(byFile.get(f) ?? 0, x.confidence));
    }
  }
  const predictedBreaks = [...byFile]
    .map(([file, confidence]) => ({ file, confidence }))
    .sort((a, b) => b.confidence - a.confidence || (a.file < b.file ? -1 : 1));
  const { tests, uncovered } = selectTestsReport(
    root,
    predictedBreaks.map((b) => b.file),
  );
  return {
    task: String(task),
    targets,
    found: reports.some((r) => r.found),
    predictedBreaks,
    tests,
    uncovered,
    riskScore: Number(predictedBreaks.reduce((s, b) => s + b.confidence, 0).toFixed(4)),
  };
}

/** @param {ReturnType<typeof imagineTask>} r
 *  @param {{footer?: boolean}} [opts] footer=false when the caller runs the dry-run itself */
export function renderImagine(r, { footer = true } = {}) {
  const lines = ["Forge imagine — consequence simulation (pre-action)", ""];
  lines.push(`  targets: ${r.targets.length ? r.targets.join(", ") : "(none named)"}`);
  if (!r.found) {
    lines.push("", "  nothing in the code graph matches this task — no consequences to predict.");
    return lines.join("\n");
  }
  lines.push(`  risk score: ${r.riskScore}  (Σ confidence over predicted breaks)`);
  lines.push("", `  predicted breaks (${r.predictedBreaks.length}):`);
  for (const b of r.predictedBreaks.slice(0, 12))
    lines.push(`    ${b.confidence.toFixed(2)}  ${b.file}`);
  if (r.predictedBreaks.length > 12) lines.push(`    … ${r.predictedBreaks.length - 12} more`);
  if (r.tests.length) {
    lines.push("", `  minimal dry-run suite (${r.tests.length}) — run these, in this order:`);
    for (const t of r.tests) lines.push(`    - ${t}`);
  } else {
    lines.push("", "  no covering tests found for the predicted breaks.");
  }
  if (r.uncovered.length)
    lines.push(
      "",
      `  ! no test covers: ${r.uncovered.slice(0, 6).join(", ")}${r.uncovered.length > 6 ? " …" : ""}`,
    );
  if (footer)
    lines.push(
      "",
      "  (measure it: re-run with --run — a dry-run in an isolated checkout of HEAD; not a security sandbox)",
    );
  return lines.join("\n");
}

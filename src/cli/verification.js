// forge CLI — the verification commands — `verify`, `imagine`, `demo` (`uicheck` has its own
// module, ./uicheck.js). Moved verbatim out of src/cli.js (review A03: command dispatch
// and presentation are separated from domain operations; each domain's handlers live in one
// module, and the domain logic stays in the modules they import). cli.js registers these into
// its dispatch table; nothing here runs at import time.
import { BRAND, bar, heading, paint, table } from "./shared.js";

/** @type {Record<string, (argv: string[], cmd: string) => unknown>} */
const HANDLERS = {};

HANDLERS.verify = async (argv) => {
  const json = argv.includes("--json");
  // `forge verify --claim <receipt.json>` — check someone else's verification claim
  // (a `forge verify --json` receipt): CONFIRMED / STALE / REFUTED with evidence.
  const claimIdx = argv.indexOf("--claim");
  if (claimIdx >= 0) {
    const file = argv[claimIdx + 1];
    const { verifyClaim } = await import("../verify.js");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    if (!file || file.startsWith("-")) {
      console.error(`usage: ${BRAND.cli} verify --claim <receipt.json>`);
      process.exitCode = 1;
      return;
    }
    let receipt;
    try {
      receipt = JSON.parse(readFileSync(resolve(process.cwd(), file), "utf8"));
    } catch (e) {
      console.error(`cannot read receipt ${file}: ${e.message}`);
      process.exitCode = 1;
      return;
    }
    const r = verifyClaim(receipt, { cwd: process.cwd() });
    if (json) {
      console.log(JSON.stringify(r, null, 2));
    } else {
      heading(`${BRAND.brand} verify --claim\n`);
      const verdictLine =
        r.verdict === "CONFIRMED"
          ? paint("CONFIRMED", "ok")
          : r.verdict === "STALE"
            ? paint("STALE", "warn")
            : paint(r.verdict, "err");
      console.log(`  verdict:    ${verdictLine}`);
      console.log(`  signature:  ${r.signature}   tree: ${r.tree}`);
      if (r.claim?.runId) console.log(`  run:        ${r.claim.runId}`);
      if (r.claim?.tests) console.log(`  claimed:    tests ${r.claim.tests}`);
      console.log(`  reason:     ${r.reason}`);
    }
    if (r.verdict !== "CONFIRMED") process.exitCode = 1;
    return;
  }
  const baseIndex = argv.indexOf("--base");
  const base = baseIndex < 0 ? "HEAD" : argv[baseIndex + 1];
  if (!base || base.startsWith("-")) throw new Error("Supply a Git revision after --base");
  if (argv.includes("--deep")) {
    const { verifyDeep, LENSES } = await import("../consensus.js");
    // `--llm` opts the reviewer panel in for this run; otherwise FORGE_LLM decides.
    const r = verifyDeep({
      targetRoot: process.cwd(),
      base,
      llm: argv.includes("--llm") ? true : undefined,
    });
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      if (!r.ok) process.exitCode = 1;
      return;
    }
    heading(`${BRAND.brand} verify --deep — multi-lens consensus\n`);
    console.log(
      table(
        r.lenses.map((l) => {
          const meta = LENSES[l.lens];
          const state =
            l.ran === false
              ? paint("— skipped", "dim")
              : l.s > 0
                ? paint("● finding", meta.solo ? "err" : "warn")
                : paint("✓ clean", "ok");
          return [l.lens, meta.family, `w=${meta.weight}`, state];
        }),
      ),
    );
    if (r.findings.length) {
      console.log();
      for (const f of r.findings) console.log(`  ! ${f}`);
    }
    console.log(
      `\n  defectRiskScore:  ${bar(r.p)} ${r.p.toFixed(2)} (heuristic, not a calibrated probability)${
        r.families.length ? `  (families: ${r.families.join(", ")})` : ""
      }`,
    );
    console.log(
      `  remainingUncheckedWeight: ${r.residual.toFixed(3)} — Theorem-D silent-miss bound (heuristic)`,
    );
    // The core tests state, spelled out — deep ok REQUIRES a passing core, so the
    // reader must see whether a verifier actually ran (RA-01).
    const t = r.tests ?? /** @type {import("../verify.js").VerifyTests} */ ({ ran: false });
    console.log(
      `  tests:            ${t.status ?? "unknown"}${t.runner ? ` (${t.runner})` : ""}${
        !t.runner && t.detected?.length ? ` (detected: ${t.detected.join(", ")})` : ""
      }`,
    );
    if (t.executed?.length)
      console.log(
        `  suites ran:       ${t.executed.map((s) => `${s.label}=${s.status}`).join(", ")}`,
      );
    printSuiteDetail(t.executed);
    if (t.notExecuted?.length)
      console.log(`  suites skipped:   ${t.notExecuted.join(", ")} (no built-in executor)`);
    const detail = t.output || (t.detected ?? []).join(", ");
    const verdictLine =
      r.status === "PASS"
        ? paint("PASS", "ok")
        : r.status === "NOT_CONFIGURED"
          ? paint("NOT VERIFIED — no test runner configured (NOT_CONFIGURED)", "warn")
          : r.status === "SUSPECT"
            ? paint(`SUSPECT — review changed test coverage (${detail})`, "warn")
            : r.status === "INCOMPLETE"
              ? paint(`NOT VERIFIED — tests incomplete${detail ? ` (${detail})` : ""}`, "warn")
              : paint("BLOCKED — cross-family consensus says defect", "err");
    console.log(`\n  ${verdictLine}`);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  const { verify } = await import("../verify.js");
  // Heartbeat (item 7): while a suite runs, stderr names it — a hung run shows
  // WHERE it stopped. Silent under --json (machine-readable stdout stays clean).
  const r = verify({
    targetRoot: process.cwd(),
    base,
    onProgress: json
      ? undefined
      : ({ label, phase, status }) =>
          process.stderr.write(
            phase === "start" ? `  … running suite: ${label}\n` : `  … suite ${label}: ${status}\n`,
          ),
  });
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  heading(`${BRAND.brand} verify\n`);
  console.log(`  changed files:    ${r.changedFiles.length}`);
  // Honest four-state tests line (RA-09): "nothing ran" is never dressed up as a pass,
  // and a real run names the runner that actually executed.
  const t = r.tests;
  // Granular NOT_CONFIGURED (item 41): name the missing subsystem + the exact fix.
  const nc = t.status === "NOT_CONFIGURED" && t.notConfigured ? t.notConfigured : null;
  const testsLine =
    t.status === "PASS"
      ? `✓ pass (${t.runner ?? "project suite"})`
      : t.status === "FAIL"
        ? `✗ FAIL (${t.runner ?? "project suite"})`
        : t.status === "SUSPECT"
          ? "SUSPECT — review changed test coverage"
          : t.status === "INCOMPLETE"
            ? `— INCOMPLETE: ${t.output || (t.detected ?? []).join(", ") || "test run did not complete"}`
            : `— NOT CONFIGURED (${nc?.reason ?? "no test runner detected"})`;
  console.log(`  tests:            ${testsLine}`);
  if (r.testIntegrity.status !== "clear") {
    console.log(`  test integrity:   ${r.testIntegrity.reason}`);
    for (const row of r.testIntegrity.findings)
      console.log(
        `    ${JSON.stringify(row.file)}${row.line ? `:${row.line}` : ""} — ${row.reason}`,
      );
  }
  // Renames are no finding, but a reviewer should still see that a case changed its name.
  for (const row of r.testIntegrity.renamed ?? [])
    console.log(
      `  test renamed:     ${JSON.stringify(row.file)}:${row.line} ${JSON.stringify(row.from)} → ${JSON.stringify(row.to)}`,
    );
  if (r.duplicates.status !== "OFF") {
    console.log(`  duplicate gate:   ${r.duplicates.status} (${r.duplicates.reason})`);
    for (const { first, second } of r.duplicates.findings)
      console.log(`    ${first.file}:${first.line} and ${second.file}:${second.line}`);
  }
  if (nc) {
    console.log(`  missing:          ${nc.detail}`);
    console.log(`  fix:              ${nc.fix}`);
  }
  // Per-suite honesty (HI-01): a polyglot repo runs every executable suite; name which
  // ones ran with what verdict, and which were detected but never executed.
  if (t.executed?.length)
    console.log(
      `  suites ran:       ${t.executed.map((s) => `${s.label}=${s.status}`).join(", ")}`,
    );
  printSuiteDetail(t.executed);
  if (t.notExecuted?.length)
    console.log(`  suites skipped:   ${t.notExecuted.join(", ")} (no built-in executor)`);
  // Coverage (review F08): which package dirs the verdict actually speaks for.
  const cov = t.coverage;
  if (cov && cov.required.length > 1)
    console.log(
      `  packages:         ${cov.covered.length}/${cov.required.length} covered${
        cov.uncovered.length ? ` — no verdict for ${cov.uncovered.join(", ")}` : ""
      }${cov.excluded.length ? ` (${cov.excluded.length} excluded)` : ""}`,
    );
  // Coverage strength (review N03): a verdict read from a package's own run is not the same
  // evidence as one inferred from a recognized recursive root command, or declared by config.
  const bases = Object.values(cov?.basis ?? {});
  if (bases.some((b) => b !== "measured")) {
    const n = (b) => bases.filter((x) => x === b).length;
    const how = [`${n("measured")} measured`];
    if (n("inferred"))
      how.push(`${n("inferred")} inferred from \`${cov.rootRun?.command ?? "the root command"}\``);
    if (n("declared")) how.push(`${n("declared")} declared (${cov.declared ?? "config"})`);
    console.log(`  coverage basis:   ${how.join(" · ")}`);
  }
  // A recursive root command that was recognized but not credited (review N03 round 2): the
  // members were run one by one, and this says why.
  if (cov?.rootRunRefused)
    console.log(
      `  root run not credited: \`${cov.rootRunRefused.command}\` — ${cov.rootRunRefused.reason} (members run on their own)`,
    );
  if (t.mutated)
    console.log("  ! the code changed while the tests ran — the verdict is not bound to it");
  // Scope of the fingerprint (review N05): what it could not bind, and what the repo declared
  // outside the verified code.
  if (t.unbound?.length) console.log(`  ! not bound by the fingerprint: ${t.unbound.join(", ")}`);
  const external = r.provenance.event?.external ?? [];
  if (external.length)
    console.log(`  outside the proof: ${external.join(", ")} (declared in verify.external)`);
  console.log(`  symbols checked:  ${r.provenance.symbolsChecked}`);
  if (r.unknown.length)
    console.log(
      `  ! not in codebase (possible hallucination): ${r.unknown.slice(0, 12).join(", ")}`,
    );
  console.log(`  provenance:       .forge/provenance.json (run ${r.provenance.event?.runId})`);
  // BLOCKED is reserved for a runner that actually FAILED; anything that never ran
  // to completion is NOT VERIFIED (still exit 1 — unverified is not a pass).
  const verdict = r.ok
    ? "PASS"
    : t.status === "FAIL"
      ? "BLOCKED — tests failing"
      : `NOT VERIFIED — ${t.status}`;
  console.log(`\n  ${verdict}`);
  if (!r.ok) process.exitCode = 1;
  return;
};

HANDLERS["test-select"] = async (argv) => {
  const { runTestSelect } = await import("../test_select.js");
  return runTestSelect(argv);
};

HANDLERS.imagine = async (argv) => {
  const { dryRun, imagineTask, renderImagine } = await import("../imagine.js");
  const json = argv.includes("--json");
  const doRun = argv.includes("--run");
  const allowDirty = argv.includes("--allow-dirty");
  const FLAGS = new Set(["--json", "--run", "--allow-dirty"]);
  const USAGE =
    'usage: forge imagine "<task>" [--run] [--sandbox auto|required|off] [--allow-dirty] [--json]';
  // --sandbox takes a value; everything else that is not a flag is the task text.
  const at = argv.indexOf("--sandbox");
  const sandbox = at === -1 ? "auto" : argv[at + 1];
  const words = argv.slice(1).filter((a, i) => !FLAGS.has(a) && i + 1 !== at && i !== at);
  const task = words.join(" ");
  if (!task || !["auto", "required", "off"].includes(sandbox)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const root = process.cwd();
  const r = imagineTask(root, task);
  if (!doRun) {
    console.log(json ? JSON.stringify(r, null, 2) : renderImagine(r));
    return;
  }
  // --run: the static prediction first (always), then the measured half. The sandbox
  // is a git worktree of HEAD — uncommitted changes are INVISIBLE to it — so a dirty
  // tree is refused by default rather than silently dry-running the wrong code.
  if (!json) console.log(renderImagine(r, { footer: false }));
  if (!allowDirty) {
    let dirty = "";
    try {
      const { execFileSync } = await import("node:child_process");
      const { NOT_OWN_STATE } = await import("../util.js");
      // Forge's own .forge/ state (atlas, metrics, traces) is not the user's uncommitted work.
      dirty = execFileSync("git", ["status", "--porcelain", "--", ...NOT_OWN_STATE], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {} // not a repo / no git → dryRun reports its own precondition failure
    if (dirty) {
      console.error(
        "\n  imagine --run refused: the working tree is dirty and the isolated checkout runs HEAD,\n" +
          "  so your uncommitted changes would NOT be in the dry-run. Commit or stash them,\n" +
          "  or pass --allow-dirty to knowingly measure the last commit instead.",
      );
      process.exitCode = 1;
      return;
    }
  }
  // Human mode: the unconfined warning goes to stderr before the run starts.
  const d = dryRun(root, {
    tests: r.tests,
    sandbox,
    ...(json ? {} : { onUnconfined: (w) => console.error(w) }),
  });
  // Metrics are best-effort telemetry (05-cost-model.md) — never let recording
  // failure break the verdict. Only a run that happened is worth counting.
  try {
    if (d.durationMs !== undefined) {
      const { record } = await import("../metrics.js");
      record(root, {
        stage: "imagine",
        outcome: d.ok && d.failed === 0 ? "clean" : "breaks",
        ref: task.slice(0, 120),
        durationMs: d.durationMs,
      });
    }
  } catch {}
  if (json) {
    console.log(JSON.stringify({ ...r, dryRun: d }, null, 2));
    // Same exit status as the text form: a run that produced no verdict is a failure.
    if (!d.ok) process.exitCode = 1;
    return;
  }
  if (!d.ok) {
    console.log(`\n  dry-run: did not produce a verdict — ${d.reason}`);
    if (d.output) console.log(`\n${d.output.replace(/^/gm, "    ")}`);
    process.exitCode = 1;
    return;
  }
  const confined = d.isolation?.process && d.isolation.process !== "none";
  console.log(
    `\n  dry-run (isolated checkout of HEAD · ${
      confined
        ? `confined by ${d.isolation.process}: no network, writes only in the checkout, credential stores unreadable`
        : `NOT confined (${d.isolation?.reason ?? "no sandbox"}): tests ran with your network, credentials and permissions`
    } · ${d.runner ?? "node --test"}):`,
  );
  console.log(
    `    pass ${d.passed} · fail ${d.failed} · ${d.durationMs}ms · worktree ${d.worktree}`,
  );
  if (d.perFile)
    for (const [t, s] of Object.entries(d.perFile))
      console.log(`    ${s === "pass" ? "ok  " : "FAIL"} ${t}`);
  if (d.failed > 0) {
    console.log("\n  measured consequence: the selected suite BREAKS at HEAD — output tail:");
    console.log(`\n${(d.output || "").replace(/^/gm, "    ")}`);
  } else {
    console.log("\n  measured consequence: the selected suite is green at HEAD.");
  }
  return;
};

/**
 * Under "suites ran": the test counts a runner printed and, for a Maven or Gradle build,
 * one line per module, so a reviewer sees what passed, failed or was skipped.
 * @param {import("../verify.js").SuiteResult[]|undefined} executed
 */
function printSuiteDetail(executed) {
  for (const s of executed ?? []) {
    const c = s.reportedCounts;
    const counts = c
      ? ` — ${c.total} test${c.total === 1 ? "" : "s"}, ${c.fail} failed, ${c.skipped} skipped`
      : "";
    if (s.modules?.length)
      console.log(
        `    ${s.label}${counts}: ${s.modules.map((m) => `${m.name}=${m.status}`).join(", ")}`,
      );
    else if (counts && /mvn|gradle/.test(s.label)) console.log(`    ${s.label}${counts}`);
  }
}

HANDLERS.demo = async (argv) => {
  // The README hero as a runnable: green → broken → green, with forge verify
  // watching. Exits 0 only if the defect was actually caught (the middle step
  // FAILED) and the fix verified — a demo that never fails proves nothing.
  const { demo } = await import("../demo.js");
  const json = argv.includes("--json");
  // With --json, stdout carries the one JSON document and nothing else, so a script or an
  // agent can parse it whole; the step lines still go to stderr for a person watching.
  const say = json ? (m) => console.error(m) : (m) => console.log(m);
  if (!json) heading(`${BRAND.brand} demo — the verification gate, live\n`);
  const r = demo({ onStep: json ? undefined : (m) => say(`  ${m}`) });
  for (const s of r.steps) say(`  ${s.name}: ${s.status}`);
  if (json) {
    console.log(JSON.stringify({ ok: r.ok, steps: r.steps }, null, 2));
  } else {
    console.log(
      r.ok
        ? `\n  The gate caught the defect and confirmed the fix.\n\n  Next, in your own repo: \`${BRAND.cli} init\`, then \`${BRAND.cli} verify\` after a change.`
        : `\n  DEMO FAILED — the gate did not behave as scripted (see steps above).`,
    );
  }
  if (!r.ok) process.exitCode = 1;
};

export default HANDLERS;

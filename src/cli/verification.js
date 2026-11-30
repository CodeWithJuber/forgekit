// forge CLI — the verification commands — `verify`, `imagine`, `uicheck`. Moved verbatim out of src/cli.js (review A03: command dispatch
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

const VERDICT_LABEL = {
  pass: "✓ PASS",
  fail: "✗ FAIL",
  "insufficient-signal": "✗ INSUFFICIENT SIGNAL — nothing measurable, so this is not a PASS",
};

HANDLERS.uicheck = async (argv) => {
  const sub = argv[1];
  if (sub === "journey") {
    const { checkArgs } = await import("./args.js");
    const { positionals, values } = checkArgs("uicheck", argv);
    if (positionals.length !== 2 || typeof values.spec !== "string")
      throw new Error("usage: forge uicheck journey <file-or-url> --spec <journey.json> [--json]");
    const { readFileSync } = await import("node:fs");
    const { runJourney } = await import("../uijourney.js");
    const report = await runJourney(positionals[1], JSON.parse(readFileSync(values.spec, "utf8")), {
      remote: values.remote === true,
      webmcpPreview: values["webmcp-preview"] === true,
    });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`Journey ${report.status} — ${report.detail || report.receipt}`);
      for (const step of report.steps)
        if (step.webmcp) console.log(`  Step ${step.step} WebMCP: ${step.webmcp.status}`);
    }
    if (report.status !== "pass") process.exitCode = 1;
    return;
  }
  if (sub === "scroll") {
    // Scroll checkpoints for scroll-driven pages: screenshots and animation states at each
    // checkpoint and width. The same optional Playwright tier as visual: absent means skipped.
    const { scrollCheck, parseList } = await import("../uiscroll.js");
    const args = argv.slice(2);
    const usage = `usage: ${BRAND.cli} uicheck scroll <file-or-url> [--at 0,25,50,75,100] [--widths 1280,390] [--remote] [--json]`;
    const take = (flag) => {
      const i = args.indexOf(flag);
      return i >= 0 ? args.splice(i, 2)[1] : undefined;
    };
    let at;
    let widths;
    try {
      const a = take("--at");
      const w = take("--widths");
      at = a === undefined ? undefined : parseList(a, { min: 0, max: 100, name: "--at" });
      widths =
        w === undefined ? undefined : parseList(w, { min: 240, max: 3840, name: "--widths" });
    } catch (err) {
      console.error(`  ${BRAND.cli} uicheck scroll: ${err.message}`);
      process.exitCode = 1;
      return;
    }
    const json = args.includes("--json");
    const remote = args.includes("--remote");
    const targets = args.filter((x) => !x.startsWith("--"));
    if (
      targets.length !== 1 ||
      args.some((x) => x.startsWith("--") && x !== "--json" && x !== "--remote")
    ) {
      console.error(usage);
      process.exitCode = 1;
      return;
    }
    let r;
    try {
      r = await scrollCheck(targets[0], { at, widths, remote, root: process.cwd() });
    } catch (err) {
      console.error(`  ${BRAND.cli} uicheck scroll: ${err?.message ?? err}`);
      process.exitCode = 1;
      return;
    }
    if (r.findings.some((f) => f.level === "error")) process.exitCode = 1;
    if (json) return console.log(JSON.stringify(r, null, 2));
    if (r.skipped) {
      heading(`${BRAND.brand} uicheck scroll — skipped (no browser runtime)\n`);
      console.log(`  ${r.reason}`);
      console.log("  enable it: npm i -D playwright-core   (or set FORGE_PLAYWRIGHT)");
      return;
    }
    heading(
      `${BRAND.brand} uicheck scroll — ${r.at.length} checkpoint(s) at ${r.widths.join(" and ")}px\n`,
    );
    for (const f of r.findings)
      console.log(`  ${f.level === "error" ? "✗" : "!"} ${f.width}px ${f.rule}: ${f.message}`);
    if (!r.findings.length)
      console.log(
        "  every animated element changed between checkpoints; no sideways overflow; reduced motion respected",
      );
    console.log(
      `  screenshots: ${r.screenshots.length} in .forge/uicheck/scroll/ — look at them: a check that passes is not a design review`,
    );
    return;
  }
  if (sub === "visual") {
    // The Playwright visual loop (spec §5): render in a real browser, fingerprint
    // the COMPUTED styles, run the same design gate. Playwright is an optional
    // tier (ADR-0005) — its absence is a note and exit 0, never a failure.
    const { visualGate } = await import("../uivisual.js");
    const args = argv.slice(2);
    const tasteIdx = args.indexOf("--taste");
    const tasteArg = tasteIdx >= 0 ? (args.splice(tasteIdx, 2)[1] ?? null) : null;
    const json = args.includes("--json");
    const remote = args.includes("--remote");
    const targets = args.filter((a) => !a.startsWith("--"));
    if (targets.length !== 1 || (tasteIdx >= 0 && !tasteArg)) {
      console.error(
        `usage: ${BRAND.cli} uicheck visual <file-or-url> [--taste <name>] [--json] [--remote]`,
      );
      process.exitCode = 1;
      return;
    }
    const r = await visualGate(targets[0], {
      taste: tasteArg,
      remote,
      root: process.cwd(),
    });
    if (!r.ok) {
      const reason = "reason" in r ? r.reason : "visual gate failed";
      if ("skipped" in r && r.skipped) {
        // Graceful absence (ADR-0005): a missing optional tier is not a failure.
        if (json) console.log(JSON.stringify({ skipped: true, reason }, null, 2));
        else {
          heading(`${BRAND.brand} uicheck visual — skipped (no browser runtime)\n`);
          console.log(`  ${reason}`);
          console.log(
            "  enable it: npm i -D playwright-core   (or point FORGE_PLAYWRIGHT at an existing install, e.g. FORGE_PLAYWRIGHT=/path/to/node_modules/playwright-core)",
          );
        }
        return; // exit 0 — the static gate still stands
      }
      console.error(reason);
      process.exitCode = 1;
      return;
    }
    // The completion gate's UI evidence (a skipped run never reaches here, so a missing
    // browser can never count as a PASS).
    const { recordUiCheck } = await import("../gate.js");
    recordUiCheck(process.cwd(), { check: "visual", pass: !r.fail });
    if (json) {
      const { ok: _ok, fail: _fail, ...body } = r;
      console.log(JSON.stringify(body, null, 2));
    } else {
      heading(`${BRAND.brand} uicheck visual — rendered fingerprint + design gate\n`);
      console.log(`  rendered:      ${r.url} (${r.elements} visible element style(s))`);
      console.log(`  screenshots:   ${r.screenshots.join(", ")}`);
      if (r.taste) console.log(`  taste:         ${r.taste} (thresholds from its profile)`);
      console.log(
        `  slop distance: ${r.slop}  (need ≥ ${r.tauSlop} — farther from generic is better)`,
      );
      console.log(
        r.hasProjectFingerprint
          ? `  conformance:   ${r.conform}  (need ≤ ${r.tauConform} — closer to the project system is better)`
          : `  conformance:   (no project fingerprint claim — slop-only; mint one: \`${BRAND.cli} uicheck fingerprint <ui files> --mint\`)`,
      );
      for (const v of r.violations) console.log(`\n  ✗ ${v.detail}\n    fix: ${v.hint}`);
      console.log("");
      for (const c of r.checks)
        console.log(
          `  ${c.pass ? "✓" : "✗"} ${c.id}: ${c.detail}${c.pass || !c.hint ? "" : `\n    fix: ${c.hint}`}`,
        );
      console.log(`\n  ${VERDICT_LABEL[r.verdict]}`);
    }
    if (r.fail) process.exitCode = 1;
    return;
  }
  if (sub === "interact") {
    // The Playwright interaction loop (ROADMAP "Next"): drive the page and check what
    // it DOES — keyboard reach, a visible focus ring, console cleanliness, reduced-
    // motion honesty. Advisory by default (the `behavioral` oracle is cross-family-
    // gated); --enforce or FORGE_ENFORCE=1 turns a fail into a non-zero exit. Playwright
    // is an optional tier (ADR-0005) — its absence is a note and exit 0, never a failure.
    const { runInteractions, recordInteraction } = await import("../uiinteract.js");
    const args = argv.slice(2);
    const json = args.includes("--json");
    const remote = args.includes("--remote");
    const record = args.includes("--record");
    const enforce = args.includes("--enforce") || process.env.FORGE_ENFORCE === "1";
    const targets = args.filter((a) => !a.startsWith("--"));
    if (targets.length !== 1) {
      console.error(
        `usage: ${BRAND.cli} uicheck interact <file-or-url> [--record] [--enforce] [--json] [--remote]`,
      );
      process.exitCode = 1;
      return;
    }
    const r = await runInteractions(targets[0], {
      remote,
      cwd: process.cwd(),
    });
    if (!r.ok) {
      const reason = "reason" in r ? r.reason : "interaction run failed";
      if ("skipped" in r && r.skipped) {
        // Graceful absence (ADR-0005): a missing optional tier is not a failure.
        if (json) console.log(JSON.stringify({ skipped: true, reason }, null, 2));
        else {
          heading(`${BRAND.brand} uicheck interact — skipped (no browser runtime)\n`);
          console.log(`  ${reason}`);
          console.log(
            "  enable it: npm i -D playwright-core   (or point FORGE_PLAYWRIGHT at an existing install)",
          );
        }
        return; // exit 0 — the advisory tier is absent
      }
      console.error(reason);
      process.exitCode = 1;
      return;
    }
    const recorded = record ? recordInteraction(process.cwd(), r.url, r.verdict) : null;
    if (json) {
      console.log(JSON.stringify({ url: r.url, ...r.verdict, recorded }, null, 2));
    } else {
      heading(`${BRAND.brand} uicheck interact — browser interaction checks\n`);
      console.log(`  driven:        ${r.url} (headless, prefers-reduced-motion)`);
      for (const c of r.verdict.checks) console.log(`  ${c.ok ? "✓" : "✗"} ${c.id}: ${c.detail}`);
      console.log(`\n  ${r.verdict.pass ? "✓ PASS" : "✗ FAIL"}${enforce ? "" : "  (advisory)"}`);
      if (recorded)
        console.log(
          recorded.recorded
            ? `  recorded as behavioral evidence on design claim ${recorded.claimId.slice(0, 12)}`
            : `  not recorded: ${recorded.reason}`,
        );
    }
    if (!r.verdict.pass && enforce) process.exitCode = 1;
    return;
  }
  if (sub === "fingerprint" || sub === "design") {
    const ui = await import("../uifingerprint.js");
    // `--taste <name>` (design only) takes a VALUE — splice it out before the
    // file filter so the profile name is never mistaken for a file.
    const args = argv.slice(2);
    const tasteIdx = args.indexOf("--taste");
    const tasteArg = tasteIdx >= 0 ? (args.splice(tasteIdx, 2)[1] ?? null) : null;
    // `--theme <file>` (repeatable) names the Tailwind theme sources explicitly;
    // without it they are discovered (@theme / @tailwind stylesheets, tailwind.config.*).
    /** @type {string[]} */
    const themeArgs = [];
    let themeMissing = false;
    for (let i = args.indexOf("--theme"); i >= 0; i = args.indexOf("--theme")) {
      const [, value] = args.splice(i, 2);
      if (!value || value.startsWith("--")) themeMissing = true;
      else themeArgs.push(value);
    }
    const json = args.includes("--json");
    const files = args.filter((a) => !a.startsWith("--"));
    if (!files.length || (tasteIdx >= 0 && !tasteArg) || themeMissing) {
      console.error(
        `usage: ${BRAND.cli} uicheck ${sub} <file...> [--theme <css|tailwind.config>]... [--json]${sub === "fingerprint" ? " [--mint]" : " [--taste <name>]"}`,
      );
      process.exitCode = 1;
      return;
    }
    // An explicitly named theme that isn't there is an error, not a silent no-op.
    const { existsSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const absent = themeArgs.filter((t) => !existsSync(resolve(process.cwd(), t)));
    if (absent.length) {
      console.error(`theme source not found: ${absent.join(", ")}`);
      process.exitCode = 1;
      return;
    }
    const theme = ui.loadThemeTokens(
      process.cwd(),
      ui.themeSourcesFor(process.cwd(), files, themeArgs),
    );
    const themeLine = theme.sources.length
      ? `${theme.sources.join(", ")} (${theme.colors.size} color · ${theme.radius.size} radius · ${theme.shadow.size} shadow token(s))`
      : "(none found — token utilities like rounded-card / bg-brand stay unresolved; name one with --theme <file>)";
    const themeSummary = {
      sources: theme.sources,
      colors: theme.colors.size,
      radius: theme.radius.size,
      shadow: theme.shadow.size,
    };
    const fp = ui.fingerprintFiles(process.cwd(), files, { theme });
    if (sub === "fingerprint") {
      let minted = null;
      if (argv.includes("--mint")) {
        const { epochDay } = await import("../util.js");
        minted = ui.mintProjectFingerprint(process.cwd(), files, {
          t: epochDay(),
          theme,
        });
      }
      if (json) {
        console.log(JSON.stringify(minted ? { fingerprint: fp, minted } : fp, null, 2));
      } else {
        heading(`${BRAND.brand} uicheck fingerprint — the design feature vector\n`);
        console.log(
          `  palette:  ${fp.paletteSize} color(s), hue bins [${fp.hueBuckets.join(" ")}]`,
        );
        console.log(
          `  spacing:  ${fp.spacing.join(", ") || "(none)"} px — base ${fp.spacingBase ?? "(none)"}, ${Math.round(fp.spacingOnScale * 100)}% on-scale`,
        );
        console.log(`  type:     ${fp.fontFamilies.join(", ") || "(none)"}`);
        console.log(
          `  shape:    radii ${fp.radii.join(", ") || "(none)"} (${fp.radiusLevels} level(s)) · ${fp.shadowLevels} shadow level(s)`,
        );
        console.log(`  theme:    ${themeLine}`);
        if (!ui.hasDesignSignal(fp))
          console.log(
            "\n  ! no measurable design feature in these files — `design` reports insufficient-signal",
          );
        if (minted) {
          if (minted.ok)
            console.log(
              `\n  minted fingerprint claim ${minted.id.slice(0, 12)}${minted.existed ? " (already in ledger)" : ""} — the gate's "home"`,
            );
          else console.error(`\n  mint failed: ${"reason" in minted ? minted.reason : ""}`);
        }
      }
      if (minted && !minted.ok) process.exitCode = 1;
      return;
    }
    // design — the two-sided gate: fail when too close to generic OR (when the
    // project has minted its fingerprint) too far from the project's own system.
    // A taste profile (explicit --taste, else the style pinned by a
    // `forge taste`-managed DESIGN.md) overrides thresholds + adds its checks.
    const tasteName = tasteArg ?? ui.activeTasteStyle(process.cwd());
    const profile = tasteName ? ui.loadTasteProfile(tasteName) : null;
    if (tasteArg && !profile) {
      // Explicit --taste must exist; an auto-picked style without a JSON sibling
      // silently falls back to defaults (custom prose styles stay legal).
      console.error(
        `unknown taste profile "${tasteArg}" — run \`${BRAND.cli} taste\` to list styles`,
      );
      process.exitCode = 1;
      return;
    }
    const projectFp = ui.loadProjectFingerprint(process.cwd());
    const tauSlop = profile?.gate?.tau_slop ?? ui.UI_GATE_DEFAULTS.tauSlop;
    const tauConform = profile?.gate?.tau_conform ?? ui.UI_GATE_DEFAULTS.tauConform;
    const gate = ui.uiGate(fp, { projectFp, tauSlop, tauConform });
    const checks = [...ui.scaleChecks(fp), ...(profile ? ui.profileChecks(fp, profile) : [])];
    // insufficient-signal (an empty vector) exits non-zero like FAIL: nothing was
    // measured, so nothing passed.
    const verdict = ui.overallVerdict(gate, checks);
    // The completion gate's UI evidence: this verdict, bound to the current code state.
    // Only a real PASS counts; an empty measurement is not evidence.
    const { recordUiCheck } = await import("../gate.js");
    recordUiCheck(process.cwd(), { check: "design", pass: verdict === "pass", files });
    if (json) {
      console.log(
        JSON.stringify(
          {
            ...gate,
            verdict,
            checks,
            hasProjectFingerprint: !!projectFp,
            taste: profile ? tasteName : null,
            tauSlop,
            tauConform,
            theme: themeSummary,
          },
          null,
          2,
        ),
      );
    } else {
      heading(`${BRAND.brand} uicheck design — slop distance + project conformance\n`);
      if (profile) console.log(`  taste:         ${tasteName} (thresholds from its profile)`);
      console.log(`  theme:         ${themeLine}`);
      if (verdict !== "insufficient-signal") {
        console.log(
          `  slop distance: ${gate.slop}  (need ≥ ${tauSlop} — farther from generic is better)`,
        );
        console.log(
          projectFp
            ? `  conformance:   ${gate.conform}  (need ≤ ${tauConform} — closer to the project system is better)`
            : `  conformance:   (no project fingerprint claim — slop-only; mint one: \`${BRAND.cli} uicheck fingerprint <ui files> --mint\`)`,
        );
      }
      for (const v of gate.violations) console.log(`\n  ✗ ${v.detail}\n    fix: ${v.hint}`);
      if (verdict !== "insufficient-signal") {
        console.log("");
        for (const c of checks)
          console.log(
            `  ${c.pass ? "✓" : "✗"} ${c.id}: ${c.detail}${c.pass || !c.hint ? "" : `\n    fix: ${c.hint}`}`,
          );
      }
      console.log(`\n  ${VERDICT_LABEL[verdict]}`);
    }
    if (verdict !== "pass") process.exitCode = 1;
    return;
  }
  const { contrastReport, ASSERTABLE_CHECKS, ADVISORY_ONLY } = await import("../uicheck.js");
  // `uicheck contrast <fg> <bg>` is the named form; bare `uicheck <fg> <bg>` stays
  // supported (it predates the subcommands and hooks already call it). Both exit 1
  // when the pair fails AA — a failing contrast must fail the script that asked.
  const args = argv.slice(sub === "contrast" ? 2 : 1);
  const json = args.includes("--json");
  const large = args.includes("--large");
  const colors = args.filter((a) => !a.startsWith("--"));
  if (sub === "contrast" && colors.length !== 2) {
    console.error(
      `usage: ${BRAND.cli} uicheck contrast <fg> <bg> [--large] [--json]   (colors: #hex[alpha], rgb(), hsl(), oklch(), oklab())`,
    );
    process.exitCode = 1;
    return;
  }
  const [fg, bg] = colors;
  /** @type {ReturnType<typeof contrastReport>|null} */
  let r = null;
  if (fg && bg) {
    try {
      r = contrastReport(fg, bg, { large });
    } catch (e) {
      if (json) console.log(JSON.stringify({ error: e.message }, null, 2));
      else console.error(`  ${e.message}`);
      process.exitCode = 1;
      return;
    }
    if (!r.passesAA) process.exitCode = 1;
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      return;
    }
  }
  heading(`${BRAND.brand} uicheck — deterministic UI review\n`);
  if (r) {
    const kind = large ? "large text / UI" : "normal text";
    console.log(
      `  contrast ${fg} on ${bg}: ${r.ratio}:1  →  ${r.level}${r.passesAA ? ` (passes AA for ${kind})` : ` (FAILS AA — ${kind} needs ${r.required.aa}:1)`}`,
    );
    for (const n of r.notes) console.log(`  note: ${n}`);
  }
  console.log(`\n  ASSERT (deterministic): ${ASSERTABLE_CHECKS.map((c) => c.id).join(", ")}`);
  console.log(`  ADVISE (subjective, human-only): ${ADVISORY_ONLY.slice(0, 4).join(", ")} …`);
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

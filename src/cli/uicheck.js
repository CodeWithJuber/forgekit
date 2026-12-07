// The `uicheck` command: deterministic UI checks — contrast (../uicheck.js), the design
// fingerprint and gate (../uifingerprint.js), and the optional browser tier: visual
// (../uivisual.js), interact (../uiinteract.js), scroll (../uiscroll.js) and journey
// (../uijourney.js). The browser tier needs Playwright, found by a dynamic import of
// playwright-core or playwright (or the module path in FORGE_PLAYWRIGHT); without it visual,
// interact and scroll say so and exit 0, and journey reports incomplete and exits 1.
//
// The checks never touch the project ledger. What the ledger adds — the project's stored design
// vector (the design gate's "home"), --mint, interact --record and the completion gate's stamp —
// comes from the program that runs this module (../ui_ledger.js in the full CLI). Without it,
// design and visual gate slop-only, and --mint and --record are refused. Imported directly, not
// through ./shared.js: this module is also published on its own as the whole command line of a
// standalone package, and shared.js reads a variable only the full CLI has.
import { BRAND, commandLine } from "../brand.js";

const CMD = commandLine("uicheck");

const VERDICT_LABEL = {
  pass: "✓ PASS",
  fail: "✗ FAIL",
  "insufficient-signal": "✗ INSUFFICIENT SIGNAL — nothing measurable, so this is not a PASS",
};

/**
 * The project ledger's side of the UI checks, as ../ui_ledger.js exports it.
 * @typedef {{
 *   loadProjectFingerprint: (root: string) => import("../uifingerprint.js").Fingerprint | null,
 *   mintProjectFingerprint: (root: string, files: string[],
 *     opts: {t?: number, theme?: import("../uifingerprint.js").ThemeTokens | null}) =>
 *     {ok: true, id: string, existed: boolean} | {ok: false, reason: string},
 *   recordInteraction: (root: string, url: string, verdict: {pass: boolean, checks: any[]}) =>
 *     {recorded: boolean, claimId?: string, reason?: string},
 *   recordUiCheck: (cwd: string, stamp: {check: string, pass: boolean, files?: string[]}) =>
 *     unknown,
 *   epochDay: () => number,
 * }} UiLedger
 */

/** A form this command line cannot run: say why on stderr and exit 1. */
const refuse = (sub, msg) => {
  console.error(`  ${CMD} ${sub}: ${msg}`);
  process.exitCode = 1;
};

/** The conformance line when there is no stored project vector to compare with. */
const noProjectVector = (L) =>
  L
    ? `  conformance:   (no project fingerprint claim — slop-only; mint one: \`${CMD} fingerprint <ui files> --mint\`)`
    : "  conformance:   (no project fingerprint — slop-only; this command line keeps no project ledger to store one in)";

/**
 * `uicheck [contrast] <fg> <bg> | fingerprint | design | visual | interact | scroll | journey …`.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 * @param {{heading?: (text: string) => void, ledger?: () => Promise<UiLedger>,
 *   tasteHint?: string}} [deps] Optional, from the program that runs this module:
 *   `heading` prints a title line (the full CLI's prints only with --verbose; without one, no
 *   title); `ledger` loads the project ledger's side (see UiLedger); `tasteHint` ends the
 *   unknown-taste-profile error (default: the profiles this install ships).
 */
export async function handleUicheck(argv, { heading = () => {}, ledger, tasteHint } = {}) {
  const sub = argv[1];
  if (sub === "journey") {
    const { checkArgs } = await import("./args.js");
    const { positionals, values } = checkArgs("uicheck", argv);
    if (positionals.length !== 2 || typeof values.spec !== "string")
      throw new Error(`usage: ${CMD} journey <file-or-url> --spec <journey.json> [--json]`);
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
    const usage = `usage: ${CMD} scroll <file-or-url> [--at 0,25,50,75,100] [--widths 1280,390] [--remote] [--json]`;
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
      console.error(`  ${CMD} scroll: ${err.message}`);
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
      console.error(`  ${CMD} scroll: ${err?.message ?? err}`);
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
      `  screenshots: ${r.screenshots.length} in ${BRAND.dir}/uicheck/scroll/ — look at them: a check that passes is not a design review`,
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
      console.error(`usage: ${CMD} visual <file-or-url> [--taste <name>] [--json] [--remote]`);
      process.exitCode = 1;
      return;
    }
    const L = ledger ? await ledger() : null;
    const r = await visualGate(targets[0], {
      taste: tasteArg,
      remote,
      root: process.cwd(),
      projectFingerprint: L ? (root) => L.loadProjectFingerprint(root) : undefined,
      tasteHint,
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
    if (L) await L.recordUiCheck(process.cwd(), { check: "visual", pass: !r.fail });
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
          : noProjectVector(L),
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
    const { runInteractions } = await import("../uiinteract.js");
    const args = argv.slice(2);
    const json = args.includes("--json");
    const remote = args.includes("--remote");
    const record = args.includes("--record");
    const enforce = args.includes("--enforce") || process.env.FORGE_ENFORCE === "1";
    const targets = args.filter((a) => !a.startsWith("--"));
    if (targets.length !== 1) {
      console.error(
        `usage: ${CMD} interact <file-or-url> [--record] [--enforce] [--json] [--remote]`,
      );
      process.exitCode = 1;
      return;
    }
    if (record && !ledger)
      return refuse(
        "interact",
        "--record stores the verdict in the project ledger, which this command line does not have; run interact without it",
      );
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
    const recorded =
      record && ledger ? (await ledger()).recordInteraction(process.cwd(), r.url, r.verdict) : null;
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
        `usage: ${CMD} ${sub} <file...> [--theme <css|tailwind.config>]... [--json]${sub === "fingerprint" ? " [--mint]" : " [--taste <name>]"}`,
      );
      process.exitCode = 1;
      return;
    }
    const mint = sub === "fingerprint" && argv.includes("--mint");
    if (mint && !ledger)
      return refuse(
        "fingerprint",
        "--mint stores the vector in the project ledger, which this command line does not have; fingerprint and design work without it, and design then gates slop-only",
      );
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
      if (mint && ledger) {
        const L = await ledger();
        minted = L.mintProjectFingerprint(process.cwd(), files, {
          t: L.epochDay(),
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
    // A taste profile (explicit --taste, else the style pinned by a taste-managed
    // DESIGN.md) overrides thresholds + adds its checks.
    const tasteName = tasteArg ?? ui.activeTasteStyle(process.cwd());
    const profile = tasteName ? ui.loadTasteProfile(tasteName) : null;
    if (tasteArg && !profile) {
      // Explicit --taste must exist; an auto-picked style without a JSON sibling
      // silently falls back to defaults (custom prose styles stay legal).
      console.error(`unknown taste profile "${tasteArg}" — ${tasteHint ?? ui.tasteProfileHint()}`);
      process.exitCode = 1;
      return;
    }
    const L = ledger ? await ledger() : null;
    const projectFp = L ? L.loadProjectFingerprint(process.cwd()) : null;
    const tauSlop = profile?.gate?.tau_slop ?? ui.UI_GATE_DEFAULTS.tauSlop;
    const tauConform = profile?.gate?.tau_conform ?? ui.UI_GATE_DEFAULTS.tauConform;
    const gate = ui.uiGate(fp, { projectFp, tauSlop, tauConform });
    const checks = [...ui.scaleChecks(fp), ...(profile ? ui.profileChecks(fp, profile) : [])];
    // insufficient-signal (an empty vector) exits non-zero like FAIL: nothing was
    // measured, so nothing passed.
    const verdict = ui.overallVerdict(gate, checks);
    // The completion gate's UI evidence: this verdict, bound to the current code state.
    // Only a real PASS counts; an empty measurement is not evidence.
    if (L)
      await L.recordUiCheck(process.cwd(), { check: "design", pass: verdict === "pass", files });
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
            : noProjectVector(L),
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
      `usage: ${CMD} contrast <fg> <bg> [--large] [--json]   (colors: #hex[alpha], rgb(), hsl(), oklch(), oklab())`,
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
}

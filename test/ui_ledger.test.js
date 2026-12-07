// The project ledger's side of the UI checks (src/ui_ledger.js), which forgekit's CLI lends the
// uicheck command: the project's stored design vector (`uicheck fingerprint --mint`, the design
// gate's "home"), `uicheck interact --record` as behavioural evidence on that claim, and the style
// a `taste`-managed DESIGN.md pins. forgekit-only: the ui-check package has no ledger and refuses
// --mint and --record, so these tests are kept out of test/uifingerprint.test.js and
// test/uiinteract.test.js, which it copies.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validOutcome } from "../src/ledger.js";
import { loadClaims, repoLedger } from "../src/ledger_store.js";
import {
  loadProjectFingerprint,
  mintProjectFingerprint,
  recordInteraction,
  verdictOutcome,
} from "../src/ui_ledger.js";
import { activeTasteStyle, loadTasteProfile, loadThemeTokens } from "../src/uifingerprint.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const runCli = (args, cwd) => spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8" });
const tmp = () => mkdtempSync(join(tmpdir(), "forge-uiledger-"));

// The fixtures below are copies of the ones in test/uifingerprint.test.js.

// A distinctive custom system: warm ink/paper neutrals + a red accent, 4-based
// spacing with real jumps, two deliberate faces, near-square corners, no shadows.
const CUSTOM_CSS = `
:root { --ink: #1c1b18; --paper: #f5f1e8; --accent: #e63946; }
h1 { font-family: "Fraunces", serif; margin: 4px 0 20px; }
body { font-family: "Atkinson Hyperlegible", sans-serif; color: #1c1b18;
  background: #f5f1e8; padding: 12px 28px; }
.note { border-radius: 2px; gap: 44px; border: 2px solid #e63946; }
`;

// A Tailwind v4 stylesheet: semantic tokens in `@theme inline` over `:root` vars.
const V4_THEME_CSS = `@import "tailwindcss";
:root {
  --hl-brand: #0b6aac; --hl-fg: #0d1624; --radius: 1rem; --border: 210 21% 87%;
  --hl-shadow-2: 0 1px 2px rgb(13 22 36 / 0.06),   0 10px 28px -10px rgb(15 60 110 / 0.18);
  --color-outside: #123456;
}
@theme inline {
  --color-brand: var(--hl-brand);
  --color-fg: var(--hl-fg);
  --color-rule: hsl(var(--border));
  --color-accent: oklch(0.65 0.2 30);
  --color-blue-500: #0f75bc;
  --shadow-lift: var(--hl-shadow-2);
}
@theme {
  --color-*: initial;
  --font-display: "Fraunces", serif;
  --radius-control: 0.625rem;
  --radius-card: 1rem;
  --radius-md: calc(var(--radius) - 2px);
  --radius-pill: calc(infinity * 1px);
}
`;

const TOKEN_TSX = `export const Card = () => (
  <div className="rounded-card bg-brand text-fg border border-rule/60 shadow-lift p-4">
    <button className="rounded-control rounded-t-md bg-blue-500 text-[#fff] ring-accent">Go</button>
  </div>
);`;

/** A project whose card is styled only through the v4 theme's token utilities. */
function themeRepo() {
  const root = tmp();
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "src", "components"), { recursive: true });
  writeFileSync(join(root, "src", "app", "globals.css"), V4_THEME_CSS);
  writeFileSync(join(root, "src", "components", "Card.tsx"), TOKEN_TSX);
  return root;
}

test("mintProjectFingerprint: claim lands in the ledger; id stable for the same inputs", () => {
  const root = tmp();
  writeFileSync(join(root, "app.css"), CUSTOM_CSS);
  const a = mintProjectFingerprint(root, ["app.css"], { t: 1 });
  assert.equal(a.ok, true);
  if (!a.ok) return;
  assert.equal(a.existed, false);
  const b = mintProjectFingerprint(root, ["app.css"], { t: 2 });
  if (!b.ok) assert.fail(b.reason);
  else {
    assert.equal(b.id, a.id, "content-addressed: same UI surface → same claim id");
    assert.equal(b.existed, true);
  }
  const claims = loadClaims(repoLedger(root)).filter((c) => c.kind === "fingerprint");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].provenance.agent, "uicheck");
  assert.deepEqual(loadProjectFingerprint(root), a.fingerprint);
});

test("cli: a forge-taste-managed DESIGN.md auto-picks the profile when --taste is absent", () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "app.css"), CUSTOM_CSS);
  const applied = runCli(["taste", "editorial"], cwd);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(activeTasteStyle(cwd), "editorial");
  const r = runCli(["uicheck", "design", "app.css", "--json"], cwd);
  const out = JSON.parse(r.stdout);
  assert.equal(out.taste, "editorial", "the pinned style is picked up");
  assert.equal(out.tauSlop, loadTasteProfile("editorial").gate.tau_slop);
  // A hand-written (unmanaged) DESIGN.md pins nothing.
  writeFileSync(join(cwd, "DESIGN.md"), "# my own design notes\n");
  assert.equal(activeTasteStyle(cwd), null);
});

test("cli: fingerprint --mint stores the project claim; design then gates against it", () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "app.css"), CUSTOM_CSS);
  const mint = runCli(["uicheck", "fingerprint", "app.css", "--mint", "--json"], cwd);
  assert.equal(mint.status, 0);
  const out = JSON.parse(mint.stdout);
  assert.equal(out.minted.ok, true);
  assert.ok(out.fingerprint.paletteSize > 0);
  const design = runCli(["uicheck", "design", "app.css", "--json"], cwd);
  assert.equal(design.status, 0, design.stdout);
  const gate = JSON.parse(design.stdout);
  assert.equal(gate.pass, true);
  assert.equal(gate.hasProjectFingerprint, true);
  assert.equal(gate.conform, 0);
});

test("mintProjectFingerprint: the minted vector includes theme-resolved tokens", () => {
  const root = themeRepo();
  const theme = loadThemeTokens(root, ["src/app/globals.css"]);
  const m = mintProjectFingerprint(root, ["src/components/Card.tsx"], { t: 1, theme });
  assert.equal(m.ok, true);
  assert.ok(m.ok);
  assert.deepEqual(m.fingerprint.radii, [10, 14, 16]);
  assert.deepEqual(loadProjectFingerprint(root).radii, [10, 14, 16]);
});

test("mintProjectFingerprint: an empty vector is refused and nothing is written", () => {
  const root = tmp();
  writeFileSync(join(root, "empty.tsx"), "export const C = () => <div/>;");
  const m = mintProjectFingerprint(root, ["empty.tsx"], { t: 1 });
  assert.equal(m.ok, false);
  if (!m.ok) assert.match(m.reason, /^insufficient-signal/);
  assert.equal(loadProjectFingerprint(root), null, "no empty 'home' for design to gate against");
  const cli = runCli(["uicheck", "fingerprint", "empty.tsx", "--mint", "--json"], root);
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  const out = JSON.parse(cli.stdout);
  assert.equal(out.minted.ok, false);
  assert.match(out.minted.reason, /^insufficient-signal/);
  assert.equal(loadProjectFingerprint(root), null);
});

test("verdictOutcome: pass → behavioral confirm; fail → contradict; both valid", () => {
  const pass = verdictOutcome("http://localhost/x", {
    pass: true,
    checks: [{ id: "a", ok: true }],
  });
  assert.equal(pass.ok, true);
  assert.equal(pass.outcome.oracle, "behavioral");
  assert.equal(pass.outcome.result, "confirm");
  assert.ok(pass.outcome.ref.startsWith("ui-interact:http://localhost/x#"));
  assert.equal(validOutcome(pass.outcome), true);

  const fail = verdictOutcome("http://localhost/x", {
    pass: false,
    checks: [{ id: "a", ok: false }],
  });
  assert.equal(fail.outcome.result, "contradict");
  assert.equal(validOutcome(fail.outcome), true);
});

test("verdictOutcome: ref is content-addressed on the checks (idempotent)", () => {
  const v = { pass: true, checks: [{ id: "a", ok: true }] };
  const a = verdictOutcome("http://localhost/x", v);
  const b = verdictOutcome("http://localhost/x", v);
  assert.equal(a.outcome.ref, b.outcome.ref);
  const c = verdictOutcome("http://localhost/x", { pass: true, checks: [{ id: "b", ok: true }] });
  assert.notEqual(a.outcome.ref, c.outcome.ref);
});

test("recordInteraction: no project fingerprint claim → no-op with guidance", () => {
  const root = tmp();
  const r = recordInteraction(root, "http://localhost/x", { pass: true, checks: [] });
  assert.equal(r.recorded, false);
  assert.match(r.reason, /no project fingerprint claim/);
});

test("recordInteraction (C11): a verdict is dated TODAY, not epoch day 0", async () => {
  const { mintClaim, val } = await import("../src/ledger.js");
  const { loadClaims, putClaim, repoLedger } = await import("../src/ledger_store.js");
  const { epochDay } = await import("../src/util.js");
  const root = tmp();
  const dir = repoLedger(root);
  const today = epochDay();
  const fp = mintClaim({
    kind: "fingerprint",
    body: { colors: ["white", "black"] },
    scope: { level: "repo" },
    t: today,
  }).claim;
  putClaim(dir, fp);
  for (let i = 0; i < 5; i += 1) {
    const r = recordInteraction(root, `http://localhost/${i}`, {
      pass: false,
      checks: [{ id: "focus-visible", ok: false, i }],
    });
    assert.equal(r.recorded, true, r.reason);
  }
  const claim = loadClaims(dir).find((c) => c.kind === "fingerprint");
  assert.equal(claim.evidence[0].t, today, "recorded with today's clock");
  assert.ok(
    val(claim, today) < 0.5,
    `five failing UI verdicts must move val (got ${val(claim, today)})`,
  );
});

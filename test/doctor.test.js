import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { processSession } from "../src/cortex_hook.js";
import { doctor, doctorParams, nodeRow, renderDoctorParams, repairFailure } from "../src/doctor.js";
import { mergeSettings } from "../src/init.js";
import { paramDefs } from "../src/params.js";
import { writeForgeConfig } from "../src/repo_config.js";

// Default is now ledger-only; these cases exercise the legacy FILE store (the
// FORGE_LEDGER_ONLY=0 escape hatch). Pin it here so they test that path directly.
process.env.FORGE_LEDGER_ONLY = "0";

const fixture = () => mkdtempSync(join(tmpdir(), "forge-doctor-"));

test("doctor reports subsystem health in the standard vocabulary (P1-06)", () => {
  const root = fixture();
  const { health } = doctor({ targetRoot: root });
  const allowed = new Set(["ACTIVE", "DEGRADED", "UNAVAILABLE", "FAILED"]);
  for (const key of ["secret-redaction", "guards", "atlas", "managed-config", "pricing"]) {
    assert.ok(key in health, `health reports ${key}`);
    assert.ok(allowed.has(health[key]), `${key}=${health[key]} is a valid state`);
  }
  // node is present in this runtime, so redaction is ACTIVE (not silently missing).
  assert.equal(health["secret-redaction"], "ACTIVE");
});

test("doctor warns when a repo has more than ~6 MCP servers", () => {
  const root = fixture();
  const servers = {};
  for (let i = 0; i < 7; i++) servers[`s${i}`] = { command: "x" };
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  const mcp = doctor({ targetRoot: root }).results.find((r) => r.label === "MCP servers");
  assert.ok(mcp, "MCP check ran");
  assert.equal(mcp.status, "warn");
});

test("doctor is ok with a small MCP set", () => {
  const root = fixture();
  writeFileSync(
    join(root, ".mcp.json"),
    JSON.stringify({ mcpServers: { context7: { command: "npx" } } }),
  );
  const mcp = doctor({ targetRoot: root }).results.find((r) => r.label === "MCP servers");
  assert.equal(mcp.status, "ok");
});

test("doctor reports 'no lessons yet' on a fresh repo, and counts once learning happens", () => {
  const fresh = fixture();
  const c0 = doctor({ targetRoot: fresh }).results.find((r) => r.label === "cortex");
  assert.ok(c0);
  assert.match(c0.note, /no lessons yet/);

  const learned = fixture();
  const s = () => [
    { type: "bash", command: "npm test", exitCode: 1 },
    { type: "edit", file: "src/a.ts" },
    { type: "edit", file: "src/a.ts" },
    { type: "edit", file: "src/a.ts" },
    { type: "bash", command: "npm test", exitCode: 0 },
  ];
  processSession(learned, s(), 1);
  processSession(learned, s(), 2); // → active lesson
  const c1 = doctor({ targetRoot: learned }).results.find((r) => r.label === "cortex");
  assert.match(c1.note, /1 active/);
});

test("doctor surfaces the new tooling / guards-exec / atlas / pricing checks", () => {
  const labels = doctor({ targetRoot: fixture() }).results.map((r) => r.label);
  for (const l of ["guards exec", "jq", "atlas", "model pricing"]) {
    assert.ok(labels.includes(l), `doctor runs the '${l}' check`);
  }
});

test("doctor stays silent about gateway models when no custom gateway is configured", () => {
  const save = {
    l: process.env.LITELLM_BASE_URL,
    a: process.env.ANTHROPIC_BASE_URL,
  };
  try {
    // Direct Anthropic (default endpoint) or nothing configured → no probe, no "gateway models" row.
    process.env.LITELLM_BASE_URL = "";
    process.env.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
    const labels = doctor({ targetRoot: fixture() }).results.map((r) => r.label);
    assert.ok(!labels.includes("gateway models"), "no gateway check for a direct-API session");
  } finally {
    process.env.LITELLM_BASE_URL = save.l ?? "";
    process.env.ANTHROPIC_BASE_URL = save.a ?? "";
  }
});

test("doctor checks plugin manifests and hook compatibility", () => {
  const results = doctor({ targetRoot: fixture() }).results;
  const claude = results.find((r) => r.label === "Claude plugin hooks");
  const codex = results.find((r) => r.label === "Codex plugin");
  assert.ok(claude, "Claude plugin compatibility check ran");
  assert.ok(codex, "Codex plugin compatibility check ran");
  assert.equal(claude.status, "ok");
  assert.match(claude.note, /additive hook command/);
  assert.equal(codex.status, "ok");
  assert.match(codex.note, /no repo-level hook takeover/);
});

test("doctor --fix turns a missing-hooks settings warn into ok via mergeSettings", () => {
  const root = fixture();
  const settingsPath = join(fixture(), "settings.json"); // absent → not forge-managed

  const before = doctor({ targetRoot: root, settingsPath }).results.find(
    (r) => r.label === "settings",
  );
  assert.ok(before, "settings check ran");
  assert.equal(before.status, "warn");
  assert.ok(before.fix, "warn carries a fix descriptor");

  const fixed = doctor({ targetRoot: root, settingsPath, fix: true });
  const settings = fixed.results.find((r) => r.label === "settings");
  assert.equal(settings.status, "ok", "settings warn → ok after --fix");
  assert.ok(
    fixed.repairs.some((rep) => rep.id === "settings" && rep.ok),
    "a settings repair was recorded",
  );
  // mergeSettings actually wrote the marker + hooks.
  const written = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(written._forge, "forge-managed");
  assert.ok(written.hooks && Object.keys(written.hooks).length, "hooks merged in");
});

test("doctor --fix adds the ledger union-merge rule to .gitattributes", () => {
  const root = fixture();
  // A populated ledger makes the 'ledger merge' check run (empty ledgers report ok early).
  mkdirSync(join(root, ".forge", "ledger", "claims"), { recursive: true });
  const settingsPath = join(fixture(), "settings.json");

  const before = doctor({ targetRoot: root, settingsPath }).results.find(
    (r) => r.label === "ledger merge",
  );
  assert.equal(before.status, "warn");

  doctor({ targetRoot: root, settingsPath, fix: true });
  const attrs = join(root, ".gitattributes");
  assert.ok(existsSync(attrs), ".gitattributes was created");
  assert.match(readFileSync(attrs, "utf8"), /\.forge\/ledger\//);
});

test("doctor --fix respects detected and recorded non-Claude hosts while repairing AGENTS.md", () => {
  for (const recorded of [false, true]) {
    const root = fixture();
    const settingsDir = fixture();
    const settingsPath = join(settingsDir, "settings.json");
    const original = '{ "anotherPlugin": true }\n';
    mkdirSync(join(root, ".kimi-code"));
    if (recorded) {
      writeForgeConfig(root, (cfg) => ({ ...cfg, tools: ["kimi"] }));
      writeFileSync(join(root, "CLAUDE.md"), "# Existing hand-written instructions\n");
      writeFileSync(settingsPath, original);
    }
    const fixed = doctor({ targetRoot: root, settingsPath, fix: true });
    assert.ok(fixed.repairs.some((r) => r.id === "agents" && r.ok));
    assert.ok(!fixed.repairs.some((r) => r.id === "settings"));
    assert.ok(!fixed.results.some((r) => r.label === "settings" || r.label === "advisor"));
    assert.ok(existsSync(join(root, ".kimi-code", "mcp.json")));
    for (const p of [".claude", ".mcp.json", ".codex"]) assert.ok(!existsSync(join(root, p)), p);
    assert.deepEqual(readdirSync(settingsDir), recorded ? ["settings.json"] : []);
    if (recorded) assert.equal(readFileSync(settingsPath, "utf8"), original);
    else assert.ok(!existsSync(join(root, "CLAUDE.md")));
  }
});

test("doctor --fix is idempotent — a second run repairs nothing", () => {
  const root = fixture();
  mkdirSync(join(root, ".forge", "ledger", "claims"), { recursive: true });
  const settingsPath = join(fixture(), "settings.json");

  const first = doctor({ targetRoot: root, settingsPath, fix: true });
  assert.ok(first.repairs.length > 0, "first --fix run does work");

  const second = doctor({ targetRoot: root, settingsPath, fix: true });
  assert.equal(second.repairs.length, 0, "second --fix run is a no-op");
});

test("doctor: a missing atlas is UNAVAILABLE, not ACTIVE; a fresh one is ACTIVE (RA-19)", async () => {
  const bare = fixture();
  const r = doctor({ targetRoot: bare });
  const atlasRow = r.results.find((x) => x.label === "atlas");
  assert.equal(atlasRow.status, "na", "not built is neither ok nor a failure");
  assert.equal(r.health.atlas, "UNAVAILABLE");
  // Say what this means locally. Asserting `r.failed === 0` proved the same point only when
  // NO check anywhere failed, which made it machine-dependent: a stale ~/.forge on the
  // developer's box (a legitimate `fail` from the machine-scoped checkInstall) broke it.
  assert.equal(
    r.failed,
    r.results.filter((x) => x.status === "fail").length,
    "na never counts toward failed totals",
  );

  const built = fixture();
  writeFileSync(join(built, "a.js"), "export const one = 1;\n");
  const { build } = await import("../src/atlas.js");
  build({ root: built });
  const r2 = doctor({ targetRoot: built });
  assert.equal(r2.results.find((x) => x.label === "atlas").status, "ok");
  assert.equal(r2.health.atlas, "ACTIVE");
});

test("doctor --fix records a returned {action:'error'} repair as ok:false (RA-20)", () => {
  const root = fixture();
  const settingsPath = join(fixture(), "settings.json");
  writeFileSync(settingsPath, "{ not: valid json"); // present but unparseable
  const r = doctor({ targetRoot: root, settingsPath, fix: true });
  const rep = r.repairs.find((x) => x.id === "settings");
  assert.ok(rep, "a settings repair was attempted");
  assert.equal(rep.ok, false, "a returned error object is not success");
  assert.match(rep.error, /not valid JSON/, "the returned reason is surfaced");
});

// ME-15: a `_forge` marker plus one unrelated hook is FALSE-GREEN — settings is only ACTIVE
// when the ACTUAL required Forge guard identities from the template are wired.
test("doctor: settings with _forge marker but WITHOUT the required forge hooks is not ACTIVE (ME-15)", () => {
  const root = fixture();
  const settingsPath = join(fixture(), "settings.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({
      _forge: "forge-managed",
      hooks: {
        Stop: [{ hooks: [{ command: "bash /somewhere/unrelated.sh" }] }],
      },
      permissions: { allow: ["Read"] },
    }),
  );
  const s = doctor({ targetRoot: root, settingsPath }).results.find((r) => r.label === "settings");
  assert.ok(s, "settings check ran");
  assert.equal(s.status, "warn", "marker + one unrelated hook must not read as healthy");
  assert.match(s.note, /hooks missing|not forge-managed/);
});

test("doctor: settings with the real merged forge wiring is ACTIVE (ME-15)", () => {
  const root = fixture();
  const settingsPath = join(fixture(), "settings.json");
  // mergeSettings installs the full template hook set + permissions — the genuine wiring.
  mergeSettings({ settingsPath });
  const s = doctor({ targetRoot: root, settingsPath }).results.find((r) => r.label === "settings");
  assert.equal(s.status, "ok", "a fully-wired settings file is ACTIVE");
  assert.match(s.note, /guard\(s\) \+ permissions wired/);
});

// ME-16: `~/.forge` must be a symlink/dir whose required guard assets resolve — a plain file
// or a dangling symlink is not a working install.
test("doctor: ~/.forge as a plain file is not ACTIVE (ME-16)", () => {
  const root = fixture();
  const forgeHome = join(fixture(), ".forge");
  writeFileSync(forgeHome, "not a real install");
  const r = doctor({ targetRoot: root, forgeHome }).results.find((x) => x.label === "~/.forge");
  assert.equal(r.status, "fail", "a stray file shadowing the install is a failure");
  assert.match(r.note, /not a symlink or directory/);
});

test("doctor: a dangling ~/.forge symlink is not ACTIVE (ME-16)", () => {
  const root = fixture();
  const dir = fixture();
  const forgeHome = join(dir, ".forge");
  symlinkSync(join(dir, "does-not-exist"), forgeHome); // dangling
  const r = doctor({ targetRoot: root, forgeHome }).results.find((x) => x.label === "~/.forge");
  assert.equal(r.status, "fail");
  assert.match(r.note, /dangling symlink/);
});

test("doctor: a correct ~/.forge install with resolvable guard assets is ACTIVE (ME-16)", () => {
  const root = fixture();
  const forgeHome = join(fixture(), ".forge");
  // install.sh symlinks ~/.forge -> <repo>/global; point at the real assets so they resolve.
  symlinkSync(join(BRAND.root, "global"), forgeHome);
  const r = doctor({ targetRoot: root, forgeHome }).results.find((x) => x.label === "~/.forge");
  assert.equal(r.status, "ok", "required guard assets resolve → ACTIVE");
  assert.match(r.note, /guard assets resolve/);
});

// ME-17: the redaction subsystem is ACTIVE only when a real self-test through secret-redact.mjs
// masks a fake secret; a missing redactor degrades it instead of reading green off `node`.
test("doctor: a working redactor self-test reports ACTIVE (ME-17)", () => {
  const r = doctor({ targetRoot: fixture() });
  const row = r.results.find((x) => x.label === "secret-redact");
  assert.ok(row, "redaction self-test ran");
  assert.equal(row.status, "ok");
  assert.match(row.note, /self-test passed/);
  assert.equal(r.health["secret-redaction"], "ACTIVE");
});

test("doctor: a broken redactor (guards dir missing the mjs) is DEGRADED, not ACTIVE (ME-17)", () => {
  const emptyGuards = fixture(); // no secret-redact.mjs here
  const r = doctor({ targetRoot: fixture(), guardsDir: emptyGuards });
  const row = r.results.find((x) => x.label === "secret-redact");
  assert.equal(row.status, "warn");
  assert.match(row.note, /redactor script missing/);
  assert.equal(r.health["secret-redaction"], "DEGRADED");
});

// ME-18: a repair that "succeeds" overall while a nested report row is action:"error" must be
// recorded as a failure with the reason surfaced.
test("doctor: a repair whose report has a nested action:'error' row is a failure (ME-18)", () => {
  // sync-shaped report: overall object is fine, but one emitter row errored.
  const partialSync = {
    hash: "abc",
    bytes: 100,
    report: [
      {
        tool: "shared source",
        target: "AGENTS.md",
        action: "wrote",
        note: "100 B",
      },
      {
        tool: "cursor",
        target: "-",
        action: "error",
        note: "ENOSPC: no space left on device",
      },
    ],
    warnings: [],
  };
  const reason = repairFailure(partialSync);
  assert.ok(reason, "a nested errored row makes the repair a failure");
  assert.match(reason, /sub-step\(s\) failed/);
  assert.match(reason, /cursor/);
  assert.match(reason, /ENOSPC/);

  // A fully-clean report is not a failure.
  const cleanSync = {
    report: [{ tool: "cursor", target: ".cursorrules", action: "wrote", note: "ok" }],
  };
  assert.equal(repairFailure(cleanSync), null, "a clean report is not a failure");

  // The {ok:false} (writeForgeConfig) contract is also caught.
  assert.match(repairFailure({ ok: false, reason: "corrupt config" }), /corrupt config/);
});

// `forge doctor --params`: every registry parameter with its effective value, layer and
// provenance, then how many are uncalibrated. Plain doctor() is untouched by it.
test("doctor --params lists every parameter with value, layer, scope and provenance", () => {
  const root = fixture();
  const r = doctorParams(root, { global: {}, project: {} });
  assert.deepEqual(
    r.params.map((p) => p.id),
    Object.keys(paramDefs()),
  );
  assert.equal(r.total, r.params.length);
  assert.equal(r.uncalibrated, r.params.filter((p) => p.provenance.status !== "calibrated").length);
  assert.ok(r.uncalibrated >= 3, "the three migrated constants are hand-set");
  for (const p of r.params) {
    assert.equal(p.layer, "default");
    assert.ok(["repo", "user"].includes(p.scope));
  }
  const text = renderDoctorParams(r);
  for (const p of r.params) assert.match(text, new RegExp(p.id.replace(".", "\\.")));
  assert.match(text, /0\.6\s+default\s+scope user\s+uncalibrated, hand-set/);
  assert.match(text, /\{"haiku":0\.25,"sonnet":0\.55,"opus":0\.8\}/);
  const last = text.trimEnd().split("\n").at(-1) ?? "";
  assert.match(last, new RegExp(`${r.uncalibrated} of ${r.total} parameters uncalibrated`));
});

test("doctor --params shows the layer a value came from and the warning for an ignored one", () => {
  const r = doctorParams(fixture(), {
    global: { params: { "testSelect.blastRadiusEscalation": 15 } },
    project: { params: { "preflight.askThreshold": 0.1 } },
  });
  const blast = r.params.find((p) => p.id === "testSelect.blastRadiusEscalation");
  assert.equal(blast?.value, 15);
  assert.equal(blast?.layer, "global");
  const text = renderDoctorParams(r);
  assert.match(text, /testSelect\.blastRadiusEscalation\s+15\s+global/);
  assert.match(text, /! preflight\.askThreshold: project value 0\.1 ignored — scope user/);
});

test("the CLI wires doctor --params, as text and as JSON", () => {
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
  const run = (...args) =>
    execFileSync(process.execPath, [cli, "doctor", "--params", ...args], {
      encoding: "utf8",
      cwd: mkdtempSync(join(tmpdir(), "forge-doctor-params-")),
    });
  const json = JSON.parse(run("--json"));
  assert.deepEqual(
    json.params.map((p) => p.id),
    Object.keys(paramDefs()),
  );
  assert.match(run(), /parameters uncalibrated/);
});

test("substrateCheck leaves the ask threshold to the registry", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "substrate.js"),
    "utf8",
  );
  assert.doesNotMatch(src, /askThreshold = 0\.6/);
});

test("doctor without --params reports no parameter rows", () => {
  const { results } = doctor({ targetRoot: fixture() });
  const ids = new Set(Object.keys(paramDefs()));
  assert.equal(
    results.some((row) => ids.has(row.label)),
    false,
    "plain doctor is unchanged",
  );
});

test("the node row follows the >=22 engines floor: 22+ ok, 20-21 warn, older fail", () => {
  for (const [version, status] of [
    ["24.1.0", "ok"],
    ["22.0.0", "ok"],
    ["21.7.3", "warn"],
    ["20.19.0", "warn"],
    ["19.9.0", "fail"],
    ["18.20.4", "fail"],
  ])
    assert.equal(nodeRow(version).status, status, version);
  const engines = JSON.parse(readFileSync(join(BRAND.root, "package.json"), "utf8")).engines.node;
  assert.equal(engines, ">=22", "the doctor thresholds and package.json engines move together");
});

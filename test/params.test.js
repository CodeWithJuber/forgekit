// Parameter registry: the shipped data file, layering (default < global < project), checks,
// the scope-user rule that keeps a cloned repository from loosening a safety threshold, the
// report, and the three constants that moved into it. The user-level config is redirected per
// test through FORGE_HOME (each test file runs in its own process, after _setup's scrub).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkValue,
  getParam,
  paramDefault,
  paramDefs,
  paramsReport,
  resolveParam,
} from "../src/params.js";
import { assessTask, preflightRepo } from "../src/preflight.js";
import { writeForgeConfig, writeUserConfig } from "../src/repo_config.js";
import { routeTask, TIER_CUTOFFS } from "../src/route.js";
import { selectTests } from "../src/test_select.js";

const fixture = () => mkdtempSync(join(tmpdir(), "forge-params-"));
/** A fresh, empty user-level config home for one test. */
const freshHome = () => {
  process.env.FORGE_HOME = mkdtempSync(join(tmpdir(), "forge-params-home-"));
};
const NONE = { global: {}, project: {} };
const BLAST = "testSelect.blastRadiusEscalation";
const ASK = "preflight.askThreshold";
const CUTOFFS = "route.tierCutoffs";

// --------------------------------------------------------------------------
// The registry file (FR-001).
// --------------------------------------------------------------------------

test("every registry entry has value, desc, scope, check and provenance, and its default passes its check", () => {
  const defs = paramDefs();
  assert.ok(Object.keys(defs).length >= 3);
  for (const [id, def] of Object.entries(defs)) {
    assert.match(id, /^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$/, `${id}: ids are <module>.<name>`);
    assert.ok(typeof def.desc === "string" && def.desc.length > 20, `${id}: desc`);
    assert.ok(["repo", "user"].includes(def.scope), `${id}: scope is repo or user`);
    assert.equal(checkValue(def.check, def.value), null, `${id}: default passes its check`);
    const p = def.provenance;
    if (p.status === "calibrated") {
      for (const k of ["date", "dataset", "metric"])
        assert.ok(p[k], `${id}: calibrated needs ${k}`);
    } else {
      assert.equal(p.status, "uncalibrated", `${id}: status`);
      assert.equal(p.by, "hand-set", `${id}: an uncalibrated value says who set it`);
    }
  }
});

test("the registry is parsed once per process and its defaults cannot be changed by a caller", () => {
  assert.equal(paramDefs(), paramDefs(), "same object on every call");
  const cutoffs = paramDefault(CUTOFFS);
  assert.throws(() => {
    cutoffs.haiku = 0.9;
  }, TypeError);
  assert.equal(paramDefault(CUTOFFS).haiku, 0.25);
});

// --------------------------------------------------------------------------
// Layering and checks (FR-001).
// --------------------------------------------------------------------------

test("with no config every parameter comes from the default layer", () => {
  for (const row of paramsReport(fixture(), NONE)) {
    assert.equal(row.layer, "default", row.id);
    assert.deepEqual(row.value, row.default, row.id);
    assert.deepEqual(row.ignored, []);
    assert.deepEqual(row.warnings, []);
  }
});

test("a valid override wins by layer: project over global over default", () => {
  const root = fixture();
  const g = resolveParam(BLAST, root, { global: { params: { [BLAST]: 20 } }, project: {} });
  assert.equal(g.value, 20);
  assert.equal(g.layer, "global");
  const p = resolveParam(BLAST, root, {
    global: { params: { [BLAST]: 20 } },
    project: { params: { [BLAST]: 30 } },
  });
  assert.equal(p.value, 30);
  assert.equal(p.layer, "project");
  const cut = { haiku: 0.2, sonnet: 0.5, opus: 0.9 };
  assert.deepEqual(
    getParam(CUTOFFS, root, { global: {}, project: { params: { [CUTOFFS]: cut } } }),
    cut,
  );
});

test("an override that fails its check is ignored and recorded", () => {
  const root = fixture();
  for (const bad of ["ten", -1, 2.5, 0, null, [12]]) {
    const r = resolveParam(BLAST, root, { global: {}, project: { params: { [BLAST]: bad } } });
    assert.equal(r.value, 10, `${JSON.stringify(bad)} keeps the default`);
    assert.equal(r.layer, "default");
    assert.equal(r.ignored.length, 1);
    assert.equal(r.ignored[0].layer, "project");
    assert.deepEqual(r.ignored[0].value, bad);
    assert.match(r.ignored[0].reason, /integer/);
    assert.match(r.warnings[0], /ignored/);
  }
  for (const bad of [
    { haiku: 0.6, sonnet: 0.55, opus: 0.8 }, // out of order
    { haiku: 0.25, sonnet: 0.27, opus: 0.8 }, // closer than minGap
    { haiku: 0.25, sonnet: 0.55 }, // a key missing
    { haiku: 0.25, sonnet: 0.55, opus: 0.8, fable: 0.9 }, // an extra key
    { haiku: 0.25, sonnet: 0.55, opus: 1.5 }, // out of range
    { haiku: "0.25", sonnet: 0.55, opus: 0.8 }, // not a number
    0.5,
  ]) {
    const r = resolveParam(CUTOFFS, root, { global: { params: { [CUTOFFS]: bad } }, project: {} });
    assert.deepEqual(r.value, TIER_CUTOFFS, `${JSON.stringify(bad)} keeps the default`);
    assert.equal(r.ignored[0].layer, "global");
  }
  // An invalid project value falls back to a valid global one, not to the default.
  const r = resolveParam(BLAST, root, {
    global: { params: { [BLAST]: 25 } },
    project: { params: { [BLAST]: "lots" } },
  });
  assert.equal(r.value, 25);
  assert.equal(r.layer, "global");
  // A `params` key that is not an object is no layer at all.
  assert.equal(
    resolveParam(BLAST, root, { global: {}, project: { params: [1] } }).layer,
    "default",
  );
});

test("checkValue covers ranges, allowed values and ordered key sets", () => {
  assert.equal(checkValue({ type: "number", min: 0, max: 1 }, 0.5), null);
  assert.match(checkValue({ type: "number", min: 0, max: 1 }, 1.01), /number in \[0, 1\]/);
  assert.match(checkValue({ type: "number", min: 0, max: 1 }, Number.NaN), /number/);
  assert.equal(checkValue({ type: "integer", min: 1, max: 5 }, 5), null);
  assert.equal(checkValue({ type: "enum", values: ["a", "b"] }, "b"), null);
  assert.match(checkValue({ type: "enum", values: ["a", "b"] }, "c"), /one of a, b/);
  const asc = { type: "ascending", keys: ["x", "y"], min: 0.05, max: 1, minGap: 0.05 };
  assert.equal(checkValue(asc, { x: 0.05, y: 0.1 }), null, "a gap of exactly minGap passes");
  assert.match(checkValue(asc, { x: 0.1, y: 0.12 }), /at least 0.05 above/);
  assert.match(checkValue({ type: "nope" }, 1), /unknown check type/);
});

test("an unknown id throws, from the getter and the resolver", () => {
  assert.throws(
    () => getParam("no.suchParam", fixture(), NONE),
    /unknown parameter: no\.suchParam/,
  );
  assert.throws(() => resolveParam("route.nope", fixture(), NONE), /unknown parameter/);
  assert.throws(() => paramDefault("nope"), /unknown parameter/);
});

test("the report lists every parameter with value, layer, scope and provenance", () => {
  const rows = paramsReport(fixture(), {
    global: {},
    project: { params: { [BLAST]: 12, [ASK]: 0.1 } },
  });
  assert.deepEqual(
    rows.map((r) => r.id),
    Object.keys(paramDefs()),
  );
  for (const r of rows) {
    for (const k of ["id", "value", "default", "layer", "scope", "desc", "provenance"])
      assert.ok(k in r, `${r.id}: ${k}`);
    assert.ok(["default", "global", "project"].includes(r.layer));
    assert.ok(Array.isArray(r.ignored) && Array.isArray(r.warnings));
  }
  const blast = rows.find((r) => r.id === BLAST);
  assert.equal(blast?.value, 12);
  assert.equal(blast?.layer, "project");
  assert.deepEqual(blast?.provenance, { status: "uncalibrated", by: "hand-set" });
});

// --------------------------------------------------------------------------
// Scope user (FR-002).
// --------------------------------------------------------------------------

test("a scope-user parameter ignores the project layer with a warning; the global layer still sets it", () => {
  const root = fixture();
  const p = resolveParam(ASK, root, { global: {}, project: { params: { [ASK]: 0.1 } } });
  assert.equal(p.scope, "user");
  assert.equal(p.value, 0.6, "a repository cannot loosen the ask threshold");
  assert.equal(p.layer, "default");
  assert.equal(p.ignored[0].layer, "project");
  assert.match(p.ignored[0].reason, /scope user/);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /preflight\.askThreshold/);
  // Even a value that would pass the check is refused from the repository.
  assert.equal(
    getParam(ASK, root, { global: {}, project: { params: { [ASK]: 0.7 } } }),
    0.6,
    "the project layer is invisible, not merely validated",
  );
  const g = resolveParam(ASK, root, {
    global: { params: { [ASK]: 0.7 } },
    project: { params: { [ASK]: 0.1 } },
  });
  assert.equal(g.value, 0.7);
  assert.equal(g.layer, "global");
  assert.equal(g.warnings.length, 1, "the repository attempt is still reported");
});

test("the real files: the repo's .forge/forge.config.json over the user-level forge.config.json", () => {
  freshHome();
  const root = fixture();
  assert.equal(writeUserConfig((c) => ({ ...c, params: { [BLAST]: 40, [ASK]: 0.7 } })).ok, true);
  assert.equal(getParam(BLAST, root), 40);
  assert.equal(
    writeForgeConfig(root, (c) => ({ ...c, params: { [BLAST]: 3, [ASK]: 0.2 } })).ok,
    true,
  );
  assert.equal(getParam(BLAST, root), 3);
  assert.equal(resolveParam(BLAST, root).layer, "project");
  assert.equal(getParam(ASK, root), 0.7, "user scope: the repo file cannot lower it");
  assert.equal(getParam(BLAST, fixture()), 40, "other repos keep the global value");
});

// --------------------------------------------------------------------------
// The migrated constants (FR-003): today's values, read where they are used.
// --------------------------------------------------------------------------

test("each migrated constant's registry default equals the value it had before the move", () => {
  assert.equal(paramDefault(BLAST), 10, "test_select: BLAST_RADIUS_ESCALATION was 10");
  assert.equal(paramDefs()[BLAST].scope, "repo");
  assert.equal(paramDefault(ASK), 0.6, "preflight: τ was 0.6");
  assert.equal(paramDefs()[ASK].scope, "user");
  assert.deepEqual(
    { ...paramDefault(CUTOFFS) },
    { haiku: 0.25, sonnet: 0.55, opus: 0.8 },
    "route: TIER_CUTOFFS was { haiku: 0.25, sonnet: 0.55, opus: 0.8 }",
  );
  assert.equal(paramDefs()[CUTOFFS].scope, "repo");
  assert.equal(TIER_CUTOFFS, paramDefault(CUTOFFS), "route.js exports the registry default");
});

test("test-select reads the blast-radius escalation threshold for its root", async () => {
  freshHome();
  const root = fixture();
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "src", "a.js"), "export const a = 1;\n");
  writeFileSync(
    join(root, "test", "a.test.js"),
    "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { a } from '../src/a.js';\ntest('a', () => assert.equal(a, 1));\n",
  );
  const before = await selectTests({ root, files: ["src/a.js"] });
  assert.equal(before.tier, "medium", "the default threshold keeps a two-file radius narrow");
  writeForgeConfig(root, (c) => ({ ...c, params: { [BLAST]: 1 } }));
  const after = await selectTests({ root, files: ["src/a.js"] });
  assert.equal(after.tier, "high");
  assert.match(after.reason, /large heuristic blast radius/);
});

test("the completeness gate reads τ from the user's config, never from the repository's", () => {
  freshHome();
  const root = fixture();
  const task = "Change verifyToken in src/auth.js to require length > 20; update tests"; // 0.88
  const gate = () => preflightRepo(root, task, { allowBuild: false, llm: false }).assumption;
  assert.equal(gate().shouldAsk, false, "0.88 clears the default τ = 0.6");
  writeForgeConfig(root, (c) => ({ ...c, params: { [ASK]: 0.95 } }));
  assert.equal(gate().shouldAsk, false, "a repository value is ignored");
  writeUserConfig((c) => ({ ...c, params: { [ASK]: 0.95 } }));
  assert.equal(gate().shouldAsk, true, "the user's τ = 0.95 asks at 0.88");
  assert.equal(assessTask(task).shouldAsk, true, "assessTask reads the same value");
  assert.equal(assessTask(task, { askThreshold: 0.6 }).shouldAsk, false, "an explicit τ wins");
});

test("routing reads the tier cutoffs for its root", () => {
  freshHome();
  const root = fixture();
  const task = "write a function to check if a number is prime";
  const before = routeTask(root, task);
  assert.equal(before.key, "haiku", "trivial task → cheapest tier at the default cutoffs");
  writeForgeConfig(root, (c) => ({
    ...c,
    params: { [CUTOFFS]: { haiku: 0.05, sonnet: 0.1, opus: 0.15 } },
  }));
  const after = routeTask(root, task);
  assert.equal(after.score, before.score, "the score does not depend on the cutoffs");
  assert.notEqual(after.key, "haiku", `the lowered cutoffs move it up (got ${after.key})`);
});

// --------------------------------------------------------------------------
// Hook-path cost (FR-005).
// --------------------------------------------------------------------------

test("src/params.js imports only Node built-ins, brand.js and repo_config.js", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/params.js", import.meta.url)), "utf8");
  const specs = [...src.matchAll(/^import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.ok(specs.length > 0);
  for (const s of specs)
    assert.ok(
      s.startsWith("node:") || s === "./brand.js" || s === "./repo_config.js",
      `unexpected import ${s}`,
    );
  assert.doesNotMatch(src, /\bimport\(/, "no dynamic imports");
});

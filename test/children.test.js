// Child packages (scripts/children.mjs): every manifest under children/ is valid, its files
// exist, its copied code imports only files inside the child and node: built-ins, its leak
// allow-list matches exactly, and a build is complete, dependency-free, outside the repository
// and byte-identical when repeated. Negative cases run against a small fixture tree in a
// temporary folder. Offline and fast: nothing here runs npm (`check --isolated` does, in CI).
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertOutsideRepo,
  BUNDLES_FILE,
  buildChild,
  checkAll,
  childFiles,
  childNames,
  closure,
  compareLeaks,
  leakHits,
  loadBundles,
  loadManifest,
  planChild,
  scanImports,
  sourceIdentity,
  validateBundles,
  validateManifest,
  WORKFLOWS,
} from "../scripts/children.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = childNames(ROOT);
const BUNDLES = loadBundles(ROOT);
const ID = sourceIdentity(ROOT);
const SCOPE = `@${ID.owner.toLowerCase()}`;
const tmp = (label) => mkdtempSync(join(tmpdir(), `children-${label}-`));

test("there is at least one child, and agent-drivers is one", () => {
  assert.ok(NAMES.includes("agent-drivers"), NAMES.join(", "));
});

test("bundles.json and every manifest pass the schema", () => {
  assert.deepEqual(validateBundles(BUNDLES), []);
  for (const short of NAMES)
    assert.deepEqual(
      validateManifest(loadManifest(ROOT, short), { short, scope: SCOPE, bundles: BUNDLES }),
      [],
    );
});

test("every listed file and glob names at least one existing file, once", () => {
  for (const short of NAMES) {
    const sets = childFiles(ROOT, loadManifest(ROOT, short), BUNDLES);
    assert.deepEqual(sets.unmatched, [], short);
    assert.deepEqual(sets.duplicates, [], short);
    assert.ok(sets.published.length > 0, short);
  }
});

test("every relative import of a copied file resolves inside the child; published never imports dev", () => {
  for (const short of NAMES) {
    const sets = childFiles(ROOT, loadManifest(ROOT, short), BUNDLES);
    const all = new Set([...sets.published, ...sets.dev, "package.json", "brand.json"]);
    const dev = new Set(sets.dev);
    for (const f of [...sets.published, ...sets.dev].filter((x) => /\.m?js$/.test(x)))
      for (const { spec } of scanImports(readFileSync(join(ROOT, f), "utf8")))
        if (spec.startsWith(".")) {
          const t = posix.normalize(posix.join(posix.dirname(f), spec));
          assert.ok(all.has(t), `${short}: ${f} imports ${spec} (${t}), not in the child`);
          if (!dev.has(f)) assert.ok(!dev.has(t), `${short}: published ${f} imports dev ${t}`);
        }
  }
});

test("every bare import in a copied file (published and tests) is a node: built-in", () => {
  for (const short of NAMES) {
    const sets = childFiles(ROOT, loadManifest(ROOT, short), BUNDLES);
    for (const f of [...sets.published, ...sets.dev].filter((x) => /\.m?js$/.test(x)))
      for (const { spec } of scanImports(readFileSync(join(ROOT, f), "utf8")))
        if (!spec.startsWith(".")) assert.match(spec, /^node:/, `${short}: ${f} imports ${spec}`);
  }
});

test("leak counts match each child's allow-list exactly", () => {
  for (const short of NAMES) {
    const sets = childFiles(ROOT, loadManifest(ROOT, short), BUNDLES);
    const hits = new Map(
      [...sets.published, ...sets.dev].map((f) => [
        f,
        leakHits(readFileSync(join(ROOT, f), "utf8"), ID),
      ]),
    );
    assert.deepEqual(compareLeaks(hits, sets.leaks, `children/${short}`), []);
  }
});

test("the full offline check passes for every child", () => {
  assert.deepEqual(checkAll(ROOT), []);
});

test("closure follows relative imports transitively", () => {
  const c = closure(ROOT, "src/drivers/launch.js");
  assert.deepEqual(c.files, [
    "src/drivers/launch.js",
    "src/drivers/parsers.js",
    "src/drivers/table.js",
  ]);
  assert.deepEqual(c.bare, []);
  assert.deepEqual(c.missing, []);
});

test("the scanner sees static, re-export, bare, dynamic imports and ignores comments", () => {
  const text = [
    'import a from "./a.js";',
    'export { b } from "./b.js";',
    'import "./c.js";',
    'const d = await import("./d.js");',
    '// import e from "./e.js";',
    'const s = "import f from \\"./f.js\\"";',
  ].join("\n");
  assert.deepEqual(
    scanImports(text).map((i) => i.spec),
    ["./a.js", "./b.js", "./c.js", "./d.js"],
  );
});

test("the generated package.json has no dependencies, an explicit files list and the child's repo", () => {
  for (const short of NAMES) {
    const plan = planChild(ROOT, short);
    const pkg = plan.pkg;
    assert.equal(pkg.name, `${SCOPE}/${short}`);
    assert.equal(pkg.type, "module");
    assert.equal(pkg.engines.node, ">=22");
    assert.equal(pkg.license, "MIT");
    assert.equal("dependencies" in pkg, false);
    assert.equal("devDependencies" in pkg, false);
    assert.equal("workspaces" in pkg, false);
    assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0);
    for (const f of pkg.files) {
      assert.ok(!f.includes("*"), `files entry ${f} is a pattern`);
      assert.ok(plan.files.has(f), `files entry ${f} is not in the build`);
      assert.ok(!plan.dev.includes(f), `dev file ${f} would be published`);
    }
    assert.equal(pkg.repository.url, `git+https://github.com/${ID.owner}/${short}.git`);
    assert.deepEqual(pkg.publishConfig, { access: "public", provenance: true });
    for (const [k, v] of Object.entries(pkg.exports)) {
      const t = v.replace(/^\.\//, "");
      assert.ok(t === "package.json" || pkg.files.includes(t), `exports ${k} -> ${t}`);
      assert.ok(plan.files.has(t), `exports ${k} -> ${t} is not built`);
    }
    assert.match(pkg.version, new RegExp(`^${plan.manifest.series.replace(".", "\\.")}\\.\\d+$`));
    assert.match(pkg[ID.pkg].contentHash, /^[0-9a-f]{64}$/);
    assert.match(pkg.scripts.test, /^node --test /);
    for (const w of WORKFLOWS) assert.ok(plan.files.has(`.github/workflows/${w}`), w);
    assert.ok(plan.files.has("LICENSE") && plan.files.has("README.md"));
    // Copied files are byte-identical to the repository's.
    for (const f of [...plan.published, ...plan.dev])
      assert.ok(plan.files.get(f).equals(readFileSync(join(ROOT, f))), f);
  }
});

test("the content hash ignores the version but sees content", () => {
  const short = "agent-drivers";
  const a = planChild(ROOT, short, { version: "0.1.0" });
  const b = planChild(ROOT, short, { version: "0.1.7" });
  assert.equal(a.pkg[ID.pkg].contentHash, b.pkg[ID.pkg].contentHash);
  assert.throws(() => planChild(ROOT, short, { version: "0.2.0" }), /series 0\.1/);
  const m = { ...loadManifest(ROOT, short), description: "changed" };
  assert.notEqual(
    planChild(ROOT, short, { manifest: m }).pkg[ID.pkg].contentHash,
    a.pkg[ID.pkg].contentHash,
  );
});

/** Every file under `dir` as path → bytes. */
function snapshot(dir, rel = "", out = new Map()) {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) snapshot(dir, p, out);
    else out.set(p, readFileSync(join(dir, p)));
  }
  return out;
}

test("two builds of the same tree are byte-identical", () => {
  for (const short of NAMES) {
    const one = snapshot(buildChild(ROOT, short, { out: tmp("a") }).dir);
    const two = snapshot(buildChild(ROOT, short, { out: tmp("b") }).dir);
    assert.deepEqual([...one.keys()].sort(), [...two.keys()].sort());
    for (const [p, bytes] of one) assert.ok(bytes.equals(two.get(p)), p);
    assert.ok(one.has("package.json"));
  }
});

test("a rebuild over an earlier build replaces it; anything else is refused", () => {
  const out = tmp("re");
  buildChild(ROOT, "agent-drivers", { out });
  writeFileSync(join(out, "agent-drivers", "stray.txt"), "x");
  buildChild(ROOT, "agent-drivers", { out });
  assert.equal(existsSync(join(out, "agent-drivers", "stray.txt")), false);
  const other = tmp("other");
  mkdirSync(join(other, "agent-drivers"));
  writeFileSync(join(other, "agent-drivers", "keep.txt"), "x");
  assert.throws(() => buildChild(ROOT, "agent-drivers", { out: other }), /Refusing to overwrite/);
  assert.equal(readFileSync(join(other, "agent-drivers", "keep.txt"), "utf8"), "x");
});

test("build refuses an --out inside the repository and creates nothing", () => {
  const out = join(ROOT, "tmp-children-refused");
  assert.throws(() => buildChild(ROOT, "agent-drivers", { out }), /inside the repository/);
  assert.equal(existsSync(out), false);
  assert.throws(() => assertOutsideRepo(ROOT, ROOT), /inside the repository/);
  assert.throws(() => assertOutsideRepo(ROOT, join(ROOT, "children")), /inside the repository/);
  assert.doesNotThrow(() => assertOutsideRepo(ROOT, tmpdir()));
});

// ---------------------------------------------------------------------------------------
// Negative cases on a fixture tree: one child "demo" with two source files.
// ---------------------------------------------------------------------------------------

function fixtureTree({ a, manifest = {}, extra = {} }) {
  const root = tmp("fixture");
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  for (const f of ["brand.json", "LICENSE", ...WORKFLOWS.map((w) => `children/_template/${w}`)]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    copyFileSync(join(ROOT, f), join(root, f));
  }
  write(BUNDLES_FILE, JSON.stringify({ brand: { description: "x", files: ["src/brand.js"] } }));
  write("children/demo/README.md", "# demo\n");
  write("src/demo/a.js", a ?? 'import { b } from "./b.js";\nexport const a = b;\n');
  write("src/demo/b.js", "export const b = 1;\n");
  write("test/demo.test.js", 'import "node:test";\nimport "../src/demo/a.js";\n');
  for (const [rel, text] of Object.entries(extra)) write(rel, text);
  write(
    "children/demo/manifest.json",
    JSON.stringify({
      name: `${SCOPE}/demo`,
      description: "demo",
      keywords: [],
      kind: "mirror",
      series: "0.1",
      files: ["src/demo/a.js", "src/demo/b.js"],
      devFiles: ["test/demo.test.js"],
      exports: { ".": "./src/demo/a.js" },
      ...manifest,
    }),
  );
  return root;
}
const check = (root) => checkAll(root, { tracked: null });

test("fixture: the baseline tree passes and builds", () => {
  const root = fixtureTree({});
  assert.deepEqual(check(root), []);
  const { plan } = buildChild(root, "demo", { out: tmp("fixture-out") });
  assert.equal(plan.pkg.scripts.test, "node --test test/demo.test.js");
  assert.equal(plan.pkg[ID.pkg].commit, null, "no git checkout, no commit");
});

test("fixture: an unresolved import fails and names the file, the import and the fix", () => {
  const root = fixtureTree({ manifest: { files: ["src/demo/a.js"] } });
  const problems = check(root);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /children\/demo: src\/demo\/a\.js:1 imports "\.\/b\.js"/);
  assert.match(problems[0], /add src\/demo\/b\.js to files/);
});

test("fixture: a published file importing a dev file fails", () => {
  const root = fixtureTree({
    manifest: { files: ["src/demo/a.js"], devFiles: ["src/demo/b.js", "test/demo.test.js"] },
  });
  assert.match(check(root).join("\n"), /published but imports the dev file src\/demo\/b\.js/);
});

test("fixture: a non-builtin bare import fails, in source and in tests", () => {
  const root = fixtureTree({
    a: 'import pad from "left-pad";\nimport "fs";\nexport const a = pad;\n',
    manifest: { files: ["src/demo/a.js"] },
    extra: { "test/demo.test.js": 'import "node:test";\nimport chalk from "chalk";\n' },
  });
  const text = check(root).join("\n");
  assert.match(text, /src\/demo\/a\.js:1 imports "left-pad", which is not a node: built-in/);
  assert.match(text, /src\/demo\/a\.js:2 imports "fs"/);
  assert.match(text, /test\/demo\.test\.js:2 imports "chalk"/);
});

test("fixture: an unlisted leak fails with its line and the fix", () => {
  const root = fixtureTree({
    a: `// reads ${"FORGE"}_HOME\nexport const a = 1;\n`,
    manifest: { files: ["src/demo/a.js"] },
  });
  const problems = check(root);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], new RegExp(`src/demo/a\\.js:1: "${"FORGE"}_HOME"`));
  assert.match(problems[0], /brand token/);
});

test("fixture: a listed leak passes; a stale count or a stale entry fails", () => {
  const word = ID.cli;
  const a = `// the ${word} cache lives in ~/.${word}\nexport const a = 1;\n`;
  const files = ["src/demo/a.js"];
  const ok = fixtureTree({
    a,
    manifest: { files, leaks: [{ file: "src/demo/a.js", hits: 2, reason: "comment" }] },
  });
  assert.deepEqual(check(ok), []);
  const stale = fixtureTree({
    a,
    manifest: { files, leaks: [{ file: "src/demo/a.js", hits: 3, reason: "comment" }] },
  });
  assert.match(check(stale).join("\n"), /says 3 hit\(s\), found 2/);
  const pattern = fixtureTree({
    a,
    manifest: {
      files,
      leaks: [
        { file: "src/demo/a.js", pattern: word, hits: 1, reason: "comment" },
        { file: "src/demo/a.js", pattern: `.${word}`, hits: 2, reason: "comment" },
      ],
    },
  });
  assert.match(
    check(pattern).join("\n"),
    new RegExp(`entry "\\.${word}" says 2 hit\\(s\\), found 1`),
  );
  const gone = fixtureTree({
    manifest: { leaks: [{ file: "src/demo/a.js", hits: 1, reason: "was there once" }] },
  });
  assert.match(check(gone).join("\n"), /says 1 hit\(s\), found 0.*or remove the entry/);
});

test("fixture: exports must point at published files; schema errors are reported", () => {
  const root = fixtureTree({ manifest: { exports: { ".": "./test/demo.test.js" } } });
  assert.match(check(root).join("\n"), /exports\["\."\] points at test\/demo\.test\.js/);
  const bad = fixtureTree({ manifest: { kind: "fork", series: "1", surprise: true } });
  const text = check(bad).join("\n");
  assert.match(text, /kind must be one of mirror, moved/);
  assert.match(text, /series must be/);
  assert.match(text, /unknown key "surprise"/);
});

test("fixture: a file in two manifests outside a bundle fails; through a bundle it passes", () => {
  const second = JSON.stringify({
    name: `${SCOPE}/other`,
    description: "other",
    keywords: [],
    kind: "mirror",
    series: "0.1",
    files: ["src/demo/b.js"],
    exports: { ".": "./src/demo/b.js" },
  });
  const root = fixtureTree({
    extra: { "children/other/manifest.json": second, "children/other/README.md": "# other\n" },
  });
  assert.match(
    check(root).join("\n"),
    /src\/demo\/b\.js is listed by children\/demo and children\/other/,
  );
  const brand = fixtureTree({
    manifest: {
      use: ["brand"],
      brand: { brand: "Demo", cli: "demo", pkg: "demo", home: "~/.demo" },
    },
    extra: { "src/brand.js": readFileSync(join(ROOT, "src/brand.js"), "utf8") },
  });
  const problems = check(brand);
  assert.ok(!problems.some((p) => /listed by/.test(p)), problems.join("\n"));
  const { plan } = buildChild(brand, "demo", { out: tmp("brand-out") });
  assert.ok(plan.pkg.files.includes("brand.json") && plan.pkg.files.includes("src/brand.js"));
  assert.deepEqual(JSON.parse(plan.files.get("brand.json").toString()).cli, "demo");
});

test("fixture: a bundle file listed directly in a manifest fails", () => {
  const root = fixtureTree({
    manifest: {
      files: ["src/demo/a.js", "src/demo/b.js", "src/brand.js"],
      brand: { brand: "Demo", cli: "demo", pkg: "demo", home: "~/.demo" },
    },
    extra: { "src/brand.js": "export const BRAND = {};\n" },
  });
  assert.match(
    check(root).join("\n"),
    /src\/brand\.js belongs to bundle "brand".*add "brand" to "use"/,
  );
});

test("fixture: including src/brand.js without a brand object fails", () => {
  const root = fixtureTree({
    manifest: { use: ["brand"] },
    extra: { "src/brand.js": "export const BRAND = {};\n" },
  });
  assert.match(check(root).join("\n"), /"brand" is required/);
});

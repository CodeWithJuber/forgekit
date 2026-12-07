// Child packages (scripts/children.mjs): every manifest under children/ is valid, its files
// exist, its copied code imports only files inside the child and node: built-ins, its leak
// allow-list matches exactly, and a build is complete, dependency-free, outside the repository
// and byte-identical when repeated. Negative cases run against a small fixture tree in a
// temporary folder. Offline and fast: nothing here runs npm (`check --isolated` does, in CI).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  CLI_GENERATED,
  checkAll,
  childFiles,
  childNames,
  cliFiles,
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
import { MOVED } from "../src/commands_moved.js";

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

// Copied and generated code alike (bin.js and src/commands.js of a child with a command line).
test("every relative import of a child's code resolves inside the child; published never imports dev", () => {
  for (const short of NAMES) {
    const plan = planChild(ROOT, short);
    const all = new Set(plan.files.keys());
    const dev = new Set(plan.dev);
    for (const f of [...plan.files.keys()].filter((x) => /\.m?js$/.test(x)))
      for (const { spec } of scanImports(plan.files.get(f).toString()))
        if (spec.startsWith(".")) {
          const t = posix.normalize(posix.join(posix.dirname(f), spec));
          assert.ok(all.has(t), `${short}: ${f} imports ${spec} (${t}), not in the child`);
          if (!dev.has(f)) assert.ok(!dev.has(t), `${short}: published ${f} imports dev ${t}`);
        }
  }
});

test("every bare import in a child's code (published, generated and tests) is a node: built-in", () => {
  for (const short of NAMES) {
    const plan = planChild(ROOT, short);
    for (const f of [...plan.files.keys()].filter((x) => /\.m?js$/.test(x)))
      for (const { spec } of scanImports(plan.files.get(f).toString()))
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
    // Generated code cannot be allow-listed, so it must have no hit at all.
    for (const [f, bytes] of cliFiles(loadManifest(ROOT, short)) ?? [])
      assert.deepEqual(leakHits(bytes.toString(), ID), [], `${short}: generated ${f}`);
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
    assert.match(pkg[ID.pkg].treeHash, /^[0-9a-f]{64}$/);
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
  assert.equal(a.pkg[ID.pkg].treeHash, b.pkg[ID.pkg].treeHash);
  assert.throws(() => planChild(ROOT, short, { version: "0.2.0" }), /series 0\.1/);
  const m = { ...loadManifest(ROOT, short), description: "changed" };
  assert.notEqual(
    planChild(ROOT, short, { manifest: m }).pkg[ID.pkg].treeHash,
    a.pkg[ID.pkg].treeHash,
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

// ---------------------------------------------------------------------------------------
// A child with a command line (manifest `cli`): mail-audit.
// ---------------------------------------------------------------------------------------

test("the CLI child builds with bin, no dependencies, the generated files and brand.json solo", () => {
  const plan = planChild(ROOT, "mail-audit");
  const { command } = plan.manifest.cli;
  assert.deepEqual(plan.pkg.bin, { [command]: "bin.js" });
  assert.equal("dependencies" in plan.pkg, false);
  for (const g of CLI_GENERATED) {
    assert.ok(plan.pkg.files.includes(g), `package.json files lists ${g}`);
    assert.ok(plan.packed.includes(g), `npm pack is expected to include ${g}`);
    assert.ok(plan.generated.includes(g), `${g} is generated, not copied`);
    assert.ok(!plan.published.includes(g) && !plan.dev.includes(g), `${g} is not a copied file`);
  }
  assert.deepEqual(plan.executable, ["bin.js"]);
  assert.match(plan.files.get("bin.js").toString(), /^#!\/usr\/bin\/env node\n/);
  const brand = JSON.parse(plan.files.get("brand.json").toString());
  assert.equal(brand.solo, command);
  assert.equal(brand.cli, command);
  // A library child has no bin and no solo.
  const lib = planChild(ROOT, "certify");
  assert.equal("bin" in lib.pkg, false);
  assert.equal("solo" in JSON.parse(lib.files.get("brand.json").toString()), false);
});

test("the built CLI child's bin.js prints its help as `<command> …`, offline", () => {
  const { dir, plan } = buildChild(ROOT, "mail-audit", { out: tmp("bin") });
  const { command } = plan.manifest.cli;
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  const r = spawnSync(process.execPath, [join(dir, "bin.js"), "--help"], {
    cwd: tmpdir(),
    encoding: "utf8",
    env,
    timeout: 20_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`^ {2}${command} <domain> \\[--selector <s>\\]… \\[--json\\]$`, "m"),
  );
  assert.ok(!r.stdout.includes(`${ID.cli} ${command}`), r.stdout);
  const none = spawnSync(process.execPath, [join(dir, "bin.js")], { encoding: "utf8", env });
  assert.equal(none.status, 1);
  assert.match(none.stderr, new RegExp(`^${command}: needs a domain`));
});

test("a manifest with a bad cli is refused with a message naming the problem", () => {
  const cli = {
    command: "demo",
    handler: "src/demo/a.js#a",
    entry: "src/demo/b.js#b",
  };
  const brand = { brand: "Demo", cli: "demo", pkg: "demo", home: "~/.demo" };
  const at = { short: "demo", scope: SCOPE, bundles: {} };
  const base = {
    name: `${SCOPE}/demo`,
    description: "demo",
    keywords: [],
    kind: "moved",
    series: "0.1",
    files: ["src/demo/a.js", "src/demo/b.js"],
    exports: { ".": "./src/demo/a.js" },
    brand,
  };
  assert.deepEqual(validateManifest({ ...base, cli }, at), []);
  const { entry: _, ...noEntry } = cli;
  assert.match(validateManifest({ ...base, cli: noEntry }, at).join("\n"), /cli\.entry must be/);
  assert.match(
    validateManifest({ ...base, cli, brand: { ...brand, cli: "other" } }, at).join("\n"),
    /brand\.cli must equal cli\.command \("demo"\)/,
  );
  const { brand: __, ...noBrand } = base;
  assert.match(validateManifest({ ...noBrand, cli }, at).join("\n"), /cli needs "brand"/);
  assert.match(
    validateManifest({ ...base, cli: { ...cli, extra: 1 } }, at).join("\n"),
    /cli has unknown key "extra"/,
  );

  const tree = (manifest) =>
    fixtureTree({
      manifest: { kind: "moved", brand, cli, ...manifest },
      extra: { "src/commands.js": "export const COMMANDS = {};\n" },
    });
  const unpublished = tree({ files: ["src/demo/a.js"], devFiles: ["src/demo/b.js"] });
  assert.match(
    check(unpublished).join("\n"),
    /cli\.entry names src\/demo\/b\.js, which is not a published file/,
  );
  assert.throws(() => planChild(unpublished, "demo"), /cli\.entry names src\/demo\/b\.js/);
  const listed = tree({ files: ["src/demo/a.js", "src/demo/b.js", "src/commands.js"] });
  assert.match(
    check(listed).join("\n"),
    /src\/commands\.js is listed, but it is generated for a child with a command line/,
  );
  assert.throws(() => planChild(listed, "demo"), /src\/commands\.js is listed/);
});

test("the MOVED table and the manifests of kind moved agree both ways", () => {
  const moved = NAMES.map((short) => loadManifest(ROOT, short)).filter((m) => m.kind === "moved");
  for (const [cmd, e] of Object.entries(MOVED)) {
    const m = moved.find((x) => x.name === e.pkg);
    assert.ok(m, `MOVED["${cmd}"] names ${e.pkg}, which has no manifest of kind "moved"`);
    assert.equal(m.cli?.command, e.bin, `${e.pkg}: cli.command is the MOVED entry's bin`);
  }
  for (const m of moved)
    assert.ok(
      Object.values(MOVED).some((e) => e.pkg === m.name),
      `${m.name} is of kind "moved" but has no entry in src/commands_moved.js MOVED`,
    );
});

test("ADR 0012 is accepted, ADR 0009 stays accepted and names it, and the catalogue lists every child", () => {
  const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
  assert.match(
    read("docs/adr/0012-child-packages-generated-from-one-tree.md"),
    /^- Status: accepted$/m,
  );
  const adr9 = read("docs/adr/0009-one-repo-many-plugins.md");
  assert.match(adr9, /^- Status: accepted$/m);
  assert.match(adr9, /^- Amended by: .*\(0012-child-packages-generated-from-one-tree\.md\)/m);
  const catalogue = read("docs/PACKAGES.md");
  for (const short of NAMES)
    assert.ok(
      catalogue.includes(`\`${loadManifest(ROOT, short).name}\``),
      `docs/PACKAGES.md does not list the ${short} child`,
    );
});

test("the quality gate builds every child outside the repository and runs its tests", () => {
  const gate = readFileSync(join(ROOT, ".github/workflows/reusable-quality-gate.yml"), "utf8");
  assert.match(gate, /^\s+run: node scripts\/children\.mjs check --isolated\b/m);
});

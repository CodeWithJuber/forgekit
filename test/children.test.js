// Child packages (scripts/children.mjs): every manifest under children/ is valid, its files
// exist, its copied code imports only files inside the child and node: built-ins, its leak
// allow-list matches exactly, and a build is complete, dependency-free, outside the repository
// and byte-identical when repeated. Negative cases run against a small fixture tree in a
// temporary folder. Offline and fast: nothing here runs npm (`check --isolated` does, in CI).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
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
  buildMarketplace,
  CLI_GENERATED,
  checkAll,
  checkChild,
  childFiles,
  childNames,
  cliFiles,
  closure,
  compareLeaks,
  expandGlob,
  exportedNames,
  globRegExp,
  leakHits,
  loadBundles,
  loadManifest,
  MARKETPLACE_FILE,
  movedProblems,
  notes,
  PLUGIN_VALIDATOR,
  PLUGIN_WORKFLOW,
  planChild,
  pluginLayout,
  pluginTreeProblems,
  runCheck,
  scanImports,
  scanRootReads,
  shellSafe,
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
    const m = loadManifest(ROOT, short);
    const sets = childFiles(ROOT, m, BUNDLES);
    assert.deepEqual(sets.unmatched, [], short);
    assert.deepEqual(sets.duplicates, [], short);
    // A plugin child (kind "plugin") may consist of skills and agents alone.
    if (m.kind !== "plugin") assert.ok(sets.published.length > 0, short);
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
    const m = loadManifest(ROOT, short);
    const sets = childFiles(ROOT, m, BUNDLES);
    // Plugin files are scanned too (the child's own skills, hooks, bin/ and .mcp.json, and the
    // skill and agent folders a plugin child copies), except the skill and agent files that
    // "requires" exempts.
    const layout = pluginLayout(ROOT, short, m, sets);
    const exempt = m.kind === "plugin" && m.requires !== undefined ? layout.skillSources : null;
    const scanned = [...new Set([...sets.published, ...sets.dev, ...layout.extra.values()])];
    const hits = new Map(
      scanned
        .filter((f) => !exempt?.has(f))
        .map((f) => [f, leakHits(readFileSync(join(ROOT, f), "utf8"), ID)]),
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
  // A plugin child (kind "plugin") has no npm package, so no package.json.
  for (const short of NAMES.filter((n) => loadManifest(ROOT, n).kind !== "plugin")) {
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
    // The stamped manifest: package.json, or plugin.json for a plugin child (kind "plugin").
    const plugin = loadManifest(ROOT, short).kind === "plugin";
    assert.ok(one.has(plugin ? ".claude-plugin/plugin.json" : "package.json"), short);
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
  const templates = [...WORKFLOWS, PLUGIN_WORKFLOW].map((w) => `children/_template/${w}`);
  for (const f of ["brand.json", "LICENSE", ...templates]) {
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

/** Run git in a fixture with a fixed identity and no signing. */
function git(root, ...args) {
  const r = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** A fixture tree that is a git checkout with everything committed once. */
function gitFixture(opts) {
  const root = fixtureTree(opts);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}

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
  // mail-audit is self-hosted, so it also ships the billing guard as an executable.
  assert.deepEqual(plan.executable, ["bin.js", "scripts/ci/no-github-billing.sh"]);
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

test("the MOVED table and the manifests of kind moved agree, through the whole lifecycle", () => {
  const manifests = NAMES.map((short) => loadManifest(ROOT, short));
  assert.deepEqual(movedProblems(MOVED, manifests), []);
  const pkg = `${SCOPE}/demo`;
  const demo = { name: pkg, kind: "moved", cli: { command: "demo" } };
  const entry = { pkg, bin: "demo", published: null, removeIn: null, removed: null };
  // Still here: the manifest must exist, of kind moved, with cli.command equal to bin.
  assert.deepEqual(movedProblems({ demo: entry }, [demo]), []);
  assert.match(
    movedProblems({ demo: entry }, []).join("\n"),
    /MOVED\["demo"\] names .*demo, which has no manifest of kind "moved"/,
  );
  assert.match(
    movedProblems({ demo: { ...entry, bin: "other" } }, [demo]).join("\n"),
    /MOVED\["demo"\]\.bin is "other", but children\/demo\/manifest\.json has cli\.command "demo"/,
  );
  // Removed: forgekit deleted the code and the folder; the entry stays for the pointer.
  const removed = { ...entry, published: "0.1.0", removeIn: "9.0.0", removed: "9.0.0" };
  assert.deepEqual(movedProblems({ demo: removed }, []), []);
  assert.match(
    movedProblems({ demo: removed }, [demo]).join("\n"),
    /removed in 9\.0\.0, but children\/demo\/manifest\.json .* still exists/,
  );
  // A manifest of kind moved needs an entry.
  assert.match(
    movedProblems({}, [demo]).join("\n"),
    /children\/demo\/manifest\.json is of kind "moved" but .*demo has no entry in the MOVED table/,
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

// ---------------------------------------------------------------------------------------
// Review fixes: build targets, untracked files, globs, names, notes, exports, root reads,
// the leak scan, check --json --isolated and Windows quoting.
// ---------------------------------------------------------------------------------------

test("build refuses a target folder that is a symbolic link into the repository", (t) => {
  const root = fixtureTree({});
  const out = tmp("link-out");
  const inRepo = join(root, "src", "demo");
  try {
    symlinkSync(inRepo, join(out, "demo"), "dir");
  } catch (e) {
    if (process.platform === "win32" && /** @type {any} */ (e).code === "EPERM")
      return t.skip("creating a symbolic link needs a privilege on Windows");
    throw e;
  }
  assert.throws(() => buildChild(root, "demo", { out }), /demo: it is a symbolic link/);
  assert.equal(existsSync(join(inRepo, "package.json")), false);
  assert.deepEqual(readdirSync(inRepo).sort(), ["a.js", "b.js"]);
});

test("in a git checkout, build refuses a file a glob matched that git does not track", () => {
  const root = gitFixture({ manifest: { files: ["src/demo/*.js"] } });
  writeFileSync(join(root, "src", "demo", "local.js"), "export const local = 1;\n");
  const out = tmp("untracked-out");
  assert.throws(
    () => buildChild(root, "demo", { out }),
    /children\/demo: src\/demo\/local\.js is not tracked by git.*commit it.*children\/demo\/manifest\.json.*narrow the glob/,
  );
  assert.equal(existsSync(join(out, "demo")), false);
  const text = checkAll(root).join("\n");
  assert.match(text, /src\/demo\/local\.js is not tracked by git/);
  assert.doesNotMatch(text, /git add/);
  // Committed, it builds.
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "local");
  assert.ok(buildChild(root, "demo", { out }).plan.published.includes("src/demo/local.js"));
});

test("globs: ** is any number of whole folders, a trailing ** everything below, * one segment", () => {
  assert.ok(globRegExp("src/**/*.js").test("src/a.js"));
  assert.ok(globRegExp("src/**/*.js").test("src/x/y/a.js"));
  assert.ok(globRegExp("src/**/brand.js").test("src/brand.js"));
  assert.ok(!globRegExp("src/**/brand.js").test("src/xbrand.js"));
  assert.ok(globRegExp("test/fixtures/**").test("test/fixtures/a/b/c.json"));
  assert.ok(!globRegExp("src/*.js").test("src/x/a.js"));
  assert.ok(!globRegExp("src/*").test("src/x/a.js"));
  const root = fixtureTree({
    extra: {
      "src/top.js": "",
      "src/brand.js": "",
      "src/x/y/deep.js": "",
      "test/fixtures/c.txt": "",
      "test/fixtures/a/b.json": "",
    },
  });
  assert.deepEqual(expandGlob(root, "src/**/*.js"), [
    "src/brand.js",
    "src/demo/a.js",
    "src/demo/b.js",
    "src/top.js",
    "src/x/y/deep.js",
  ]);
  assert.deepEqual(expandGlob(root, "src/**/brand.js"), ["src/brand.js"]);
  assert.deepEqual(expandGlob(root, "src/*.js"), ["src/brand.js", "src/top.js"]);
  assert.deepEqual(expandGlob(root, "test/fixtures/**"), [
    "test/fixtures/a/b.json",
    "test/fixtures/c.txt",
  ]);
});

test("a child folder name must be lower-case kebab; the source repo must be a plain GitHub URL", () => {
  const at = (short) => ({ short, scope: SCOPE, bundles: {} });
  for (const short of ["My Pkg", "demo\nname", "-demo", "a".repeat(65)])
    assert.match(
      validateManifest({}, at(short)).join("\n"),
      /is not a valid child name\. Fix: rename the folder/,
      JSON.stringify(short),
    );
  assert.doesNotMatch(validateManifest({}, at("a".repeat(64))).join("\n"), /valid child name/);
  const root = fixtureTree({ extra: { "children/My Pkg/manifest.json": "{}" } });
  assert.match(check(root).join("\n"), /"My Pkg" is not a valid child name/);
  assert.throws(() => planChild(root, "My Pkg"), /not a valid child name/);
  const brand = JSON.parse(readFileSync(join(ROOT, "brand.json"), "utf8"));
  for (const repo of ["https://github.com/own\ner/x", "https://github.com/owner/x y"]) {
    const bad = fixtureTree({
      extra: { "brand.json": JSON.stringify({ ...brand, site: { ...brand.site, repo } }) },
    });
    assert.throws(() => sourceIdentity(bad), /not a GitHub URL/);
  }
});

test("notes resolves --since to a commit and never passes it to git as an option", () => {
  const root = gitFixture({});
  const first = git(root, "rev-parse", "--short", "HEAD");
  writeFileSync(join(root, "src", "demo", "b.js"), "export const b = 2;\n");
  git(root, "commit", "-q", "-am", "b becomes 2");
  assert.equal(notes(root, "demo", first), "- b becomes 2");
  const pwn = join(tmp("notes"), "pwn");
  assert.throws(() => notes(root, "demo", `--output=${pwn}`), /is not a commit/);
  assert.equal(existsSync(pwn), false);
  assert.throws(() => notes(root, "demo", "no-such-ref"), /does not name a commit/);
});

test("cli.handler and cli.entry must be exported; imports from a generated file must exist there", () => {
  const brand = { brand: "Demo", cli: "demo", pkg: "demo", home: "~/.demo" };
  const cli = { command: "demo", handler: "src/demo/a.js#a", entry: "src/demo/b.js#b" };
  const tree = (manifest, extra = {}) =>
    fixtureTree({ manifest: { kind: "moved", brand, ...manifest }, extra });
  const ok = tree({ cli });
  assert.doesNotMatch(check(ok).join("\n"), /does not export|exports only/);
  const missing = tree({ cli: { ...cli, handler: "src/demo/a.js#run" } });
  const want =
    /children\/demo: cli\.handler names run in src\/demo\/a\.js, but src\/demo\/a\.js does not export run\. Fix:/;
  assert.match(check(missing).join("\n"), want);
  assert.throws(() => planChild(missing, "demo"), want);
  const uses = tree(
    { cli, files: ["src/demo/a.js", "src/demo/b.js", "src/demo/uses.js"] },
    {
      "src/demo/uses.js":
        'import { COMMANDS, listAll } from "../commands.js";\nexport const u = COMMANDS;\n',
    },
  );
  const wantImport =
    /src\/demo\/uses\.js:1 imports listAll from "\.\.\/commands\.js", but src\/commands\.js is generated for this child and exports only COMMANDS, commandHelp\. Fix:/;
  assert.match(check(uses).join("\n"), wantImport);
  assert.throws(() => planChild(uses, "demo"), wantImport);
  // The scanner reads declarations and lists, not comments or strings.
  const ex = exportedNames(
    'export async function f() {}\nexport class K {}\nexport let x = 1;\nexport { p, q as r };\n// export const c = 1;\nconst s = "export const d = 1";\n',
  );
  assert.deepEqual([...ex.names].sort(), ["K", "f", "r", "p", "x"].sort());
});

test("a published file reading a package-root path through BRAND.root needs that path in the child", () => {
  const m = loadManifest(ROOT, "certify");
  const manifest = { ...m, files: m.files.filter((f) => f !== "data/ci_attention.json") };
  assert.match(
    checkChild(ROOT, "certify", { manifest, tracked: null }).join("\n"),
    /children\/certify: src\/certify\/ci_attention\.js:\d+ reads data\/ci_attention\.json from the package root \(BRAND\.root\).*Fix: add data\/ci_attention\.json to files/,
  );
  assert.deepEqual(
    scanRootReads(
      'join(BRAND.root, "data", "x.json");\njoin(BRAND.root, name);\npath.resolve(BRAND.root, "a/", \'b\',);\njoin(BRAND.root, `t`);\n',
    ).map((r) => [r.path, r.line]),
    [
      ["data/x.json", 1],
      ["a/b", 3],
    ],
  );
});

test("the leak scan sees the CLI word after a dot and every case of <word>_<name>", () => {
  const w = ID.cli;
  const W = w[0].toUpperCase() + w.slice(1);
  const text = `x.${w} api.${w}.dev ${w}_state.json .${w}_cache ${W}_Token ~/.${w}/x`;
  assert.deepEqual(
    leakHits(text, ID).map((h) => h.text),
    [w, w, `${w}_state`, `${w}_cache`, `${W}_Token`, `.${w}`],
  );
  // A standalone home folder counts once, not also as the bare word.
  assert.deepEqual(
    leakHits(`"~/.${w}"`, ID).map((h) => h.text),
    [`.${w}`],
  );
});

test("check --json --isolated prints exactly one JSON object with the isolated results", () => {
  const root = fixtureTree({});
  const run = (opts, runChild) => {
    const out = [];
    const err = [];
    const status = runCheck(root, opts, {
      print: (s) => out.push(s),
      warn: (s) => err.push(s),
      runChild,
    });
    return { status, out, err };
  };
  const iso = tmp("iso");
  const fine = run({ json: true, isolated: true, out: iso }, (_r, short, _o, log) => {
    log(`${short}: built\n${short}: tested`);
    return [];
  });
  assert.equal(fine.status, 0);
  assert.equal(fine.out.length, 1);
  assert.deepEqual(JSON.parse(fine.out[0]), {
    ok: true,
    problems: [],
    isolated: { out: iso, children: ["demo"], failures: [], log: ["demo: built", "demo: tested"] },
  });
  const failed = run({ json: true, isolated: true, out: iso }, () => {
    throw new Error("npm missing");
  });
  assert.equal(failed.status, 1);
  assert.equal(failed.out.length, 1);
  assert.deepEqual(JSON.parse(failed.out[0]).isolated.failures, ["children/demo: npm missing"]);
  const plain = run({ json: true }, () => assert.fail("not isolated"));
  assert.deepEqual(JSON.parse(plain.out.join("\n")), { ok: true, problems: [] });
  const broken = fixtureTree({ manifest: { files: ["src/demo/a.js"] } });
  const out = [];
  assert.equal(
    runCheck(
      broken,
      { json: true, isolated: true },
      { print: (s) => out.push(s), warn: () => {}, runChild: () => assert.fail("not run") },
    ),
    1,
  );
  assert.equal(JSON.parse(out.join("\n")).isolated, null);
});

test("Windows shell quoting wraps only what holds whitespace; elsewhere nothing changes", () => {
  const args = ["pack", "--pack-destination", "C:\\a b\\c"];
  const posixOut = shellSafe("/usr/bin/npm", args, "linux");
  assert.equal(posixOut[0], "/usr/bin/npm");
  assert.equal(posixOut[1], args);
  assert.deepEqual(shellSafe("C:\\Program Files\\nodejs\\npm.cmd", args, "win32"), [
    '"C:\\Program Files\\nodejs\\npm.cmd"',
    ["pack", "--pack-destination", '"C:\\a b\\c"'],
  ]);
});

// ---------------------------------------------------------------------------------------
// Command-line forms (cli.bin, cli.commands), Claude Code plugins (a package with "plugin",
// kind "plugin"), the marketplace and devUse. Fixtures as above; nothing here runs npm.
// ---------------------------------------------------------------------------------------

/** `${CLAUDE_PLUGIN_ROOT}`, as hook and MCP configurations write it. */
const PLUGIN_ROOT = `\${CLAUDE_PLUGIN_ROOT}`;
const CLI_KIT = [
  "src/fmt.js",
  "src/math.js",
  "src/cli/args.js",
  "src/command_help.js",
  "src/cli/help_render.js",
];
/** The brand layer's contract (BRAND, commandLine), small, so the fixture is stable. */
const FIXTURE_BRAND = `import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));
const brand = read("brand.json");
export const BRAND = Object.freeze({ ...brand, version: read("package.json").version, root });
export const commandLine = (name) => (brand.solo === name ? brand.cli : \`\${brand.cli} \${name}\`);
`;
const ENTRIES = `import { commandLine } from "../brand.js";
export const SCAN_COMMAND = {
  summary: "scan a folder for problems",
  usage: \`\${commandLine("scan")} <dir> [--json]\`,
  strict: true,
  flags: [{ flag: "--json", desc: "machine-readable output" }],
  examples: [\`\${commandLine("scan")} .\`],
};
export const FIX_COMMAND = "fix what scan found";
`;
const HANDLERS = `export async function handleScan(argv) {
  console.log(\`scan ran: \${JSON.stringify(argv)}\`);
}
export function handleFix(argv) {
  console.log(\`fix ran: \${JSON.stringify(argv)}\`);
}
`;
const SCAN = {
  command: "scan",
  handler: "src/demo/cli.js#handleScan",
  entry: "src/demo/entries.js#SCAN_COMMAND",
};
const FIX = {
  command: "fix",
  handler: "src/demo/cli.js#handleFix",
  entry: "src/demo/entries.js#FIX_COMMAND",
};
const MULTI = { bin: "agent-security", commands: [SCAN, FIX] };

/** A fixture whose child "demo" has a command line: the real cli-kit and a small brand.js. */
function cliFixture({ cli, bin, manifest = {}, extra = {} }) {
  return fixtureTree({
    manifest: {
      use: ["brand", "cli-kit"],
      brand: { brand: "Demo", cli: bin, pkg: `${SCOPE}/demo`, home: `~/.${bin}` },
      files: ["src/demo/a.js", "src/demo/b.js", "src/demo/cli.js", "src/demo/entries.js"],
      cli,
      ...manifest,
    },
    extra: {
      [BUNDLES_FILE]: JSON.stringify({
        brand: { description: "x", files: ["src/brand.js"] },
        "cli-kit": { description: "x", files: CLI_KIT },
      }),
      "src/brand.js": FIXTURE_BRAND,
      ...Object.fromEntries(CLI_KIT.map((f) => [f, readFileSync(join(ROOT, f), "utf8")])),
      "src/demo/entries.js": ENTRIES,
      "src/demo/cli.js": HANDLERS,
      ...extra,
    },
  });
}

/** Run a built child's bin.js (or another file) with node, colours off. */
function runBin(file, ...args) {
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  return spawnSync(process.execPath, [file, ...args], {
    cwd: tmpdir(),
    encoding: "utf8",
    env,
    timeout: 20_000,
  });
}

test("a renamed command: cli.bin is the executable, brand.json keeps solo, commandLine prints the bin", () => {
  const cli = { ...SCAN, bin: "code-scan" };
  const root = cliFixture({ cli, bin: "code-scan" });
  assert.deepEqual(check(root), []);
  const { plan, dir } = buildChild(root, "demo", { out: tmp("renamed") });
  assert.deepEqual(plan.pkg.bin, { "code-scan": "bin.js" });
  const brand = JSON.parse(plan.files.get("brand.json").toString());
  assert.equal(brand.solo, "scan");
  assert.equal(brand.cli, "code-scan");
  // The repository's own src/brand.js, run against the generated brand.json and package.json.
  writeFileSync(join(dir, "src", "brand.js"), readFileSync(join(ROOT, "src", "brand.js")));
  const line = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import { commandLine } from "./src/brand.js"; console.log(commandLine("scan"));',
    ],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(line.stdout, "code-scan\n", line.stderr);
  const help = runBin(join(dir, "bin.js"), "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^ {2}code-scan <dir> \[--json\]$/m);
  // brand.cli is the executable; the MOVED table names the executable and keeps the command.
  const at = { short: "demo", scope: SCOPE, bundles: {} };
  const m = loadManifest(root, "demo");
  assert.match(
    validateManifest(
      { ...m, brand: { ...m.brand, cli: "scan" } },
      { ...at, bundles: BUNDLES },
    ).join("\n"),
    /brand\.cli must equal cli\.bin \("code-scan"\)/,
  );
  assert.match(
    validateManifest({ ...m, cli: { ...cli, bin: "Code Scan" } }, at).join("\n"),
    /cli\.bin must be a lower-case kebab executable name/,
  );
  const moved = { name: m.name, kind: "moved", cli };
  const entry = { pkg: m.name, bin: "code-scan", published: null, removeIn: null, removed: null };
  assert.deepEqual(movedProblems({ scan: entry }, [moved]), []);
  assert.match(
    movedProblems({ scan: { ...entry, bin: "scan" } }, [moved]).join("\n"),
    /MOVED\["scan"\]\.bin is "scan", but children\/demo\/manifest\.json has cli\.bin "code-scan"/,
  );
  assert.match(
    movedProblems({ other: entry }, [moved]).join("\n"),
    /MOVED\["other"\] is not a command of children\/demo\/manifest\.json \(its commands: scan\)/,
  );
});

test("several commands: bin.js lists them, prints the version, refuses an unknown one and runs each", () => {
  const root = cliFixture({ cli: MULTI, bin: "agent-security" });
  assert.deepEqual(check(root), []);
  const { plan, dir } = buildChild(root, "demo", { out: tmp("multi") });
  assert.deepEqual(plan.pkg.bin, { "agent-security": "bin.js" });
  assert.deepEqual(plan.executable, ["bin.js"]);
  assert.equal("solo" in JSON.parse(plan.files.get("brand.json").toString()), false);
  assert.deepEqual([...exportedNames(plan.files.get("src/commands.js").toString()).names].sort(), [
    "COMMANDS",
    "commandHelp",
  ]);
  const bin = join(dir, "bin.js");
  for (const args of [[], ["--help"], ["-h"]]) {
    const r = runBin(bin, ...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage: agent-security <command> \[flags\]$/m);
    assert.match(r.stdout, /^ {2}scan {2}scan a folder for problems$/m);
    assert.match(r.stdout, /^ {2}fix {3}fix what scan found$/m);
  }
  assert.equal(runBin(bin, "--version").stdout, "0.1.0\n");
  const unknown = runBin(bin, "nope");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^agent-security: unknown command nope\n/);
  assert.match(unknown.stderr, /^ {2}scan {2}/m);
  const help = runBin(bin, "scan", "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^ {2}agent-security scan <dir> \[--json\]$/m);
  assert.ok(!help.stdout.includes(`${ID.cli} scan`), help.stdout);
  assert.equal(runBin(bin, "scan", "x", "--json").stdout, 'scan ran: ["scan","x","--json"]\n');
  const flag = runBin(bin, "scan", "--jsn");
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /^agent-security scan: unknown flag --jsn/);
  assert.equal(runBin(bin, "fix", "a").stdout, 'fix ran: ["fix","a"]\n');

  // The schema: at least two commands, each once, a bin, and brand.cli equal to it.
  const m = loadManifest(root, "demo");
  const at = { short: "demo", scope: SCOPE, bundles: BUNDLES };
  const text = (cli, brand = m.brand) => validateManifest({ ...m, cli, brand }, at).join("\n");
  assert.equal(text(MULTI), "");
  assert.match(text({ ...MULTI, commands: [SCAN] }), /cli\.commands must list at least two/);
  assert.match(
    text({ ...MULTI, commands: [SCAN, { ...FIX, command: "scan" }] }),
    /cli\.commands\[1\]\.command "scan" is listed twice/,
  );
  assert.match(text({ commands: MULTI.commands }), /cli\.bin must be a lower-case kebab/);
  assert.match(
    text({ ...MULTI, commands: [SCAN, { ...FIX, handler: "src/demo/cli.js" }] }),
    /cli\.commands\[1\]\.handler must be "<published file>#<export>"/,
  );
  assert.match(
    text({ ...MULTI, handler: SCAN.handler }),
    /cli has unknown key "handler" \(with cli\.commands/,
  );
  assert.match(
    text(MULTI, { ...m.brand, cli: "scan" }),
    /brand\.cli must equal cli\.bin \("agent-security"\)/,
  );
  // A handler that is not published, or not exported, is named by its place in the list.
  const unpublished = cliFixture({
    cli: MULTI,
    bin: "agent-security",
    manifest: { files: ["src/demo/a.js", "src/demo/b.js", "src/demo/entries.js"] },
  });
  assert.match(
    check(unpublished).join("\n"),
    /cli\.commands\[0\]\.handler names src\/demo\/cli\.js, which is not a published file/,
  );
  const missing = cliFixture({
    cli: { ...MULTI, commands: [SCAN, { ...FIX, handler: "src/demo/cli.js#handleNone" }] },
    bin: "agent-security",
  });
  assert.match(
    check(missing).join("\n"),
    /cli\.commands\[1\]\.handler names handleNone in src\/demo\/cli\.js, but src\/demo\/cli\.js does not export handleNone/,
  );
});

test("a package child that is also a plugin: plugin.json, its own skills, agents and hooks, bin/<bin>, all published", () => {
  const own = {
    "children/demo/skills/scan-help/SKILL.md":
      "---\nname: scan-help\ndescription: How to run agent-security scan.\n---\n\nRun `agent-security scan .`.\n",
    "children/demo/agents/scanner.md":
      "---\nname: scanner\ndescription: Runs scans.\n---\n\nYou run scans.\n",
    "children/demo/hooks/hooks.json": JSON.stringify({
      hooks: {
        SessionStart: [
          {
            hooks: [{ type: "command", command: `"${PLUGIN_ROOT}/bin/agent-security" --version` }],
          },
        ],
      },
    }),
  };
  const root = cliFixture({
    cli: MULTI,
    bin: "agent-security",
    manifest: { plugin: { bin: true, dependencies: ["helper-plugin"], keywords: ["security"] } },
    extra: own,
  });
  assert.deepEqual(check(root), []);
  const { plan, dir } = buildChild(root, "demo", { out: tmp("pkg-plugin") });
  const repo = `https://github.com/${ID.owner}/demo`;
  assert.deepEqual(JSON.parse(plan.files.get(".claude-plugin/plugin.json").toString()), {
    name: "demo",
    version: "0.1.0",
    description: "demo",
    author: { name: ID.owner },
    license: "MIT",
    repository: repo,
    homepage: `${repo}#readme`,
    keywords: ["security"],
    dependencies: ["helper-plugin"],
  });
  for (const f of [
    ".claude-plugin/plugin.json",
    "agents/scanner.md",
    "bin/agent-security",
    "hooks/hooks.json",
    "skills/scan-help/SKILL.md",
  ]) {
    assert.ok(plan.pkg.files.includes(f), `package.json files lists ${f}`);
    assert.ok(plan.packed.includes(f), `npm pack is expected to include ${f}`);
  }
  assert.deepEqual(plan.executable, ["bin.js", "bin/agent-security"]);
  assert.match(
    plan.files.get("bin/agent-security").toString(),
    /^#!\/usr\/bin\/env node\n[\s\S]*^import "\.\.\/bin\.js";$/m,
  );
  if (process.platform !== "win32") {
    assert.equal(statSync(join(dir, "bin", "agent-security")).mode & 0o777, 0o755);
    const r = spawnSync(join(dir, "bin", "agent-security"), ["--version"], { encoding: "utf8" });
    assert.equal(r.stdout, "0.1.0\n", r.stderr);
  }
  // The content hash ignores plugin.json's version, as it does package.json's.
  assert.equal(
    planChild(root, "demo", { version: "0.1.4" }).pkg[ID.pkg].treeHash,
    plan.pkg[ID.pkg].treeHash,
  );
  // Without "plugin", the child folder's plugin files are not used, and check says so.
  const noPlugin = cliFixture({ cli: MULTI, bin: "agent-security", extra: own });
  assert.match(
    check(noPlugin).join("\n"),
    /children\/demo: skills\/scan-help\/SKILL\.md is not used by the build\. Fix: add "plugin": \{\}/,
  );
  // A plugin key with no component at all is refused.
  const empty = fixtureTree({ manifest: { plugin: {} } });
  assert.match(check(empty).join("\n"), /the plugin has no component/);
});

test("plugin.bin is opt-in: without it a package plugin has no top-level bin/ (claude.ai and Cowork refuse one)", () => {
  const own = {
    "children/demo/skills/scan-help/SKILL.md": `---\nname: scan-help\ndescription: Run the scanner.\n---\nRun \`node "${PLUGIN_ROOT}/bin.js" scan\`.\n`,
  };
  const root = cliFixture({
    cli: MULTI,
    bin: "agent-security",
    manifest: { plugin: {} },
    extra: own,
  });
  assert.deepEqual(check(root), []);
  const plan = planChild(root, "demo");
  assert.ok(![...plan.files.keys()].some((p) => p.startsWith("bin/")), "no bin/ folder");
  assert.deepEqual(plan.executable, ["bin.js"]);
  assert.ok(plan.pkg.files.includes("skills/scan-help/SKILL.md"));
  const refused = (plugin, extra = {}) =>
    check(
      cliFixture({ cli: MULTI, bin: "agent-security", manifest: { plugin, ...extra }, extra: own }),
    ).join("\n");
  assert.match(refused({ bin: "yes" }), /plugin\.bin must be true or false/);
  const library = fixtureTree({ manifest: { plugin: { bin: true } }, extra: own });
  assert.match(check(library).join("\n"), /plugin\.bin needs a command line/);
});

test("plugin layout: SKILL.md frontmatter, agent files, hooks.json and plugin-root paths are checked", () => {
  const root = fixtureTree({
    manifest: { plugin: {} },
    extra: {
      "children/demo/skills/no-front/SKILL.md": "Just text.\n",
      "children/demo/skills/wrong-name/SKILL.md": "---\nname: other\ndescription: x\n---\n",
      "children/demo/skills/no-desc/SKILL.md": "---\nname: no-desc\n---\n",
      "children/demo/skills/empty/notes.md": "no SKILL.md here\n",
      "children/demo/agents/helper.txt": "not markdown\n",
      "children/demo/hooks/hooks.json": JSON.stringify({ PreToolUse: [] }),
    },
  });
  const text = check(root).join("\n");
  assert.match(text, /skills\/no-front\/SKILL\.md: has no YAML frontmatter/);
  assert.match(
    text,
    /skills\/wrong-name\/SKILL\.md: frontmatter name is "other", but the folder is "wrong-name" \(copied from children\/demo\/skills\/wrong-name\/SKILL\.md\)/,
  );
  assert.match(text, /skills\/no-desc\/SKILL\.md: frontmatter has no description/);
  assert.match(text, /skills\/empty\/SKILL\.md: is missing/);
  assert.match(text, /agents\/helper\.txt: is not a \.md file/);
  assert.match(text, /hooks\/hooks\.json: must wrap the event map in a top-level "hooks" object/);
  assert.throws(() => planChild(root, "demo"), /frontmatter name is "other"/);
  const command = (c) => ({ type: "command", command: c });
  const refs = fixtureTree({
    manifest: { plugin: {} },
    extra: {
      "children/demo/hooks/hooks.json": JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                command(`${PLUGIN_ROOT}/scripts/missing.sh`),
                command(`${PLUGIN_ROOT}/../outside.sh`),
                command(`"${PLUGIN_ROOT}"/hooks/hooks.json`),
              ],
            },
          ],
        },
      }),
    },
  });
  const r = check(refs);
  assert.match(
    r.join("\n"),
    /hooks\/hooks\.json: names \$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/missing\.sh, which is not in the plugin/,
  );
  assert.match(r.join("\n"), /names \$\{CLAUDE_PLUGIN_ROOT\}\/\.\.\/outside\.sh, which leaves/);
  assert.equal(r.length, 2, r.join("\n"));
  // Quoted and folded frontmatter values are read as YAML gives them.
  const tree = new Map([
    [".claude-plugin/plugin.json", '{"name": "x", "skills": "./extra/"}'],
    ["skills/a/SKILL.md", '---\nname: "a"\ndescription: >\n  folded\n  text\n---\nbody\n'],
    ["extra/b/SKILL.md", "---\nname: b\ndescription: b\n---\n"],
    ["bin/tool", "#!/bin/sh\n"],
  ]);
  assert.deepEqual(pluginTreeProblems(tree, new Set(["bin/tool"])), []);
  assert.deepEqual(pluginTreeProblems(tree, new Set()), [
    "bin/tool: is not executable; files in bin/ are run by name (chmod +x)",
  ]);
});

/** A fixture with a plugin child "demo-plugin" (kind "plugin") beside the package "demo". */
function pluginFixture({ manifest = {}, extra = {} } = {}) {
  const word = ID.cli;
  return fixtureTree({
    extra: {
      "global/tools/demo-skill/SKILL.md": `---\nname: demo-skill\ndescription: Runs \`${word} verify\` before a change is called done.\n---\n\nRun \`${word} verify\`.\n`,
      "global/tools/demo-skill/notes.md": "Supporting notes.\n",
      "global/crew/demo-agent.md":
        "---\nname: demo-agent\ndescription: Reviews a diff.\n---\n\nYou review diffs.\n",
      "global/guards/demo-hook.sh": "#!/bin/sh\necho hook\n",
      "children/demo-plugin/README.md": "# demo-plugin\n",
      "children/demo-plugin/hooks/hooks.json": JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: "Write",
              hooks: [
                {
                  type: "command",
                  command: "sh",
                  args: [`${PLUGIN_ROOT}/global/guards/demo-hook.sh`],
                },
              ],
            },
          ],
        },
      }),
      "children/demo-plugin/bin/demo-tool": "#!/bin/sh\necho tool\n",
      "children/demo-plugin/.mcp.json": JSON.stringify({
        mcpServers: {
          demo: { command: "sh", args: [`${PLUGIN_ROOT}/global/guards/demo-hook.sh`] },
        },
      }),
      "children/demo-plugin/manifest.json": JSON.stringify({
        name: "demo-plugin",
        description: "A demo plugin.",
        keywords: ["demo"],
        kind: "plugin",
        series: "0.1",
        skills: ["global/tools/demo-skill"],
        agents: ["global/crew/demo-agent.md"],
        files: ["global/guards/demo-hook.sh"],
        requires: word,
        ...manifest,
      }),
      ...extra,
    },
  });
}

test("kind plugin: repository skills, agents and support files, its own hooks, bin and .mcp.json, and a validator", () => {
  const root = pluginFixture();
  const posixFs = process.platform !== "win32";
  if (posixFs) chmodSync(join(root, "global", "guards", "demo-hook.sh"), 0o755);
  assert.deepEqual(check(root), []);
  const out = tmp("plugin-out");
  const { plan, dir } = buildChild(root, "demo-plugin", { out });
  assert.equal(plan.pkg, null);
  assert.deepEqual(plan.packed, []);
  assert.deepEqual([...plan.files.keys()].sort(), [
    ".claude-plugin/plugin.json",
    ".github/workflows/ci.yml",
    ".gitignore",
    ".mcp.json",
    "LICENSE",
    "README.md",
    "agents/demo-agent.md",
    "bin/demo-tool",
    "global/guards/demo-hook.sh",
    "hooks/hooks.json",
    PLUGIN_VALIDATOR,
    "skills/demo-skill/SKILL.md",
    "skills/demo-skill/notes.md",
  ]);
  assert.equal(existsSync(join(dir, "package.json")), false);
  const { metadata, ...pj } = JSON.parse(plan.files.get(".claude-plugin/plugin.json").toString());
  const repo = `https://github.com/${ID.owner}/demo-plugin`;
  assert.deepEqual(pj, {
    name: "demo-plugin",
    version: "0.1.0",
    description: "A demo plugin.",
    author: { name: ID.owner },
    license: "MIT",
    repository: repo,
    homepage: `${repo}#readme`,
    keywords: ["demo"],
  });
  assert.match(metadata[ID.pkg].treeHash, /^[0-9a-f]{64}$/);
  assert.ok(plan.executable.includes("bin/demo-tool"));
  if (posixFs) assert.ok(plan.executable.includes("global/guards/demo-hook.sh"));
  assert.match(
    plan.files.get(".github/workflows/ci.yml").toString(),
    /run: node scripts\/validate-plugin\.mjs/,
  );
  const ok = runBin(join(dir, PLUGIN_VALIDATOR));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^plugin layout ok \(13 files\)$/m);
  // A rebuild replaces the earlier build (its stamp is in plugin.json).
  assert.doesNotThrow(() => buildChild(root, "demo-plugin", { out }));
  // The generated validator catches what the build would have refused.
  writeFileSync(join(dir, "skills", "demo-skill", "SKILL.md"), "---\nname: demo-skill\n---\n");
  const bad = runBin(join(dir, PLUGIN_VALIDATOR));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /skills\/demo-skill\/SKILL\.md: frontmatter has no description/);
  // A skills entry must name a folder with a SKILL.md; agents must be Markdown.
  const wrong = pluginFixture({
    manifest: { skills: ["global/tools/none"], agents: ["global/guards/demo-hook.sh"] },
  });
  const text = check(wrong).join("\n");
  assert.match(text, /skills entry "global\/tools\/none" names no folder holding a SKILL\.md/);
  assert.match(text, /agents entry "global\/guards\/demo-hook\.sh" names .*not a \.md agent file/);
});

test("requires: kind plugin only, and it skips the leak scan for skill and agent files only", () => {
  const word = ID.cli;
  const without = pluginFixture({ manifest: { requires: undefined } });
  assert.match(
    check(without).join("\n"),
    new RegExp(`global/tools/demo-skill/SKILL\\.md:3: "${word}" is source-repository naming`),
  );
  const hook = pluginFixture({
    extra: { "global/guards/demo-hook.sh": `#!/bin/sh\n${word} verify\n` },
  });
  assert.match(
    check(hook).join("\n"),
    new RegExp(`global/guards/demo-hook\\.sh:2: "${word}" is source-repository naming`),
  );
  const listed = pluginFixture({
    manifest: { leaks: [{ file: "global/tools/demo-skill/SKILL.md", hits: 2, reason: "x" }] },
  });
  assert.match(
    check(listed).join("\n"),
    /leaks lists global\/tools\/demo-skill\/SKILL\.md, a skill or agent file, but "requires"/,
  );
  const plugin = loadManifest(pluginFixture(), "demo-plugin");
  const pat = { short: "demo-plugin", scope: SCOPE, bundles: {}, cli: word };
  assert.deepEqual(validateManifest(plugin, pat), []);
  assert.match(
    validateManifest({ ...plugin, requires: "other" }, pat).join("\n"),
    new RegExp(`requires must be "${word}"`),
  );
  assert.match(
    validateManifest({ ...plugin, exports: { ".": "./x.js" } }, pat).join("\n"),
    /exports is for package children/,
  );
  assert.match(
    validateManifest({ ...plugin, name: `${SCOPE}/demo-plugin` }, pat).join("\n"),
    /name must be "demo-plugin" \(the folder name; a plugin child has no npm scope\)/,
  );
  assert.match(
    validateManifest({ ...plugin }, { ...pat, short: "claude-helper" }).join("\n"),
    /reads as one of Anthropic's own/,
  );
  const pkg = loadManifest(fixtureTree({}), "demo");
  const at = { short: "demo", scope: SCOPE, bundles: {}, cli: word };
  assert.match(
    validateManifest({ ...pkg, requires: word }, at).join("\n"),
    /requires is refused for a package child: .*kind "plugin" only.*skips the leak scan for skill and agent files/,
  );
  assert.match(
    validateManifest({ ...pkg, skills: ["global/tools/x"] }, at).join("\n"),
    /skills is for kind "plugin" only/,
  );
});

test("marketplace: an entry per plugin child and extra entry, a README with the install commands, and its checks", () => {
  const settings = {
    name: "demo-market",
    description: "Demo plugins.",
    owner: { name: "Demo Owner" },
    extra: [
      { name: "core", source: { source: "github", repo: "Demo/core" }, description: "The core." },
    ],
  };
  const tree = (s, manifest) =>
    pluginFixture({ manifest, extra: { [MARKETPLACE_FILE]: JSON.stringify(s) } });
  const root = tree(settings, { plugin: { dependencies: ["core"] } });
  assert.deepEqual(check(root), []);
  const out = tmp("market");
  const { dir } = buildMarketplace(root, { out });
  assert.equal(dir, join(out, "demo-market"));
  assert.deepEqual(
    JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8")),
    {
      name: "demo-market",
      description: "Demo plugins.",
      owner: { name: "Demo Owner" },
      plugins: [
        settings.extra[0],
        {
          name: "demo-plugin",
          source: { source: "github", repo: `${ID.owner}/demo-plugin` },
          description: "A demo plugin.",
        },
      ],
    },
  );
  const readme = readFileSync(join(dir, "README.md"), "utf8");
  assert.match(readme, new RegExp(`^/plugin marketplace add ${ID.owner}/demo-market$`, "m"));
  assert.match(readme, /^\/plugin install core@demo-market$/m);
  assert.match(readme, /`\/plugin install demo-plugin@demo-market`/);
  assert.ok(existsSync(join(dir, "LICENSE")) && existsSync(join(dir, ".gitignore")));
  assert.doesNotThrow(() => buildMarketplace(root, { out }), "a rebuild replaces it");

  const problems = (s, manifest) => check(tree(s, manifest)).join("\n");
  assert.match(
    problems({ ...settings, name: "claude-plugins-official" }),
    /name "claude-plugins-official" is a marketplace name Claude Code reserves/,
  );
  assert.match(
    problems({ ...settings, extra: [{ ...settings.extra[0], name: "demo-plugin" }] }),
    /the plugin name "demo-plugin" appears twice/,
  );
  assert.match(
    problems({ ...settings, extra: [{ ...settings.extra[0], name: "claude-helper" }] }),
    /extra\[0\]: plugin name "claude-helper" reads as one of Anthropic's own/,
  );
  assert.match(problems({ ...settings, owner: {} }), /owner must be an object with a name/);
  assert.match(
    problems({ ...settings, extra: [{ ...settings.extra[0], source: "./core" }] }),
    /extra\[0\]\.source must be an object/,
  );
  assert.match(
    problems({ ...settings, extra: [] }, { plugin: { dependencies: ["core"] } }),
    /plugin\.dependencies names core, which is not in the marketplace demo-market/,
  );
  assert.match(
    problems(settings, { plugin: { dependencies: ["x@elsewhere"] } }),
    /names x@elsewhere, from another marketplace/,
  );
  assert.deepEqual(
    check(
      tree(
        { ...settings, allowCrossMarketplaceDependenciesOn: ["elsewhere"] },
        {
          plugin: { dependencies: ["x@elsewhere"] },
        },
      ),
    ),
    [],
  );
  // check --isolated builds it into the same folder; it needs no npm.
  const lines = [];
  const say = (s) => lines.push(s);
  const status = runCheck(
    root,
    { isolated: true, out: tmp("iso-market") },
    { print: say, warn: say, runChild: () => [] },
  );
  assert.equal(status, 0, lines.join("\n"));
  assert.match(lines.join("\n"), /marketplace demo-market: built in .* with 2 plugin\(s\)/);
});

test("devUse copies a bundle's files as dev files; published code may not import them; not with use", () => {
  const stats = JSON.stringify({
    stats: { description: "x", files: ["src/stats/s.js"], devFiles: ["test/stats_helper.js"] },
  });
  const files = {
    [BUNDLES_FILE]: stats,
    "src/stats/s.js": "export const s = 1;\n",
    "test/stats_helper.js": 'export { s } from "../src/stats/s.js";\n',
    "test/demo.test.js":
      'import "node:test";\nimport "../src/demo/a.js";\nimport "./stats_helper.js";\n',
  };
  const root = fixtureTree({ manifest: { devUse: ["stats"] }, extra: files });
  assert.deepEqual(check(root), []);
  const { plan } = buildChild(root, "demo", { out: tmp("devuse") });
  assert.deepEqual(plan.dev, ["src/stats/s.js", "test/demo.test.js", "test/stats_helper.js"]);
  assert.ok(!plan.pkg.files.includes("src/stats/s.js"));
  const imports = fixtureTree({
    a: 'import { s } from "../stats/s.js";\nexport const a = s;\n',
    manifest: { devUse: ["stats"], files: ["src/demo/a.js"] },
    extra: files,
  });
  assert.match(
    check(imports).join("\n"),
    /src\/demo\/a\.js:1 is published but imports the dev file src\/stats\/s\.js/,
  );
  // Another child may publish the same bundle through use: no "listed by two children".
  const other = JSON.stringify({
    name: `${SCOPE}/other`,
    description: "other",
    keywords: [],
    kind: "mirror",
    series: "0.1",
    use: ["stats"],
    files: [],
    exports: { ".": "./src/stats/s.js" },
  });
  const both = fixtureTree({
    manifest: { devUse: ["stats"] },
    extra: { ...files, "children/other/manifest.json": other, "children/other/README.md": "# o\n" },
  });
  assert.ok(
    !check(both).some((p) => /listed by|belongs to bundle/.test(p)),
    check(both).join("\n"),
  );
  const m = loadManifest(root, "demo");
  const at = { short: "demo", scope: SCOPE, bundles: JSON.parse(stats) };
  assert.match(
    validateManifest({ ...m, use: ["stats"] }, at).join("\n"),
    /bundle "stats" is in both use and devUse/,
  );
  assert.match(
    validateManifest({ ...m, devUse: ["nope"] }, at).join("\n"),
    /devUse names "nope", which is not a bundle/,
  );
});

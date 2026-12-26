// Child packages (scripts/children.mjs), what a build reads and what a plugin links to: a
// symbolic link is never followed (check reports it, build refuses it and writes nothing), a
// relative Markdown link in a plugin's skills and agents must name a file in the same plugin,
// the marketplace name may not be any child's folder name, "requires" exempts every file of a
// copied skill folder, and brand.home is a dot folder in the home folder. Fixture helpers are
// copied from test/children.test.js so the two files stay independent.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BILLING_GUARD,
  BUNDLES_FILE,
  buildChild,
  checkAll,
  childNames,
  linkAt,
  loadManifest,
  MARKETPLACE_FILE,
  PLUGIN_VALIDATOR,
  PLUGIN_WORKFLOW,
  planChild,
  pluginTreeProblems,
  SELF_HOSTED_DIR,
  selfHostWorkflow,
  sourceIdentity,
  validateManifest,
  WORKFLOWS,
} from "../scripts/children.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ID = sourceIdentity(ROOT);
const SCOPE = `@${ID.owner.toLowerCase()}`;
const PLUGIN_ROOT = `\${CLAUDE_PLUGIN_ROOT}`;
const tmp = (label) => mkdtempSync(join(tmpdir(), `children-src-${label}-`));
const check = (root) => checkAll(root, { tracked: null });
const LINK_FIX = /Fix: replace the link with the file, or list the target itself\./;

/** A fixture tree with one package child "demo" (two source files and a test). */
function fixtureTree({ manifest = {}, extra = {} } = {}) {
  const root = tmp("fixture");
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const templates = [
    ...[...WORKFLOWS, PLUGIN_WORKFLOW].map((w) => `children/_template/${w}`),
    ...["AGENTS.md", "Makefile", "no-github-billing.sh"].map((f) => `${SELF_HOSTED_DIR}/${f}`),
  ];
  for (const f of ["brand.json", "LICENSE", ...templates]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    copyFileSync(join(ROOT, f), join(root, f));
  }
  write(BUNDLES_FILE, JSON.stringify({ brand: { description: "x", files: ["src/brand.js"] } }));
  write("children/demo/README.md", "# demo\n");
  write("src/demo/a.js", 'import { b } from "./b.js";\nexport const a = b;\n');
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

/** A fixture with a plugin child "demo-plugin" (kind "plugin") beside the package "demo". */
function pluginFixture({ manifest = {}, extra = {} } = {}) {
  const word = ID.cli;
  return fixtureTree({
    extra: {
      "global/tools/demo-skill/SKILL.md": `---\nname: demo-skill\ndescription: Runs \`${word} verify\` before a change is called done.\n---\n\nRun \`${word} verify\`. See [the notes](notes.md).\n`,
      "global/tools/demo-skill/notes.md": "Supporting notes.\n",
      "global/crew/demo-agent.md":
        "---\nname: demo-agent\ndescription: Reviews a diff.\n---\n\nYou review diffs.\n",
      "global/guards/demo-hook.sh": "#!/bin/sh\necho hook\n",
      "children/demo-plugin/README.md": "# demo-plugin\n",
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

/** Run a file with node, colours off. */
function runNode(file, ...args) {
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

/** A file outside every fixture, holding the source CLI word (a leak, were it ever read). */
function outsideFile() {
  const dir = tmp("outside");
  const file = join(dir, "secret.txt");
  writeFileSync(file, `outside the repository: ${ID.cli}\n`);
  return { dir, file };
}

/** symlinkSync, or skip the test where links need a privilege (Windows). */
function link(t, target, path, type = "file") {
  try {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path, type);
    return true;
  } catch (e) {
    if (process.platform === "win32" && /** @type {any} */ (e).code === "EPERM") {
      t.skip("creating a symbolic link needs a privilege on Windows");
      return false;
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------
// Symbolic links are never followed.
// ---------------------------------------------------------------------------------------

test("symlinks: a committed link in files is a check problem; build throws and writes nothing", (t) => {
  const { file } = outsideFile();
  const root = fixtureTree({
    manifest: { files: ["src/demo/a.js", "src/demo/b.js", "src/demo/data/notes.txt"] },
  });
  if (!link(t, file, join(root, "src", "demo", "data", "notes.txt"))) return;
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  assert.match(git(root, "ls-files", "-s", "src/demo/data/notes.txt"), /^120000 /);
  assert.equal(linkAt(root, "src/demo/data/notes.txt"), "src/demo/data/notes.txt");

  const problems = checkAll(root);
  const text = problems.join("\n");
  assert.match(text, /children\/demo: src\/demo\/data\/notes\.txt is a symbolic link/);
  assert.match(text, LINK_FIX);
  // Never read: the target's text would have been a leak hit.
  assert.doesNotMatch(text, /source-repository naming/);

  const out = tmp("link-out");
  assert.throws(
    () => buildChild(root, "demo", { out }),
    /children\/demo: src\/demo\/data\/notes\.txt is a symbolic link.*replace the link with the file/,
  );
  assert.equal(existsSync(join(out, "demo")), false, "nothing written");
  assert.throws(() => planChild(root, "demo"), /is a symbolic link/);
});

test("symlinks: a glob neither follows nor drops a link, and a literal through a linked folder is refused", (t) => {
  const { dir, file } = outsideFile();
  writeFileSync(join(dir, "c.js"), "export const c = 1;\n");
  const root = fixtureTree({ manifest: { files: ["src/demo/*.js"] } });
  if (!link(t, file, join(root, "src", "demo", "z.js"))) return;
  const globbed = check(root).join("\n");
  assert.match(globbed, /children\/demo: src\/demo\/z\.js is a symbolic link/);
  assert.throws(() => planChild(root, "demo", { tracked: null }), /src\/demo\/z\.js is a symbolic/);

  // A linked folder: a glob that could reach into it, and a literal below it.
  const viaDir = fixtureTree({
    manifest: { files: ["src/demo/a.js", "src/demo/b.js", "src/demo/lib/*.js"] },
  });
  link(t, dir, join(viaDir, "src", "demo", "lib"), "dir");
  assert.match(check(viaDir).join("\n"), /children\/demo: src\/demo\/lib is a symbolic link/);
  const literal = fixtureTree({
    manifest: { files: ["src/demo/a.js", "src/demo/b.js", "src/demo/lib/c.js"] },
  });
  link(t, dir, join(literal, "src", "demo", "lib"), "dir");
  const text = check(literal).join("\n");
  assert.match(text, /src\/demo\/lib\/c\.js lies under src\/demo\/lib, a symbolic link/);
  assert.match(text, LINK_FIX);
});

test("symlinks: links in a child-owned skills folder, a copied skill folder, a skills glob and agents are problems", (t) => {
  const { dir, file } = outsideFile();
  const root = pluginFixture({
    extra: {
      "children/demo-plugin/skills/own-skill/SKILL.md":
        "---\nname: own-skill\ndescription: Own.\n---\n\nOwn.\n",
    },
  });
  if (!link(t, file, join(root, "children", "demo-plugin", "skills", "own-skill", "ref.md")))
    return;
  link(t, file, join(root, "global", "tools", "demo-skill", "extra.md"));
  const text = check(root).join("\n");
  assert.match(
    text,
    /children\/demo-plugin: children\/demo-plugin\/skills\/own-skill\/ref\.md is a symbolic link/,
  );
  assert.match(
    text,
    /children\/demo-plugin: global\/tools\/demo-skill\/extra\.md is a symbolic link/,
  );
  assert.match(text, LINK_FIX);
  assert.throws(() => planChild(root, "demo-plugin", { tracked: null }), /is a symbolic link/);

  // A linked skill folder matched by a glob, a linked SKILL.md, and a linked agent file.
  mkdirSync(join(dir, "skill"), { recursive: true });
  writeFileSync(join(dir, "skill", "SKILL.md"), "---\nname: skill\ndescription: x\n---\n");
  const globbed = pluginFixture({
    manifest: { skills: ["global/tools/*"], agents: ["global/crew/*.md"] },
    extra: { "global/tools/real-skill/notes.md": "notes\n" },
  });
  link(t, join(dir, "skill"), join(globbed, "global", "tools", "linked-skill"), "dir");
  link(
    t,
    join(dir, "skill", "SKILL.md"),
    join(globbed, "global", "tools", "real-skill", "SKILL.md"),
  );
  link(t, file, join(globbed, "global", "crew", "linked-agent.md"));
  const g = check(globbed).join("\n");
  assert.match(g, /global\/tools\/linked-skill is a symbolic link/);
  assert.match(g, /global\/tools\/real-skill\/SKILL\.md is a symbolic link/);
  assert.match(g, /global\/crew\/linked-agent\.md is a symbolic link/);
  assert.doesNotMatch(g, /source-repository naming/, "a link is never read");
  const out = tmp("plugin-link-out");
  assert.throws(() => buildChild(globbed, "demo-plugin", { out }), /is a symbolic link/);
  assert.equal(existsSync(join(out, "demo-plugin")), false, "nothing written");
});

// ---------------------------------------------------------------------------------------
// Relative Markdown links in a plugin's skills and agents.
// ---------------------------------------------------------------------------------------

test("markdown links: every relative link in skills/ and agents/ must name a file in the plugin", () => {
  const skill = [
    "---",
    "name: a",
    "description: A.",
    "---",
    "[ok](references/one.md) [frag](references/one.md#part) [query](references/one.md?x=1)",
    "[folder](references/) [sibling](../b/SKILL.md) ![img](img.png)",
    "[web](https://example.com/x.md) [mail](mailto:x@example.invalid) [anchor](#top)",
    `[abs](/etc/passwd) [root](${PLUGIN_ROOT}/skills/a/img.png) [title](references/one.md "One")`,
    "`[inline](inline-missing.md)` [encoded](references/two%20words.md)",
    "```markdown",
    "[example](fenced-missing.md)",
    "```",
    "[gone](../c/SKILL.md)",
    "[out](../../../outside.md)",
  ].join("\n");
  const tree = new Map([
    [".claude-plugin/plugin.json", '{"name": "x"}'],
    ["skills/a/SKILL.md", skill],
    ["skills/a/references/one.md", "one\n"],
    ["skills/a/references/two words.md", "two\n"],
    ["skills/a/img.png", ""],
    ["skills/b/SKILL.md", "---\nname: b\ndescription: B.\n---\n[back](../a/references/one.md)\n"],
    ["agents/helper.md", "---\nname: helper\ndescription: H.\n---\n[x](../skills/a/missing.md)\n"],
  ]);
  assert.deepEqual(pluginTreeProblems(tree, null), [
    'agents/helper.md:5: links to "../skills/a/missing.md" (skills/a/missing.md), which is not in the plugin. Fix: ship that file in this plugin (for a link into another skill, put that skill in the same plugin), or correct the link.',
    'skills/a/SKILL.md:13: links to "../c/SKILL.md" (skills/c/SKILL.md), which is not in the plugin. Fix: ship that file in this plugin (for a link into another skill, put that skill in the same plugin), or correct the link.',
    'skills/a/SKILL.md:14: links to "../../../outside.md", which leaves the plugin folder. Fix: link to a file in the plugin, or remove the link.',
  ]);
});

test("markdown links: check names the copied file, build refuses, and the generated validator catches one", () => {
  const into = (target) =>
    pluginFixture({
      extra: {
        "global/tools/demo-skill/notes.md": `Supporting notes; see [the other skill](${target}).\n`,
        "global/tools/other-skill/SKILL.md": "---\nname: other-skill\ndescription: x\n---\n",
      },
    });
  const broken = into("../other-skill/SKILL.md");
  const text = check(broken).join("\n");
  assert.match(
    text,
    /children\/demo-plugin: skills\/demo-skill\/notes\.md:1: links to "\.\.\/other-skill\/SKILL\.md" \(skills\/other-skill\/SKILL\.md\), which is not in the plugin\. Fix: .*put that skill in the same plugin.* \(copied from global\/tools\/demo-skill\/notes\.md\)/,
  );
  assert.throws(() => planChild(broken, "demo-plugin"), /links to "\.\.\/other-skill\/SKILL\.md"/);
  // Shipping the linked skill in the same plugin resolves it.
  const together = pluginFixture({
    manifest: { skills: ["global/tools/demo-skill", "global/tools/other-skill"] },
    extra: {
      "global/tools/demo-skill/notes.md": "See [the other skill](../other-skill/SKILL.md).\n",
      "global/tools/other-skill/SKILL.md": "---\nname: other-skill\ndescription: x\n---\n",
    },
  });
  assert.deepEqual(check(together), []);
  const { dir } = buildChild(together, "demo-plugin", { out: tmp("md-out") });
  assert.equal(runNode(join(dir, PLUGIN_VALIDATOR)).status, 0);
  writeFileSync(join(dir, "agents", "demo-agent.md"), "---\ndescription: x\n---\n[x](gone.md)\n");
  const bad = runNode(join(dir, PLUGIN_VALIDATOR));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /agents\/demo-agent\.md:4: links to "gone\.md" \(agents\/gone\.md\)/);
});

test("markdown links: every built plugin child's links resolve inside it", () => {
  for (const short of childNames(ROOT)) {
    let plan;
    try {
      plan = planChild(ROOT, short);
    } catch (e) {
      assert.doesNotMatch(String(/** @type {any} */ (e)?.message), /links to "/, short);
      continue;
    }
    if (!plan.files.has(".claude-plugin/plugin.json")) continue;
    const text = new Map([...plan.files].map(([p, b]) => [p, b.toString()]));
    const links = pluginTreeProblems(text, null).filter((p) => p.includes(": links to "));
    assert.deepEqual(links, [], short);
  }
});

// ---------------------------------------------------------------------------------------
// The marketplace name, "requires" and brand.home.
// ---------------------------------------------------------------------------------------

test("marketplace: its name may not be any child's folder name, a package-only child's included", () => {
  const settings = (name) => ({
    name,
    description: "Demo plugins.",
    owner: { name: "Demo Owner" },
  });
  const tree = (name) =>
    pluginFixture({ extra: { [MARKETPLACE_FILE]: JSON.stringify(settings(name)) } });
  assert.deepEqual(check(tree("demo-market")), []);
  // "demo" is a package child without "plugin": it is built as <out>/demo too.
  assert.equal(loadManifest(tree("demo-market"), "demo").plugin, undefined);
  assert.match(
    check(tree("demo")).join("\n"),
    /children\/marketplace\.json: name "demo" is also a child's folder name \(children\/demo\), and both would be built as <out>\/demo\. Fix: choose another marketplace name\./,
  );
  assert.match(
    check(tree("demo-plugin")).join("\n"),
    /name "demo-plugin" is also a child's folder/,
  );
});

test("requires: exempts every file of a copied skill folder (scripts included), agents and own skills, nothing else", () => {
  const word = ID.cli;
  const extra = {
    "global/tools/demo-skill/scripts/run.sh": `#!/bin/sh\n${word} verify\n`,
    "global/tools/demo-skill/references/more.md": `Run \`${word} impact\`.\n`,
    "global/crew/demo-agent.md": `---\nname: demo-agent\ndescription: Runs ${word}.\n---\n`,
    "children/demo-plugin/skills/own/SKILL.md": `---\nname: own\ndescription: Runs ${word}.\n---\n`,
    "children/demo-plugin/skills/own/helper.sh": `#!/bin/sh\n${word} verify\n`,
  };
  assert.deepEqual(check(pluginFixture({ extra })), []);
  const without = check(pluginFixture({ manifest: { requires: undefined }, extra })).join("\n");
  for (const f of [
    "global/tools/demo-skill/scripts/run\\.sh:2",
    "global/tools/demo-skill/references/more\\.md:1",
    "global/crew/demo-agent\\.md:3",
    "children/demo-plugin/skills/own/helper\\.sh:2",
  ])
    assert.match(without, new RegExp(`${f}: "${word}" is source-repository naming`));
  // A file listed in files, its own hooks/ and bin/ are still scanned.
  const scanned = check(
    pluginFixture({
      extra: {
        "global/guards/demo-hook.sh": `#!/bin/sh\n${word} verify\n`,
        "children/demo-plugin/bin/tool": `#!/bin/sh\n${word} verify\n`,
      },
    }),
  ).join("\n");
  assert.match(scanned, new RegExp(`global/guards/demo-hook\\.sh:2: "${word}"`));
  assert.match(scanned, new RegExp(`children/demo-plugin/bin/tool:2: "${word}"`));
  // The messages say exactly what is exempt.
  const plugin = loadManifest(pluginFixture(), "demo-plugin");
  const at = { short: "demo-plugin", scope: SCOPE, bundles: {}, cli: word };
  const exempts =
    /every file of a copied skill folder \(SKILL\.md, references and scripts alike\), every copied agent file, and every file in the child's own skills\/ and agents\//;
  assert.match(validateManifest({ ...plugin, requires: "other" }, at).join("\n"), exempts);
  const pkg = loadManifest(fixtureTree(), "demo");
  const pat = { short: "demo", scope: SCOPE, bundles: {}, cli: word };
  assert.match(validateManifest({ ...pkg, requires: word }, pat).join("\n"), exempts);
  const listed = pluginFixture({
    extra,
    manifest: { leaks: [{ file: "global/tools/demo-skill/scripts/run.sh", hits: 1, reason: "x" }] },
  });
  const l = check(listed).join("\n");
  assert.match(l, /leaks lists global\/tools\/demo-skill\/scripts\/run\.sh, a skill or agent file/);
  assert.match(l, exempts);
});

test('brand.home must be "~/." and a kebab name, so BRAND.dir is a dot folder', () => {
  const pkg = loadManifest(fixtureTree(), "demo");
  const at = { short: "demo", scope: SCOPE, bundles: {}, cli: ID.cli };
  const brand = (home) => ({ brand: "Demo", cli: "demo", pkg: `${SCOPE}/demo`, home });
  const problems = (home) => validateManifest({ ...pkg, brand: brand(home) }, at).join("\n");
  assert.equal(problems("~/.demo"), "");
  assert.equal(problems("~/.demo-2"), "");
  for (const bad of ["~/demo", "~/.config/demo", "/home/x/.demo", "~/.Demo", "~/.", ".demo"])
    assert.match(
      problems(bad),
      new RegExp(
        `brand\\.home "${bad.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}" must be "~/\\." followed by a lower-case kebab name.*Fix: set brand\\.home to "~/\\.demo"`,
      ),
    );
  assert.match(problems(""), /brand\.home is required/);
  // Every package child in this repository passes (also covered by the schema test).
  for (const short of childNames(ROOT)) {
    const m = loadManifest(ROOT, short);
    if (m.brand?.home !== undefined) assert.match(m.brand.home, /^~\/\.[a-z0-9][a-z0-9-]*$/, short);
  }
});

test("symlinks: a linked README.md, a linked LICENSE and a linked child folder are refused", (t) => {
  const { dir, file } = outsideFile();
  const root = fixtureTree();
  const readme = join(root, "children", "demo", "README.md");
  writeFileSync(join(dirname(file), "README.md"), readFileSync(readme));
  rmSync(readme);
  if (!link(t, join(dirname(file), "README.md"), readme)) return;
  assert.match(
    check(root).join("\n"),
    /children\/demo: children\/demo\/README\.md is a symbolic link/,
  );
  assert.throws(() => planChild(root, "demo", { tracked: null }), /README\.md is a symbolic link/);
  // LICENSE is copied into every child, so a linked LICENSE is refused too.
  const license = fixtureTree();
  writeFileSync(join(dir, "LICENSE"), readFileSync(join(license, "LICENSE")));
  rmSync(join(license, "LICENSE"));
  link(t, join(dir, "LICENSE"), join(license, "LICENSE"));
  assert.match(check(license).join("\n"), /children\/demo: LICENSE is a symbolic link/);
  assert.throws(() => planChild(license, "demo", { tracked: null }), /LICENSE is a symbolic/);
  const folder = fixtureTree();
  link(t, dir, join(folder, "children", "elsewhere"), "dir");
  assert.deepEqual(check(folder), [
    "children/elsewhere is a symbolic link, which check and build never follow. Fix: replace the link with the folder itself.",
  ]);
});

test("selfHosted: a private child's jobs run on its own runner behind the billing guard", () => {
  const read = (plan, file) => plan.files.get(file)?.toString() ?? "";
  const hosted = planChild(fixtureTree(), "demo", { tracked: null });
  assert.match(read(hosted, ".github/workflows/ci.yml"), /runs-on: ubuntu-latest/);
  assert.equal(hosted.files.has(BILLING_GUARD), false);
  assert.equal(hosted.pkg.scripts["check:workflows"], undefined);

  const root = fixtureTree({ manifest: { selfHosted: true } });
  const { dir } = buildChild(root, "demo", { out: tmp("self-out") });
  for (const w of WORKFLOWS) {
    const text = readFileSync(join(dir, ".github", "workflows", w), "utf8");
    assert.match(text, /runs-on: \[self-hosted, linux, x64, demo\]/, w);
    assert.doesNotMatch(text, /ubuntu-latest/, w);
  }
  assert.match(readFileSync(join(dir, "AGENTS.md"), "utf8"), /x64, demo\]/);
  const run = spawnSync("bash", [BILLING_GUARD], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);

  const plugin = planChild(pluginFixture({ manifest: { selfHosted: true } }), "demo-plugin", {
    tracked: null,
  });
  assert.match(read(plugin, ".github/workflows/ci.yml"), new RegExp(`bash ${BILLING_GUARD}`));
  assert.match(read(plugin, "Makefile"), /^check-workflows:$/m);
});

test("selfHosted: a non-boolean value and a template without the replaced lines are refused", () => {
  const bad = fixtureTree({ manifest: { selfHosted: "yes" } });
  assert.match(check(bad).join("\n"), /selfHosted must be true or false/);
  assert.throws(
    () => selfHostWorkflow("jobs:\n  a:\n    runs-on: ubuntu-24.04\n", "demo", "ci.yml"),
    /"selfHosted" needs exactly one/,
  );
});

test("selfHosted: a template checked out with CRLF line endings is rewritten the same way", () => {
  const lf = readFileSync(join(ROOT, "children", "_template", "ci.yml"), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  assert.equal(
    selfHostWorkflow(lf.replace(/\n/g, "\r\n"), "demo", "ci.yml"),
    selfHostWorkflow(lf, "demo", "ci.yml"),
  );
});

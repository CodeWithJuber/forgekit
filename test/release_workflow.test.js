import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const workflow = fs.readFileSync(
  new URL("../.github/workflows/release.yml", import.meta.url),
  "utf8",
);
const bashOnly = { skip: process.platform === "win32" };

// Execute the actual workflow shell blocks against local git and registry stubs.
// No publish credentials or network access are used by these tests.
function step(name, text = workflow) {
  const start = text.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `missing workflow step: ${name}`);
  const end = text.indexOf("\n      - ", start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}

function script(name, text = workflow) {
  const block = step(name, text);
  const run = block.slice(block.indexOf("        run: |\n") + "        run: |\n".length);
  const lines = [];
  for (const line of run.split("\n")) {
    if (line.trim() && !line.startsWith("          ")) break;
    lines.push(line.slice(10));
  }
  return lines.join("\n");
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-release-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "@codewithjuber/forgekit", version: "1.12.1" }),
  );
  for (const [name, body] of Object.entries({
    npm: `printf '%s\n' "$*" >> "$RUNNER_TEMP/npm-calls"
case "$1" in
  view) exit "$VIEW_STATUS" ;;
  publish)
    printf '%s %s\n' "$GITHUB_SHA" "$GITHUB_REF" > "$RUNNER_TEMP/provenance-source"
    printf '%s\n' "$PUBLISH_ERROR"
    exit "$PUBLISH_STATUS" ;;
  *) exit 99 ;;
esac`,
    gh: 'exit "$GH_STATUS"',
    sleep: "exit 0",
  })) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  }
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    RUNNER_TEMP: dir,
    GITHUB_OUTPUT: path.join(dir, "outputs"),
    TAG: "v1.12.1",
    RELEASE_SHA: "c623e217404cc8956e8a951b4197c2b7f59dea0d",
    VIEW_STATUS: "1",
    PUBLISH_STATUS: "0",
    PUBLISH_ERROR: "",
    GH_STATUS: "0",
    REQUESTED_TAG: "",
    REF_TYPE: "tag",
    REF_NAME: "v1.12.1",
    EVENT_NAME: "push",
    DEFAULT_BRANCH: "master",
    // Simulate a tag-triggered release: the OIDC identity must be the tag ref,
    // not a branch (recovery-dispatch sets these to branch/master and must fail fast).
    GITHUB_REF_TYPE: "tag",
    GITHUB_REF_NAME: "v1.12.1",
  };
  return {
    dir,
    run(name, overrides = {}) {
      return spawnSync("bash", ["-e", "-o", "pipefail", "-c", script(name)], {
        cwd: dir,
        env: { ...env, ...overrides },
        encoding: "utf8",
        timeout: 10000,
      });
    },
    calls() {
      return fs.readFileSync(path.join(dir, "npm-calls"), "utf8");
    },
    git(...args) {
      return execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
    },
  };
}

test("release attempts token-free publishing and preserves provenance", bashOnly, (t) => {
  const f = fixture(t);
  assert.doesNotMatch(step("Publish to npm (with provenance)"), /^\s+if:/m);
  // A configured bearer token makes npm skip the OIDC exchange entirely, so the
  // step must not set one as an env key — OIDC trusted publishing is the only path.
  // (Mentions inside comments do not count.)
  assert.doesNotMatch(
    step("Publish to npm (with provenance)"),
    /^ {10}(NODE_AUTH_TOKEN|NPM_TOKEN):/m,
  );
  // setup-node with registry-url writes an _authToken placeholder into .npmrc and
  // exports NODE_AUTH_TOKEN, which shadows OIDC the same way (provenance signs,
  // then PUT fails E404). The publish command pins --registry instead.
  assert.doesNotMatch(workflow, /^\s+registry-url:/m);
  assert.match(
    step("Publish to npm (with provenance)"),
    /--registry=https:\/\/registry\.npmjs\.org/,
  );
  const result = f.run("Publish to npm (with provenance)");
  assert.equal(result.status, 0, result.stderr);
  assert.match(f.calls(), /publish --provenance --access public/);
  assert.equal(
    fs.readFileSync(path.join(f.dir, "provenance-source"), "utf8"),
    "c623e217404cc8956e8a951b4197c2b7f59dea0d refs/tags/v1.12.1\n",
  );
});

test("an already-published version skips publishing", bashOnly, (t) => {
  const f = fixture(t);
  const result = f.run("Publish to npm (with provenance)", { VIEW_STATUS: "0" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /already on npm/);
  assert.doesNotMatch(f.calls(), /publish/);
});

test("EOTP fails despite tee succeeding and provides actionable setup", bashOnly, (t) => {
  const f = fixture(t);
  const result = f.run("Publish to npm (with provenance)", {
    PUBLISH_STATUS: "1",
    PUBLISH_ERROR: "npm error code EOTP",
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error::npm requested an OTP/);
  assert.match(result.stdout, /trusted publisher/);
  assert.match(result.stdout, /delete the NPM_TOKEN repo secret/);
});

test(
  "recovery dispatch fails fast: branch OIDC identity cannot satisfy trusted publisher",
  bashOnly,
  (t) => {
    const f = fixture(t);
    const result = f.run("Publish to npm (with provenance)", {
      GITHUB_REF_TYPE: "branch",
      GITHUB_REF_NAME: "master",
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /::error::Recovery dispatch cannot publish via OIDC/);
    assert.match(result.stdout, /git push origin refs\/tags\/v1\.12\.1/);
    assert.doesNotMatch(f.calls(), /publish --provenance/);
  },
);

test("other npm errors retain their original failure status", bashOnly, (t) => {
  const f = fixture(t);
  const result = f.run("Publish to npm (with provenance)", {
    PUBLISH_STATUS: "17",
    PUBLISH_ERROR: "npm error code E403",
  });
  assert.equal(result.status, 17);
  assert.match(result.stdout, /npm error code E403/);
  assert.match(result.stdout, /::error::npm publish failed/);
});

test("verification checks npm even with no NPM_TOKEN", bashOnly, (t) => {
  const f = fixture(t);
  const result = f.run("Verify the release loop closed (fail loudly on a wedge)", {
    VIEW_STATUS: "0",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(f.calls(), /view @codewithjuber\/forgekit@1.12.1 version --prefer-online/);
  assert.match(result.stdout, /Release loop verified/);
});

test("a missing registry artifact cannot produce a successful release", bashOnly, (t) => {
  const f = fixture(t);
  const result = f.run("Verify the release loop closed (fail loudly on a wedge)");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Release loop did NOT close/);
});

test("tag and recovery dispatches resolve the same annotated-tag commit", bashOnly, (t) => {
  const f = fixture(t);
  f.git("init", "-q");
  f.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "add", "package.json");
  f.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  f.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "tag",
    "-a",
    "v1.12.1",
    "-m",
    "fixture",
  );
  const sha = f.git("rev-parse", "HEAD");
  const tagged = f.run("Resolve the release tag");
  assert.equal(tagged.status, 0, tagged.stderr);
  const expected = `tag=v1.12.1\nsha=${sha}\n`;
  assert.equal(fs.readFileSync(path.join(f.dir, "outputs"), "utf8"), expected);
  fs.writeFileSync(path.join(f.dir, "outputs"), "");
  const recovered = f.run("Resolve the release tag", {
    REQUESTED_TAG: "v1.12.1",
    REF_TYPE: "branch",
    REF_NAME: "master",
    EVENT_NAME: "workflow_dispatch",
  });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(fs.readFileSync(path.join(f.dir, "outputs"), "utf8"), expected);
});

test("recovery rejects non-default branches and nonexistent tags", bashOnly, (t) => {
  const f = fixture(t);
  for (const overrides of [
    {
      REQUESTED_TAG: "v1.12.1",
      REF_TYPE: "branch",
      REF_NAME: "feature",
      EVENT_NAME: "workflow_dispatch",
    },
    { REF_TYPE: "branch", REF_NAME: "master", EVENT_NAME: "workflow_dispatch" },
    { REF_NAME: "master" },
    { REF_NAME: "v1.12.1\nsha=injected" },
    { REF_NAME: "v9.9.9" },
  ]) {
    const result = f.run("Resolve the release tag", overrides);
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(path.join(f.dir, "outputs")), false);
  }
});

test("quality gate and publishing checkout use the resolved immutable commit", () => {
  const gate = workflow.slice(workflow.indexOf("\n  gate:"), workflow.indexOf("\n  release:"));
  assert.match(gate, /ref: \$\{\{ needs\.resolve\.outputs\.sha \}\}/);
  assert.match(
    workflow.slice(workflow.indexOf("\n  release:")),
    /ref: \$\{\{ needs\.resolve\.outputs\.sha \}\}/,
  );
  const reusable = fs.readFileSync(
    new URL("../.github/workflows/reusable-quality-gate.yml", import.meta.url),
    "utf8",
  );
  assert.match(reusable, /ref: \$\{\{ inputs\.ref \}\}/);
});

// ---------------------------------------------------------------------------
// bump.yml release detection, action pins and run: interpolation
// ---------------------------------------------------------------------------

const WORKFLOWS = new URL("../.github/workflows/", import.meta.url);
const readText = (url) => fs.readFileSync(url, "utf8").replace(/\r\n/g, "\n");
const workflowNames = fs
  .readdirSync(WORKFLOWS)
  .filter((f) => /\.ya?ml$/.test(f))
  .sort();
const bump = readText(new URL("bump.yml", WORKFLOWS));

/** The text of one job under `jobs:` (2-space indent), up to the next job. */
function job(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `missing job: ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** Every `run:` script body in a workflow, with the line it starts on. */
function runScripts(text) {
  const lines = text.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(-\s+)?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const keyIndent = m[1].length + (m[2] ? m[2].length : 0);
    if (!/^[|>]/.test(m[3])) {
      out.push({ line: i + 1, body: m[3] });
      continue;
    }
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() && l.length - l.trimStart().length <= keyIndent) break;
      body.push(l);
    }
    out.push({ line: i + 1, body: body.join("\n") });
  }
  return out;
}

test("bump.yml decides release merges with release_detect, never the 2nd parent", () => {
  // The 2nd-parent rule missed PR #347 (master merged into the release branch).
  assert.doesNotMatch(bump, /HEAD\^2|parents\[1\]|parents \| length/);
  const detect = job(bump, "detect");
  assert.match(detect, /pull-requests: read/);
  assert.match(detect, /uses: actions\/checkout@[0-9a-f]{40} # v/);
  assert.match(
    detect,
    /run: node scripts\/release_detect\.mjs --repo "\$REPO" --sha "\$GITHUB_SHA"/,
  );
  assert.match(detect, /release_version: \$\{\{ steps\.d\.outputs\.release_version \}\}/);
  const finalize = job(bump, "finalize");
  assert.match(finalize, /pull-requests: read/);
  assert.match(
    finalize,
    /node scripts\/release_detect\.mjs --repo "\$REPO" --sha "\$\(git rev-parse HEAD\)" --expect "\$VERSION"/,
  );
  assert.match(finalize, /TAG_EXISTS: \$\{\{ steps\.guard\.outputs\.tag_exists \}\}/);
  // Who tags and what is tagged stay the same.
  assert.match(finalize, /git config user\.name "github-actions\[bot\]"/);
  assert.match(finalize, /git tag -a "v\$VERSION" -m "v\$VERSION" HEAD/);
});

test("finalize tags once and still dispatches the release on a re-run", bashOnly, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-finalize-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const name of ["git", "gh"]) {
    fs.writeFileSync(
      path.join(bin, name),
      `#!/bin/bash\nprintf '${name} %s\\n' "$*" >> "$CALLS"\n`,
      { mode: 0o755 },
    );
  }
  const calls = path.join(dir, "calls");
  const run = (tagExists) => {
    fs.writeFileSync(calls, "");
    const r = spawnSync(
      "bash",
      ["-e", "-o", "pipefail", "-c", script("Tag the release merge + trigger the release", bump)],
      {
        cwd: dir,
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          CALLS: calls,
          VERSION: "2.2.0",
          TAG_EXISTS: tagExists,
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(r.status, 0, r.stderr);
    return { stdout: r.stdout, calls: fs.readFileSync(calls, "utf8") };
  };
  const first = run("false");
  assert.match(first.calls, /^git tag -a v2\.2\.0 -m v2\.2\.0 HEAD$/m);
  assert.match(first.calls, /^git push origin v2\.2\.0$/m);
  assert.match(first.calls, /^git push origin --delete release\/v2\.2\.0$/m);
  assert.match(first.calls, /^gh workflow run release\.yml --ref v2\.2\.0$/m);
  const again = run("true");
  assert.doesNotMatch(again.calls, /tag -a|push origin v2\.2\.0/);
  assert.match(again.calls, /^gh workflow run release\.yml --ref v2\.2\.0$/m);
  assert.match(again.stdout, /already points at this merge/);
});

test("every action is pinned to a full commit SHA with its version", () => {
  const seen = new Map();
  let pinned = 0;
  for (const name of workflowNames) {
    for (const line of readText(new URL(name, WORKFLOWS)).split("\n")) {
      const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
      if (!m) continue;
      const [, ref, rest] = m;
      if (ref.startsWith("./")) continue; // a reusable workflow in this repository
      assert.match(ref, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${line.trim()}`);
      assert.match(rest, /^ # v\d+\.\d+\.\d+$/, `${name}: ${line.trim()} needs "# vX.Y.Z"`);
      // One commit, one version comment, everywhere.
      const prev = seen.get(ref);
      assert.ok(prev === undefined || prev === rest, `${ref} is commented ${prev} and ${rest}`);
      seen.set(ref, rest);
      pinned++;
    }
  }
  assert.ok(pinned > 0, "no uses: lines found");
  // Dependabot moves the SHA and its same-line version comment together.
  assert.match(
    readText(new URL("../.github/dependabot.yml", import.meta.url)),
    /package-ecosystem: github-actions/,
  );
});

test("no workflow pastes an expression into a run: script", () => {
  // The scanner finds the pattern ci.yml used to have.
  const old =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not JS
    'steps:\n      - name: x\n        run: |\n          TESTS="${{ needs.a.outputs.tests }}"\n';
  assert.equal(runScripts(old).filter((s) => s.body.includes("${{")).length, 1);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not JS
  const inline = "      - run: echo ${{ github.sha }}\n";
  assert.equal(runScripts(inline)[0].body.includes("${{"), true);
  for (const name of workflowNames) {
    for (const s of runScripts(readText(new URL(name, WORKFLOWS)))) {
      assert.ok(!s.body.includes("${{"), `${name}:${s.line} interpolates into run:`);
    }
  }
});

test("CI hands the selected tests to the shell as data", bashOnly, (t) => {
  const ci = readText(new URL("ci.yml", WORKFLOWS));
  const selected = step("Run selected tests", ci);
  assert.match(selected, /TIER: \$\{\{ needs\.smart-select\.outputs\.tier \}\}/);
  assert.match(selected, /TESTS: \$\{\{ needs\.smart-select\.outputs\.tests \}\}/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-ci-select-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const name of ["node", "npm"]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\nprintf '${name} %s\\n' "$*" >> calls\n`, {
      mode: 0o755,
    });
  }
  const run = (env) =>
    spawnSync("bash", ["-e", "-o", "pipefail", "-c", script("Run selected tests", ci)], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...env },
      encoding: "utf8",
      timeout: 10000,
    });
  let r = run({ TIER: "low", TESTS: "test/a.test.js test/b.test.js" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    fs.readFileSync(path.join(dir, "calls"), "utf8"),
    /^node --test --import \.\/test\/_setup\.js test\/a\.test\.js test\/b\.test\.js$/m,
  );
  // A changed file name that looks like shell code stays a file name.
  r = run({ TIER: "low", TESTS: 'test/$(touch pwned).test.js";touch pwned2;"' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(dir, "pwned")), false);
  assert.equal(fs.existsSync(path.join(dir, "pwned2")), false);
  fs.writeFileSync(path.join(dir, "calls"), "");
  r = run({ TIER: "high", TESTS: "" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(dir, "calls"), "utf8"), /^npm test$/m);
});

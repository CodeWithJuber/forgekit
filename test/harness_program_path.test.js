// installedHarnessProgram() must spawn the PATH entry, not its real target (2026-11-30 review):
// a multi-call wrapper linked as `git` dispatches on the name it was invoked by, and fails when
// it sees its own file name. The workspace checks still follow the link to its target.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installedHarnessProgram } from "../src/harness_python.js";

// A shebang script run through a link is a POSIX feature; Windows resolves programs by
// extension and needs privileges for symlinks, so these cases cannot be built there.
const skip = process.platform === "win32" ? "POSIX shebang scripts and symlinks" : false;

/**
 * A wrapper that works only when invoked as `git`, like a multi-call binary. Shell built-ins
 * only: the tests run it with a PATH that holds nothing but the fixture.
 */
const DISPATCHER = `#!/bin/sh
case "\${0##*/}" in
  git) echo "dispatched as git: $*"; exit 0 ;;
  *) echo "git: '\${0##*/}' is not a git command" >&2; exit 1 ;;
esac
`;

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "forge-program-path-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspace = join(base, "workspace");
  const real = join(base, "opt", "hatch");
  const bin = join(base, "bin");
  for (const d of [workspace, real, bin]) mkdirSync(d, { recursive: true });
  const wrapper = join(real, "hatch-git");
  writeFileSync(wrapper, DISPATCHER, { mode: 0o755 });
  return { base, workspace, real, bin, wrapper };
}

function withPath(t, path) {
  const prev = process.env.PATH;
  process.env.PATH = path;
  t.after(() => {
    process.env.PATH = prev;
  });
}

test("a dispatcher linked as git runs, because the link is spawned by its own name", {
  skip,
}, (t) => {
  const f = fixture(t);
  const link = join(f.bin, "git");
  symlinkSync(f.wrapper, link);
  withPath(t, f.bin);
  const git = installedHarnessProgram(f.workspace, "git");
  assert.equal(git, link, "the PATH entry, not its real target");
  const r = spawnSync(git, ["--version"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dispatched as git: --version/);
  // The bug this guards against: spawning the real target makes the wrapper see its own name.
  const wrong = spawnSync(f.wrapper, ["--version"], { encoding: "utf8" });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /'hatch-git' is not a git command/);
});

test("the workspace checks still follow the link", { skip }, (t) => {
  const f = fixture(t);
  // A link outside the workspace whose target is inside it is refused.
  const inside = join(f.workspace, "tools");
  mkdirSync(inside);
  const planted = join(inside, "git");
  writeFileSync(planted, DISPATCHER, { mode: 0o755 });
  symlinkSync(planted, join(f.bin, "git"));
  withPath(t, f.bin);
  assert.throws(() => installedHarnessProgram(f.workspace, "git"), /Install a trusted git/);
  // A PATH directory inside the workspace is skipped, and the next entry is used.
  const good = join(f.base, "good");
  mkdirSync(good);
  symlinkSync(f.wrapper, join(good, "git"));
  process.env.PATH = [inside, f.bin, good].join(":");
  assert.equal(installedHarnessProgram(f.workspace, "git"), join(good, "git"));
  // A link to something that is not an executable file is skipped.
  const notExec = join(f.base, "noexec");
  mkdirSync(notExec);
  writeFileSync(join(f.base, "plain"), "data", { mode: 0o644 });
  symlinkSync(join(f.base, "plain"), join(notExec, "git"));
  process.env.PATH = [notExec, good].join(":");
  assert.equal(installedHarnessProgram(f.workspace, "git"), join(good, "git"));
  // A relative PATH entry is never used.
  process.env.PATH = ["bin", good].join(":");
  assert.equal(installedHarnessProgram(f.workspace, "git"), join(good, "git"));
});

test("an unknown runtime is refused", () => {
  assert.throws(() => installedHarnessProgram(tmpdir(), "bash"), /Unknown harness runtime/);
});

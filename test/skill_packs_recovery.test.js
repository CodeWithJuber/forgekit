// An interrupted `skills add` is resumable (spec: recoverable-skill-install). Offline: a local
// bare git repository is the pack.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { addSkills, readLock } from "../src/skill_packs.js";

process.env.FORGE_SKILLGATE_NOEXTERNAL = "1";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
const md = (n) =>
  `---\nname: ${n}\ndescription: Does ${n} things. Use when testing ${n}.\n---\n\n# ${n}\n`;
const FILES = {
  LICENSE: "MIT License\n\nPermission is hereby granted, free of charge.\n",
  "skills/alpha/SKILL.md": md("alpha"),
  "skills/alpha/references/guide.md": "# Guide\n",
  "skills/beta/SKILL.md": md("beta"),
};

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "forge-recover-"));
  const work = join(base, "work");
  const bare = join(base, "bare.git");
  mkdirSync(work);
  git(work, "init", "-q");
  for (const [p, c] of Object.entries(FILES)) {
    mkdirSync(dirname(join(work, p)), { recursive: true });
    writeFileSync(join(work, p), c);
  }
  git(work, "add", "-A");
  git(work, "commit", "-qm", "one");
  git(base, "clone", "-q", "--bare", work, bare);
  git(bare, "config", "uploadpack.allowFilter", "true");
  return { sha: git(work, "rev-parse", "HEAD"), urlFor: () => bare };
}

function project() {
  const root = mkdtempSync(join(tmpdir(), "forge-recoverproj-"));
  mkdirSync(join(root, ".forge"));
  writeFileSync(join(root, ".forge", "forge.config.json"), JSON.stringify({ tools: ["claude"] }));
  return root;
}

/** A run that stops while scanning the second skill, after the first is fully written. */
function interrupted(root, fx) {
  let calls = 0;
  const gate = () => {
    if (++calls === 2) throw new Error("stopped");
    return { findings: [] };
  };
  assert.throws(
    () => addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor, gate }),
    /stopped/,
  );
}

const run = (root, fx) =>
  Object.fromEntries(
    addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor }).skills.map((s) => [s.name, s]),
  );

test("a retry after an interrupted add adopts the finished folder and installs the rest", () => {
  const fx = fixture();
  const root = project();
  interrupted(root, fx);
  // The lock already holds what the first run finished.
  assert.deepEqual(Object.keys(readLock(root).skills), ["alpha"]);
  const r = run(root, fx);
  assert.equal(r.alpha.status, "unchanged");
  assert.equal(r.beta.status, "installed");
  const lock = readLock(root);
  assert.deepEqual(Object.keys(lock.skills).sort(), ["alpha", "beta"]);
  for (const [name, e] of Object.entries(lock.skills))
    for (const [f, d] of Object.entries(e.files)) {
      const text = readFileSync(join(root, ".claude/skills", name, f));
      assert.equal(
        execFileSync(
          "node",
          [
            "-e",
            "process.stdout.write(require('crypto').createHash('sha256').update(require('fs').readFileSync(0)).digest('hex'))",
          ],
          { input: text },
        ).toString(),
        d,
      );
    }
});

test("a finished folder with no lock entry is adopted when every file matches", () => {
  const fx = fixture();
  const root = project();
  addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor, skills: ["alpha"] });
  rmLock(root);
  const r = run(root, fx);
  assert.equal(r.alpha.status, "installed");
  assert.equal(r.beta.status, "installed");
  assert.deepEqual(Object.keys(readLock(root).skills).sort(), ["alpha", "beta"]);
});

function rmLock(root) {
  writeFileSync(join(root, ".forge", "skills.lock.json"), '{"lockfileVersion":1,"skills":{}}\n');
}

test("a pre-existing folder that differs by one byte is still refused", () => {
  const fx = fixture();
  const root = project();
  addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor, skills: ["alpha"] });
  rmLock(root);
  const f = join(root, ".claude/skills/alpha/references/guide.md");
  writeFileSync(f, readFileSync(f, "utf8").replace("Guide", "Guidf"));
  const r = run(root, fx);
  assert.equal(r.alpha.status, "conflict");
  assert.match(r.alpha.reason, /was not installed/);
  assert.match(readFileSync(f, "utf8"), /Guidf/);
});

test("a pre-existing folder with an extra file is still refused", () => {
  const fx = fixture();
  const root = project();
  addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor, skills: ["alpha"] });
  rmLock(root);
  writeFileSync(join(root, ".claude/skills/alpha/notes.txt"), "mine\n");
  const r = run(root, fx);
  assert.equal(r.alpha.status, "conflict");
  assert.equal(readFileSync(join(root, ".claude/skills/alpha/notes.txt"), "utf8"), "mine\n");
});

const skipLinks =
  process.platform === "win32" ? "symlinks are not reliably available on win32" : false;
const withAlpha = () => {
  const fx = fixture();
  const root = project();
  addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor, skills: ["alpha"] });
  rmLock(root);
  return { fx, root, dir: join(root, ".claude/skills/alpha") };
};

test("a pre-existing folder with a missing file is still refused", () => {
  const { fx, root, dir } = withAlpha();
  rmSync(join(dir, "references/guide.md"));
  assert.equal(run(root, fx).alpha.status, "conflict");
});

test("a pre-existing folder with an empty nested directory is refused and left alone", () => {
  const { fx, root, dir } = withAlpha();
  mkdirSync(join(dir, "references/empty"));
  assert.equal(run(root, fx).alpha.status, "conflict");
  assert.ok(existsSync(join(dir, "references/empty")));
});

test("a symlinked skill folder is refused", { skip: skipLinks }, () => {
  const { fx, root, dir } = withAlpha();
  const real = join(root, "elsewhere");
  renameSync(dir, real);
  symlinkSync(real, dir);
  assert.equal(run(root, fx).alpha.status, "conflict");
});

test("a symlinked file inside the folder is refused", { skip: skipLinks }, () => {
  const { fx, root, dir } = withAlpha();
  const f = join(dir, "references/guide.md");
  const copy = join(root, "guide-copy.md");
  writeFileSync(copy, readFileSync(f));
  rmSync(f);
  symlinkSync(copy, f);
  assert.equal(run(root, fx).alpha.status, "conflict");
});

test("a stop between the folder rename and the lock write is recovered by adoption", () => {
  const fx = fixture();
  const root = project();
  let calls = 0;
  // `now` runs after a skill's folder is in place and before its lock write.
  const now = () => {
    if (++calls === 2) throw new Error("stopped at lock");
    return new Date();
  };
  assert.throws(
    () => addSkills(root, `acme/pack@${fx.sha}`, { urlFor: fx.urlFor, now }),
    /stopped at lock/,
  );
  assert.deepEqual(Object.keys(readLock(root).skills), ["alpha"]);
  assert.ok(existsSync(join(root, ".claude/skills/beta/SKILL.md")), "beta folder is on disk");
  const r = run(root, fx);
  assert.equal(r.beta.status, "installed");
  const lock = readLock(root);
  assert.deepEqual(Object.keys(lock.skills).sort(), ["alpha", "beta"]);
  for (const [name, e] of Object.entries(lock.skills))
    for (const [f, d] of Object.entries(e.files))
      assert.equal(
        createHash("sha256")
          .update(readFileSync(join(root, ".claude/skills", name, f)))
          .digest("hex"),
        d,
      );
});

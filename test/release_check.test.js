// forge release-check: what a release folder would leak, reported by path, never by value.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { embeddedSources, releaseCheck } from "../src/release_check.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");
// Built from parts so this file holds no literal key header or token.
const KEY_HEADER = ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" ");
const ENV_NAME = [".", "env"].join("");

function folder(files) {
  const d = mkdtempSync(join(tmpdir(), "forge-release-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(d, rel)), { recursive: true });
    writeFileSync(join(d, rel), body);
  }
  return d;
}
const map = (sourcesContent) =>
  JSON.stringify({ version: 3, sources: ["a.ts"], sourcesContent, mappings: "" });
const by = (r, kind) => r.findings.filter((f) => f.kind === kind).map((f) => [f.level, f.path]);

test("a clean build has nothing to report", () => {
  const r = releaseCheck(
    folder({ "index.html": "<p>hi</p>", "app.js": "console.log(1)\n", "style.css": "p{}" }),
  );
  assert.deepEqual(r.findings, []);
  assert.equal(r.files, 3);
});

test("source maps: original source is an error, paths-only a warning, inline maps decoded", () => {
  const inline = Buffer.from(map(["export const secretAlgo = 1;"])).toString("base64");
  const r = releaseCheck(
    folder({
      "app.js": "x()\n//# sourceMappingURL=app.js.map\n",
      "app.js.map": map(["export const k = 1;"]),
      "lib.js.map": map([]),
      "inline.js": `y()\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${inline}\n`,
    }),
  );
  assert.deepEqual(by(r, "source-map").sort(), [
    ["error", "app.js.map"],
    ["error", "inline.js"],
    ["warn", "lib.js.map"],
  ]);
  assert.deepEqual(by(r, "source-map-url"), [["warn", "app.js"]]);
  assert.equal(r.counts.error, 2);
});

test("embeddedSources counts only non-empty sources, including indexed maps", () => {
  assert.equal(embeddedSources(map(["a", "", null])), 1);
  assert.equal(
    embeddedSources(JSON.stringify({ sections: [{ map: JSON.parse(map(["a", "b"])) }] })),
    2,
  );
  assert.equal(embeddedSources("not json"), -1);
});

test("environment files, keys, tokens, debug symbols and .git are found; examples are not", () => {
  const files = {
    [ENV_NAME]: "DB_PASSWORD=hunter2hunter2\n",
    [`${ENV_NAME}.example`]: "DB_PASSWORD=\n",
    "deploy/id_ed25519": `${KEY_HEADER}\nabc\n`,
    "deploy/id_ed25519.pub": "ssh-ed25519 AAAA test\n",
    ".npmrc": "//registry.npmjs.org/:_authToken=abc\n",
    "native/app.pdb": "x",
    ".git/HEAD": "ref: refs/heads/main\n",
  };
  const r = releaseCheck(folder(files));
  assert.deepEqual(by(r, "env-file"), [["error", ENV_NAME]]);
  assert.deepEqual(by(r, "private-key"), [["error", "deploy/id_ed25519"]]);
  assert.deepEqual(by(r, "registry-token"), [["error", ".npmrc"]]);
  assert.deepEqual(by(r, "debug-symbols"), [["warn", "native/app.pdb"]]);
  assert.deepEqual(by(r, "git"), [["warn", ".git/"]]);
  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /hunter2|_authToken=abc/, "no secret value in the report");
});

test("a key pasted into a text file is found", () => {
  const r = releaseCheck(folder({ "config/settings.json": `{"k": "${KEY_HEADER}"}` }));
  assert.deepEqual(by(r, "private-key"), [["error", "config/settings.json"]]);
});

test("symlinks are not followed", () => {
  const d = folder({ "a.js": "x" });
  symlinkSync("/etc", join(d, "etc-link"));
  assert.equal(releaseCheck(d).files, 1);
});

test("cli: exit 1 on an error finding, JSON, and bad input", () => {
  const bad = folder({ "app.js.map": map(["secret()"]) });
  const run = (...a) =>
    spawnSync(process.execPath, [CLI, "release-check", ...a], { encoding: "utf8" });
  const r = run(bad);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /source-map: app\.js\.map — carries the original source of 1 file/);
  assert.equal(JSON.parse(run(bad, "--json").stdout).counts.error, 1);
  assert.equal(run(folder({ "a.txt": "hi" })).status, 0);
  assert.equal(run().status, 1);
  assert.equal(run(join(bad, "missing")).status, 1);
});

test("an unreadable file or folder is reported, not fatal; a map URL loses its query", (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("permissions are not enforced here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "forge-release-unreadable-"));
  writeFileSync(
    join(dir, "app.js"),
    "x\n//# sourceMappingURL=https://cdn.test/app.js.map?token=abc123#x\n",
  );
  writeFileSync(join(dir, "locked.js"), "secret");
  mkdirSync(join(dir, "private"));
  writeFileSync(join(dir, "private", "a.js"), "x");
  chmodSync(join(dir, "locked.js"), 0o000);
  chmodSync(join(dir, "private"), 0o000);
  try {
    const r = releaseCheck(dir);
    const got = r.findings.map((f) => `${f.kind}:${f.path}`).sort();
    // The token in the map URL is itself a credential-shaped string, so app.js is an error too.
    assert.deepEqual(got, [
      "secret:app.js",
      "source-map-url:app.js",
      "unreadable:locked.js",
      "unreadable:private/",
    ]);
    const url = r.findings.find((f) => f.kind === "source-map-url");
    assert.equal(url?.detail, "points at https://cdn.test/app.js.map");
  } finally {
    chmodSync(join(dir, "locked.js"), 0o644);
    chmodSync(join(dir, "private"), 0o755);
  }
});

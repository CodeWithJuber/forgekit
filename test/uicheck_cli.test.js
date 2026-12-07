// The browser tier of uicheck through the command line when no Playwright runtime can be found
// (FORGE_PLAYWRIGHT names a module that does not exist): visual and interact say so and exit 0,
// because a missing optional tier is not a failure, and a non-local URL is still refused first.
// Started through cliArgv, so the same file runs against the full CLI and a package's executable.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { cliArgv } from "./_cli.js";

const dir = mkdtempSync(join(tmpdir(), "uicheck-cli-"));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, "page.html"), "<!doctype html><title>x</title><p>hi</p>");

const run = (...args) =>
  spawnSync(process.execPath, [...cliArgv("uicheck"), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, FORGE_PLAYWRIGHT: join(dir, "absent") },
  });

test("visual without a browser runtime: a skipped note and exit 0", () => {
  const r = run("visual", "page.html");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /playwright is not installed/);
  assert.match(r.stdout, /npm i -D playwright-core/);
  const j = run("visual", "page.html", "--json");
  assert.equal(j.status, 0, j.stderr);
  assert.equal(JSON.parse(j.stdout).skipped, true);
});

test("interact without a browser runtime: a skipped note and exit 0, even with --enforce", () => {
  const r = run("interact", "page.html", "--enforce");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no browser runtime/);
  const j = run("interact", "page.html", "--json");
  assert.equal(j.status, 0, j.stderr);
  assert.equal(JSON.parse(j.stdout).skipped, true);
});

test("a non-local URL is refused before any browser is looked for", () => {
  for (const sub of ["visual", "interact"]) {
    const r = run(sub, "https://example.com/x");
    assert.equal(r.status, 1, `${sub}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /refusing non-local URL/);
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CODE_MODE_ENV,
  claudeVersion,
  codeModeStatus,
  compareVersions,
  setCodeMode,
} from "../src/codemode.js";

const tmpSettings = () => join(mkdtempSync(join(tmpdir(), "forge-codemode-")), "settings.json");

test("compareVersions orders dotted versions numerically", () => {
  assert.equal(compareVersions("2.1.323", "2.1.323"), 0);
  assert.equal(compareVersions("2.1.99", "2.1.323"), -1);
  assert.equal(compareVersions("2.2.0", "2.1.999"), 1);
});

test("claudeVersion reads the version line and survives a missing binary", () => {
  assert.equal(
    claudeVersion(() => "2.1.330 (Claude Code)"),
    "2.1.330",
  );
  assert.equal(
    claudeVersion(() => {
      throw new Error("ENOENT");
    }),
    null,
  );
});

test("on writes only the user env key, keeps every other key, and off removes it", () => {
  const path = tmpSettings();
  writeFileSync(path, JSON.stringify({ model: "opus", env: { FOO: "1" } }));
  assert.equal(setCodeMode(true, { settingsPath: path }).action, "written");
  const on = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(on, { model: "opus", env: { FOO: "1", [CODE_MODE_ENV]: "1" } });
  assert.equal(setCodeMode(true, { settingsPath: path }).action, "unchanged");
  assert.equal(setCodeMode(false, { settingsPath: path }).action, "written");
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { model: "opus", env: { FOO: "1" } });
  const dir = join(path, "..");
  assert.ok(
    readdirSync(dir).some((f) => f.startsWith("settings.json.forge-bak-")),
    "a backup of the replaced file is kept",
  );
});

test("a broken settings file is refused, never overwritten", () => {
  const path = tmpSettings();
  writeFileSync(path, "{ not json");
  assert.equal(setCodeMode(true, { settingsPath: path }).action, "error");
  assert.equal(readFileSync(path, "utf8"), "{ not json");
});

test("status: a 0 anywhere keeps it off, and the documented blockers are named", () => {
  const path = tmpSettings();
  writeFileSync(path, JSON.stringify({ env: { [CODE_MODE_ENV]: "1" }, apiKeyHelper: "x" }));
  const on = codeModeStatus({ env: {}, settingsPath: path, version: "2.1.330" });
  assert.equal(on.enabled, true);
  assert.ok(on.blockers.some((b) => /API key helper/.test(b)));
  const zero = codeModeStatus({
    env: { [CODE_MODE_ENV]: "0" },
    settingsPath: path,
    version: "2.1.330",
  });
  assert.equal(zero.enabled, false);
  const old = codeModeStatus({
    env: { ANTHROPIC_BASE_URL: "http://localhost:4000", ANTHROPIC_MODEL: "sonnet" },
    settingsPath: tmpSettings(),
    version: "2.1.300",
  });
  assert.equal(old.enabled, false);
  assert.ok(old.blockers.some((b) => /older than 2\.1\.323/.test(b)));
  assert.ok(old.blockers.some((b) => /gateway/.test(b)));
  assert.ok(old.blockers.some((b) => /full name/.test(b)));
  assert.ok(
    codeModeStatus({ env: {}, settingsPath: tmpSettings(), version: null }).blockers[0].includes(
      "not on PATH",
    ),
  );
});

test("forge codemode on/off/status through the CLI", () => {
  const path = tmpSettings();
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "codemode", ...args], {
      encoding: "utf8",
      env: { ...process.env, FORGE_SETTINGS_PATH: path },
    });
  const on = run("on", "--json");
  assert.equal(on.status, 0, on.stderr);
  assert.equal(JSON.parse(on.stdout).action, "created");
  const status = JSON.parse(run("status", "--json").stdout);
  assert.equal(status.settings, "1");
  assert.equal(run("off").status, 0);
  assert.ok(existsSync(path));
  assert.equal(run("bogus").status, 1);
});

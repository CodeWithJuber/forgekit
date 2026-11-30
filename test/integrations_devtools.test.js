// The Chrome DevTools MCP entry must not ship with Google's default telemetry: usage statistics
// and CrUX lookups are on unless the flags below are passed. These tests pin the privacy
// defaults, the exact version and the honesty of the `network` line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INTEGRATIONS, listIntegrations } from "../src/integrations.js";

const entry = INTEGRATIONS.devtools;
const args = entry?.server?.args ?? [];
const pkgArg = args.find((a) => a.startsWith("chrome-devtools-mcp@"));

test("devtools integration exists and runs through npx", () => {
  assert.ok(entry, "INTEGRATIONS.devtools is missing");
  assert.equal(entry.server.command, "npx");
  assert.equal(args[0], "-y");
});

test("devtools version is an exact release, not latest or a range", () => {
  assert.ok(pkgArg, "no chrome-devtools-mcp@<version> argument");
  const version = pkgArg.slice("chrome-devtools-mcp@".length);
  assert.match(version, /^\d+\.\d+\.\d+$/);
});

test("devtools pkg matches the package argument", () => {
  assert.equal(entry.pkg, pkgArg);
});

test("devtools turns off usage statistics and CrUX lookups and isolates the profile", () => {
  assert.ok(args.includes("--no-usage-statistics"));
  assert.ok(args.includes("--no-performance-crux"));
  assert.ok(args.includes("--isolated"));
  // --slim would drop the performance and network tools that are the point of this server.
  assert.ok(!args.includes("--slim"));
});

test("devtools network line is honest about the browser, the download and the telemetry", () => {
  assert.match(entry.network, /download/i);
  assert.match(entry.network, /chrome|browser/i);
  assert.match(entry.network, /no usage statistics/i);
  assert.match(entry.network, /crux/i);
  // The package README: the server checks the npm registry for updates unless this is set.
  assert.match(entry.network, /CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS/);
});

test("devtools why names its capabilities", () => {
  for (const word of ["performance", "network", "console", "screenshot"])
    assert.match(entry.why, new RegExp(word, "i"));
});

test("listIntegrations includes devtools next to the existing entries", () => {
  const names = listIntegrations().map((i) => i.name);
  assert.ok(names.includes("devtools"));
  assert.ok(names.includes("playwright"));
  assert.ok(names.includes("context7"));
});

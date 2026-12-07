import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { COMMANDS } from "../src/commands.js";
import { checkMoved, MOVED, movedNotice, movedPointer } from "../src/commands_moved.js";
import { docsCheck } from "../src/docs_check.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const PKG = "@codewithjuber/mail-audit";
const entry = (over) => ({
  pkg: PKG,
  bin: "mail-audit",
  published: null,
  removeIn: null,
  removed: null,
  ...over,
});
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

test("MOVED is valid against the real COMMANDS", () => {
  assert.deepEqual(checkMoved(MOVED, COMMANDS), []);
  assert.ok(Object.isFrozen(MOVED));
});

test("movedNotice and movedPointer are silent for the real table and unknown names", () => {
  assert.equal(movedNotice("mail-audit"), null);
  assert.equal(movedPointer("mail-audit"), null);
  assert.equal(movedNotice("nosuchcommand"), null);
  assert.equal(movedNotice("toString", {}), null);
});

test("movedNotice: one line naming the package, the CLI and the removal version", () => {
  const table = { "mail-audit": entry({ published: "0.1.0", removeIn: "2.7.0" }) };
  const line = movedNotice("mail-audit", table);
  assert.ok(line);
  assert.ok(!line.includes("\n"));
  assert.ok(line.includes(PKG));
  assert.ok(line.includes(`${BRAND.cli} mail-audit`));
  assert.ok(line.includes("2.7.0"));
  assert.equal(movedPointer("mail-audit", table), null);
});

test("movedPointer: one line naming the package once removed; no notice then", () => {
  const table = {
    "mail-audit": entry({ published: "0.1.0", removeIn: "2.7.0", removed: "2.7.0" }),
  };
  const line = movedPointer("mail-audit", table);
  assert.ok(line);
  assert.ok(!line.includes("\n"));
  assert.ok(line.includes(`npx ${PKG}`));
  assert.ok(line.includes("2.7.0"));
  assert.equal(movedNotice("mail-audit", table), null);
});

test("checkMoved reports each invalid shape", () => {
  const one = (e, commands) => checkMoved({ x: entry(e) }, commands);
  assert.equal(one({ published: "0.1.0" }, { x: 1 }).length, 1, "published without removeIn");
  assert.match(one({ published: "0.1.0" }, { x: 1 })[0], /removeIn/);
  assert.match(one({ removed: "2.7.0" }, {})[0], /removed is set but published is not/);
  assert.match(one({}, {})[0], /not in COMMANDS/);
  assert.match(
    one({ published: "0.1.0", removeIn: "2.7.0", removed: "2.7.0" }, { x: 1 })[0],
    /still in COMMANDS/,
  );
  assert.deepEqual(one({}, { x: 1 }), []);
});

test("CLI: mail-audit --help exits 0 with an empty stderr", () => {
  const r = cli("mail-audit", "--help");
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.ok(r.stdout.length > 0);
});

test("CLI: an unknown command still prints the generic text and exits 1", () => {
  const r = cli("nosuchcommand");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^Unknown command: nosuchcommand/);
  assert.ok(r.stderr.includes(`Run \`${BRAND.cli} --help\` to see commands.`));
  const h = cli("help", "nosuchcommand");
  assert.equal(h.status, 1);
  assert.match(h.stderr, /^Unknown command: nosuchcommand/);
});

test("docsCheck accepts a removed moved command in docs, but not an unremoved or unlisted one", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-moved-"));
  const text = (name) => `Use \`${BRAND.cli} ${name}\` for it.\n`;
  const run = (name, moved) => {
    writeFileSync(join(root, "README.md"), text(name));
    return docsCheck({ root, moved }).issues.filter(
      (i) => i.check === "commands" && /no such command/.test(i.detail),
    );
  };
  const removed = { gone: entry({ published: "0.1.0", removeIn: "2.7.0", removed: "2.7.0" }) };
  assert.equal(run("gone", removed).length, 0, "removed command is accepted");
  assert.equal(run("gone", {}).length, 1, "without a table entry it is flagged");
  assert.equal(run("gone", { gone: entry({}) }).length, 1, "an unremoved entry does not excuse it");
});

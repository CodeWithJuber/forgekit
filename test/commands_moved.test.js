import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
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

test("CLI: mail-audit with no arguments prints usage and no moved notice", () => {
  // This path reaches the notice code (--help returns before it), so it guards against a
  // notice printed before the owner has published the package.
  const r = cli("mail-audit");
  assert.equal(r.status, 1);
  assert.ok(r.stderr.length > 0);
  assert.ok(!r.stderr.includes(PKG));
  assert.ok(!r.stderr.includes("now lives in"));
});

const RUN_URL = pathToFileURL(CLI).href;
/** Run the real dispatcher in a child process, optionally with an injected moved table. */
const viaRun = (args, moved) => {
  const opts = moved ? `, { moved: ${JSON.stringify(moved)} }` : "";
  const script = `import { run } from ${JSON.stringify(RUN_URL)};\nawait run(${JSON.stringify(args)}${opts});`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
};
const PUBLISHED = { "mail-audit": entry({ published: "0.1.0", removeIn: "9.9.0" }) };

for (const args of [["mail-audit"], ["mail-audit", "--no-such-flag"]]) {
  test(`dispatcher: \`${args.join(" ")}\` with a published entry adds only the notice line`, () => {
    const base = viaRun(args);
    const noted = viaRun(args, PUBLISHED);
    assert.equal(base.status, 1, "the handler refuses these arguments");
    assert.ok(base.stderr.length > 0);
    assert.ok(!base.stderr.includes("now lives in"));
    const line = movedNotice("mail-audit", PUBLISHED);
    assert.ok(line);
    assert.equal(noted.stdout, base.stdout);
    assert.equal(noted.status, base.status);
    assert.equal(noted.stderr, `${line}\n${base.stderr}`);
  });
}

test("dispatcher: a removed command prints only the pointer, also through help", () => {
  const moved = {
    thatname: entry({ published: "0.1.0", removeIn: "9.9.0", removed: "9.9.0" }),
  };
  assert.ok(!Object.hasOwn(COMMANDS, "thatname"));
  const pointer = movedPointer("thatname", moved);
  assert.ok(pointer);
  for (const args of [["thatname"], ["help", "thatname"]]) {
    const r = viaRun(args, moved);
    assert.equal(r.stdout, "", args.join(" "));
    assert.equal(r.stderr, `${pointer}\n`, args.join(" "));
    assert.equal(r.status, 1, args.join(" "));
  }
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

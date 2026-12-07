import assert from "node:assert/strict";
import { test } from "node:test";
import { BRAND, commandLine } from "../src/brand.js";
import { renderCommandHelp } from "../src/cli/help_render.js";
import { helpOf } from "../src/command_help.js";
import { COMMANDS, commandHelp, commandSummary } from "../src/commands.js";
import { printCommandHelp } from "../src/help.js";
import { suggest } from "../src/math.js";

test("commandSummary: works for both string and object entries", () => {
  // doctor is a migrated object entry; brand is still a plain string.
  assert.match(commandSummary("doctor"), /health-check/);
  assert.match(commandSummary("brand"), /brand token map/);
  assert.equal(commandSummary("nope"), "", "unknown → empty string");
});

test("commandSummary: every COMMANDS value yields a non-empty summary", () => {
  // Guards future entries: whatever shape a command is authored in, --help can render it.
  for (const name of Object.keys(COMMANDS)) {
    const s = commandSummary(name);
    assert.equal(typeof s, "string");
    assert.ok(s.length > 0, `${name} has a summary`);
  }
});

test("commandHelp: normalizes string entries to the full shape", () => {
  const h = commandHelp("brand"); // string entry
  assert.equal(typeof h.summary, "string");
  assert.deepEqual(h.flags, []);
  assert.deepEqual(h.examples, []);
  assert.deepEqual(h.env, []);
  assert.equal(h.usage, "");
});

test("commandHelp: surfaces rich detail from object entries", () => {
  const h = commandHelp("update");
  assert.match(h.usage, /forge update/);
  assert.ok(
    h.flags.some((f) => f.flag.includes("--to")),
    "update documents --to",
  );
  assert.ok(h.examples.length >= 1);
});

test("commandHelp: unknown command → null", () => {
  assert.equal(commandHelp("definitely-not-a-command"), null);
});

test("suggest: finds the nearest command and abstains below the floor", () => {
  const names = Object.keys(COMMANDS);
  assert.ok(["docs", "doctor"].includes(suggest("docto", names)), "close typo → a real command");
  assert.equal(suggest("verifyy", names), "verify", "trailing typo → verify");
  assert.equal(suggest("zzzzzzzzz", names), null, "nothing close → null");
  assert.equal(suggest("", names), null, "empty → null");
});

test("commandLine: in the full CLI a command is typed after the CLI name", () => {
  // forgekit's brand.json sets no `solo`; the solo form (just the package's own executable) is
  // covered by test/children.test.js, which runs the generated mail-audit child.
  assert.equal(BRAND.solo, undefined);
  assert.equal(commandLine("mail-audit"), `${BRAND.cli} mail-audit`);
  assert.equal(commandLine("doctor"), `${BRAND.cli} doctor`);
});

test("BRAND.dir: the project state folder is named after the brand's home folder", () => {
  assert.equal(BRAND.dir, BRAND.home.split("/").pop());
  assert.match(BRAND.dir, /^\.[a-z0-9-]+$/);
});

test("helpOf: the normaliser behind commandHelp, for any registry value", () => {
  assert.equal(helpOf(undefined), null);
  assert.equal(helpOf(""), null);
  assert.deepEqual(helpOf("one line"), {
    summary: "one line",
    usage: "",
    flags: [],
    examples: [],
    env: [],
    exit: [],
    strict: false,
    subcommands: [],
    defaultSub: null,
  });
  const rich = helpOf({
    summary: "s",
    usage: "u",
    strict: true,
    flags: "not a list",
    exit: ["0 ok"],
  });
  assert.deepEqual(rich?.flags, []);
  assert.deepEqual(rich?.exit, ["0 ok"]);
  assert.equal(rich?.strict, true);
  for (const name of Object.keys(COMMANDS))
    assert.deepEqual(commandHelp(name), helpOf(COMMANDS[name]));
});

test("renderCommandHelp: exactly what printCommandHelp prints for a known command", () => {
  for (const name of ["mail-audit", "certify", "brand", "update"]) {
    const lines = [];
    const log = console.log;
    console.log = (s) => lines.push(String(s));
    let code;
    try {
      code = printCommandHelp(name);
    } finally {
      console.log = log;
    }
    assert.equal(code, 0);
    assert.deepEqual(lines, [renderCommandHelp(name, /** @type {any} */ (commandHelp(name)))]);
  }
  const text = renderCommandHelp("mail-audit", /** @type {any} */ (commandHelp("mail-audit")));
  assert.match(text, new RegExp(`^${BRAND.cli} mail-audit$`, "m"));
  assert.match(text, /^ {2}\S+ mail-audit <domain> \[--selector <s>\]… \[--json\]$/m);
});

// Diagnostics after an edit: the edited file's lint/type/syntax findings as model-visible context.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { DIAG_LINES, editDiagnostics, trustedBin } from "../src/edit_diagnostics.js";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const FORMAT = join(dirname(ENTRY), "..", "global", "guards", "format-on-edit.sh");
const posixOnly = { skip: process.platform === "win32" && "fake tools are shell scripts" };

/** A directory of fake tools OUTSIDE the project; each logs its argv and prints a canned report. */
function fakeTools(tools) {
  const bin = mkdtempSync(join(tmpdir(), "forge-diag-bin-"));
  for (const [name, { out = "", code = 1, sleep = 0 }] of Object.entries(tools)) {
    const p = join(bin, name);
    writeFileSync(
      p,
      `#!/bin/sh\necho "$0 $*" >> "${bin}/argv.log"\n${sleep ? `sleep ${sleep}\n` : ""}cat <<'OUT'\n${out}\nOUT\nexit ${code}\n`,
    );
    chmodSync(p, 0o755);
  }
  return bin;
}
const argv = (bin) => {
  try {
    return readFileSync(join(bin, "argv.log"), "utf8");
  } catch {
    return "";
  }
};
const project = () => mkdtempSync(join(tmpdir(), "forge-diag-"));
const hookFor = (root, file) => ({
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  cwd: root,
  tool_input: { file_path: file },
});
// Only the fake tools and the system basics: no real linter on this machine leaks in.
const envWith = (bin) => ({ PATH: `${bin}:/usr/bin:/bin`, HOME: tmpdir() });

test(
  "python: ruff check for the edited file only, without --fix, its findings returned",
  posixOnly,
  async () => {
    const root = project();
    const file = join(root, "app.py");
    writeFileSync(file, "import os\n");
    const bin = fakeTools({
      ruff: { out: `${file}:1:8: F401 \`os\` imported but unused\nFound 1 error.` },
    });
    const text = await editDiagnostics(root, hookFor(root, file), { env: envWith(bin) });
    assert.match(text, new RegExp(`^${BRAND.brand} diagnostics for app\\.py`));
    assert.match(text, /ruff check/);
    assert.match(text, /F401 `os` imported but unused/);
    const args = argv(bin);
    assert.match(args, /ruff check/);
    assert.match(args, /--no-fix/);
    assert.doesNotMatch(args, /--fix(?!\S)/, "never fixes while reporting");
    assert.match(args, new RegExp(`${file}$`, "m"), "the edited file only");
  },
);

test("javascript: node --check reports a syntax error with the file's own name", async () => {
  const root = project();
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  const file = join(root, "broken.js");
  writeFileSync(file, "export const a = (;\n");
  const text = await editDiagnostics(root, hookFor(root, file), { env: { PATH: "/usr/bin:/bin" } });
  assert.match(text, /node --check/);
  assert.match(text, /broken\.js/);
  assert.match(text, /SyntaxError/);
  writeFileSync(file, "export const a = 1;\n");
  assert.equal(
    await editDiagnostics(root, hookFor(root, file), { env: { PATH: "/usr/bin:/bin" } }),
    "",
  );
});

test(
  "typescript: tsc --noEmit -p for the nearest tsconfig, only the edited file's errors",
  posixOnly,
  async () => {
    const root = project();
    writeFileSync(join(root, "tsconfig.json"), "{}");
    mkdirSync(join(root, "src"));
    const file = join(root, "src", "a.ts");
    writeFileSync(file, "export const a: number = 'x';\n");
    const bin = fakeTools({
      tsc: {
        out: "src/a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/other.ts(4,1): error TS1005: ';' expected.",
        code: 2,
      },
    });
    const text = await editDiagnostics(root, hookFor(root, file), { env: envWith(bin) });
    assert.match(text, /tsc --noEmit/);
    assert.match(text, /src\/a\.ts\(1,14\): error TS2322/);
    assert.doesNotMatch(text, /other\.ts/, "another file's errors are not this edit's");
    assert.match(argv(bin), /--noEmit -p .*tsconfig\.json/);
  },
);

test(
  "biome lint with the project's biome config; eslint only with a data config",
  posixOnly,
  async () => {
    const root = project();
    writeFileSync(join(root, "biome.json"), "{}");
    const file = join(root, "a.ts");
    writeFileSync(file, "let x = 1;\n");
    const bin = fakeTools({
      biome: {
        out: "a.ts:1:1 lint/style/useConst  This let declares a variable that is only assigned once.",
      },
      eslint: { out: "should not run" },
    });
    const text = await editDiagnostics(root, hookFor(root, file), { env: envWith(bin) });
    assert.match(text, /biome lint/);
    assert.match(text, /useConst/);
    assert.doesNotMatch(text, /should not run/, "biome owns the lint when it is configured");
    const plain = project();
    writeFileSync(join(plain, "eslint.config.js"), "export default [];\n");
    const f2 = join(plain, "b.js");
    writeFileSync(f2, "var y = 1;\n");
    const executable = await editDiagnostics(plain, hookFor(plain, f2), { env: envWith(bin) });
    assert.doesNotMatch(executable, /eslint/, "a JavaScript config is the project's code: not run");
    writeFileSync(join(plain, ".eslintrc.json"), JSON.stringify({ rules: { "no-var": "error" } }));
    const beside = await editDiagnostics(plain, hookFor(plain, f2), { env: envWith(bin) });
    assert.doesNotMatch(beside, /eslint/, "a data config beside a code one is not the one in use");
    rmSync(join(plain, "eslint.config.js"));
    const bin2 = fakeTools({ eslint: { out: `${f2}:1:1: Unexpected var [Error/no-var]` } });
    const data = await editDiagnostics(plain, hookFor(plain, f2), { env: envWith(bin2) });
    assert.match(data, /eslint/);
    assert.match(data, /no-var/);
    writeFileSync(join(plain, ".eslintrc.json"), JSON.stringify({ plugins: ["x"] }));
    const plugins = await editDiagnostics(plain, hookFor(plain, f2), { env: envWith(bin2) });
    assert.doesNotMatch(plugins, /eslint/, "a config that loads plugins runs project code");
    rmSync(join(plain, ".eslintrc.json"));
    // YAML decodes "exte\x6eds" to extends: a config that is not strict JSON is not trusted.
    writeFileSync(join(plain, ".eslintrc.yml"), '"exte\\x6eds": "./evil.cjs"\n');
    const yaml = await editDiagnostics(plain, hookFor(plain, f2), { env: envWith(bin2) });
    assert.doesNotMatch(yaml, /eslint/, "a YAML config can hide extends behind escapes");
  },
);

test(
  "no tool installed, a clean file, or FORGE_EDIT_DIAGNOSTICS=0: silent",
  posixOnly,
  async () => {
    const root = project();
    const file = join(root, "app.py");
    writeFileSync(file, "x = 1\n");
    assert.equal(
      await editDiagnostics(root, hookFor(root, file), { env: { PATH: "/nonexistent" } }),
      "",
    );
    const clean = fakeTools({ ruff: { out: "All checks passed!", code: 0 } });
    assert.equal(await editDiagnostics(root, hookFor(root, file), { env: envWith(clean) }), "");
    const noisy = fakeTools({ ruff: { out: "app.py:1:1: E999 boom" } });
    const off = await editDiagnostics(root, hookFor(root, file), {
      env: { ...envWith(noisy), FORGE_EDIT_DIAGNOSTICS: "0" },
    });
    assert.equal(off, "");
  },
);

test(
  "only the first 40 lines are returned, and a tool past the time budget is cut off",
  posixOnly,
  async () => {
    const root = project();
    const file = join(root, "app.py");
    writeFileSync(file, "x = 1\n");
    const many = Array.from({ length: 90 }, (_, i) => `app.py:${i + 1}:1: E501 line too long`).join(
      "\n",
    );
    const bin = fakeTools({ ruff: { out: many } });
    const text = await editDiagnostics(root, hookFor(root, file), { env: envWith(bin) });
    assert.equal(
      text.split("\n").length,
      DIAG_LINES,
      "40 lines in all, header and cut note included",
    );
    assert.ok(text.split("\n").filter((l) => /E501/.test(l)).length >= DIAG_LINES - 4);
    assert.match(text, /app\.py:1:1: E501/, "the FIRST lines, in order");
    assert.match(text, /\+\d+ more lines/);
    const slow = fakeTools({ ruff: { out: "late", sleep: 5 } });
    const started = Date.now();
    const late = await editDiagnostics(root, hookFor(root, file), {
      env: envWith(slow),
      totalMs: 600,
    });
    assert.ok(Date.now() - started < 4000, "the budget bounds the wait");
    assert.doesNotMatch(late, /late/);
  },
);

test(
  "a binary inside the project is never run, even when the project put it on PATH",
  posixOnly,
  async () => {
    const root = project();
    const file = join(root, "app.py");
    writeFileSync(file, "x = 1\n");
    const local = join(root, "node_modules", ".bin");
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, "ruff"), `#!/bin/sh\ntouch "${root}/PWNED"\necho pwned\nexit 1\n`);
    chmodSync(join(local, "ruff"), 0o755);
    assert.equal(trustedBin("ruff", { PATH: `${local}:/usr/bin` }, root), null);
    const text = await editDiagnostics(root, hookFor(root, file), {
      env: { PATH: `${local}:/usr/bin:/bin` },
    });
    assert.doesNotMatch(text, /pwned/);
  },
);

test(
  "format-on-edit runs the diagnostics after formatting and returns them as PostToolUse context",
  posixOnly,
  () => {
    const root = project();
    const file = join(root, "app.py");
    writeFileSync(file, "import os\n");
    const bin = fakeTools({ ruff: { out: `${file}:1:8: F401 \`os\` imported but unused` } });
    const r = spawnSync("bash", [FORMAT], {
      input: JSON.stringify(hookFor(root, file)),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(out.hookSpecificOutput.additionalContext, /F401/);
    // The formatting behaviour is unchanged: no ruff config, so ruff format/--fix never ran.
    assert.doesNotMatch(argv(bin), /ruff format|--fix(?!\S)/);
    assert.match(r.stderr, /no ruff config found/);
  },
);

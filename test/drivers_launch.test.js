// FR-003: subscription-mode launches scrub key variables, run a binary from outside the
// project, and refuse permission-bypass flags. FR-004: no model id literal under src/drivers/.
// Every vendor CLI here is a fake shell script on a temporary PATH; no real login is used.
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSpec, launch } from "../src/drivers/launch.js";
import { DRIVERS, driver } from "../src/drivers/table.js";

const posixOnly = { skip: process.platform === "win32" && "fake CLIs are shell scripts" };
const FIXTURES = fileURLToPath(new URL("./fixtures/drivers/", import.meta.url));
const key = (...parts) => parts.join("_");

/** A fake vendor CLI that records its environment variable NAMES and prints a fixture. */
function fakeCli(dir, name, fixture) {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(
    p,
    `#!/bin/sh\nenv | cut -d= -f1 > "${dir}/${name}.env"\necho "$*" > "${dir}/${name}.argv"\ncat "${join(FIXTURES, fixture)}"\nexit 0\n`,
  );
  chmodSync(p, 0o755);
  return dir;
}

const project = () => realpathSync(mkdtempSync(join(tmpdir(), "forge-drv-project-")));
const binDir = () => realpathSync(mkdtempSync(join(tmpdir(), "forge-drv-bin-")));
const envWith = (bin, extra = {}) => ({ PATH: `${bin}${delimiter}${process.env.PATH}`, ...extra });
const under = (root, p) => !relative(root, p).startsWith("..");

test(
  "subscription mode: the child env lacks the scrub variables the parent had",
  posixOnly,
  async () => {
    const root = project();
    for (const id of ["claude-code", "codex", "kimi"]) {
      const row = driver(id);
      const fixture = {
        "claude-code": "claude-code.jsonl",
        codex: "codex.jsonl",
        kimi: "kimi.txt",
      }[id];
      const bin = fakeCli(binDir(), row.bin, fixture);
      const secrets = Object.fromEntries(row.scrub.map((k) => [k, "placeholder"]));
      assert.ok(row.scrub.length > 0);
      const env = envWith(bin, { ...secrets, KEEP_ME: "1" });
      const spec = buildSpec(row, {
        prompt: "hello",
        cwd: root,
        mode: "subscription-cli",
        env,
        projectRoot: root,
      });

      for (const k of row.scrub) {
        assert.equal(env[k], "placeholder", "the parent env object is not mutated");
        assert.ok(!(k in spec.env), `${id}: ${k} scrubbed from the spec`);
      }
      assert.equal(spec.env.KEEP_ME, "1");
      assert.equal(spec.file, join(bin, row.bin));
      assert.ok(!under(root, spec.file), "binary resolves outside the project root");
      for (const f of ["--bare", ...row.forbiddenFlags]) assert.ok(!spec.args.includes(f));

      const events = [];
      const code = await launch(spec, {
        parser: row.parser,
        run: "r1",
        onEvent: (e) => events.push(e),
      });
      assert.equal(code, 0);
      assert.ok(events.length > 0);
      assert.deepEqual(
        events.map((e) => e.seq),
        events.map((_, i) => i),
      );
      assert.ok(events.every((e) => e.driver === id && e.run === "r1"));
      const childNames = readFileSync(join(bin, `${row.bin}.env`), "utf8").split("\n");
      for (const k of row.scrub)
        assert.ok(!childNames.includes(k), `${id}: ${k} absent in the child`);
      assert.ok(childNames.includes("KEEP_ME"));
      assert.equal(readFileSync(join(bin, `${row.bin}.argv`), "utf8").trim(), spec.args.join(" "));
    }
  },
);

test("api-key mode keeps the key variable for the vendor to read", posixOnly, () => {
  const root = project();
  const bin = fakeCli(binDir(), "gemini", "gemini.jsonl");
  const name = key("GEMINI", "API", "KEY");
  const spec = buildSpec(driver("gemini"), {
    prompt: "hello",
    cwd: root,
    mode: "api-key",
    env: envWith(bin, { [name]: "placeholder" }),
    projectRoot: root,
  });
  assert.equal(spec.env[name], "placeholder");
});

test("a binary inside the project root is refused", posixOnly, () => {
  const root = project();
  const planted = fakeCli(join(root, "node_modules", ".bin"), "claude", "claude-code.jsonl");
  const outside = fakeCli(binDir(), "claude", "claude-code.jsonl");
  const opts = { prompt: "hello", cwd: root, mode: "subscription-cli", projectRoot: root };
  assert.throws(
    () =>
      buildSpec(driver("claude-code"), {
        ...opts,
        env: { PATH: `${planted}${delimiter}${outside}` },
      }),
    /inside the project/,
  );
  // A relative PATH entry is skipped: it would resolve against the working directory.
  const spec = buildSpec(driver("claude-code"), {
    ...opts,
    env: { PATH: `.${delimiter}${outside}` },
  });
  assert.equal(spec.file, join(outside, "claude"));
  assert.throws(
    () => buildSpec(driver("claude-code"), { ...opts, env: { PATH: binDir() } }),
    /not found on PATH/,
  );
});

test("forbidden flags, disallowed modes and flag-like prompts are refused", posixOnly, () => {
  const root = project();
  const bin = binDir();
  for (const row of DRIVERS) fakeCli(bin, row.bin, "kimi.txt");
  const base = { prompt: "hello", cwd: root, env: envWith(bin), projectRoot: root };
  for (const row of DRIVERS) {
    const mode = row.auth[0];
    assert.ok(buildSpec(row, { ...base, mode }).args.includes("hello"));
    for (const f of row.forbiddenFlags)
      assert.throws(
        () => buildSpec(row, { ...base, mode, extraArgs: [f] }),
        /bypasses/,
        `${row.id} ${f}`,
      );
    assert.throws(() => buildSpec(row, { ...base, mode: "proxy" }), /does not allow mode/);
    assert.throws(() => buildSpec(row, { ...base, mode, prompt: "--yolo" }), /must not start/);
  }
  const claude = driver("claude-code");
  assert.throws(
    () =>
      buildSpec(claude, {
        ...base,
        mode: "subscription-cli",
        extraArgs: ["--permission-mode", "bypassPermissions"],
      }),
    /bypasses/,
  );
  const codex = driver("codex");
  for (const extra of [
    ["--sandbox", "danger-full-access"],
    ["--sandbox=danger-full-access"],
    ["-c", 'sandbox_mode="danger-full-access"'],
  ])
    assert.throws(
      () => buildSpec(codex, { ...base, mode: "subscription-cli", extraArgs: extra }),
      /bypasses/,
    );
  // The prompt text itself may mention a value without tripping the check.
  assert.ok(
    buildSpec(codex, {
      ...base,
      mode: "subscription-cli",
      prompt: "why is danger-full-access risky?",
    }),
  );
  assert.throws(
    () => buildSpec(driver("gemini"), { ...base, mode: "subscription-cli" }),
    /does not allow mode/,
  );
  assert.throws(
    () =>
      buildSpec(driver("gemini"), {
        ...base,
        mode: "api-key",
        extraArgs: ["--approval-mode", "yolo"],
      }),
    /bypasses/,
  );
});

test("launch uses an injected spawn and rejects an unknown parser", async () => {
  const { PassThrough } = await import("node:stream");
  const { EventEmitter } = await import("node:events");
  let seen;
  const spawn = (file, args, opts) => {
    seen = { file, args, opts };
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill() {} });
    setImmediate(() => {
      child.stdout.end('{"type":"turn.started"}\nnot json\n');
      setImmediate(() => child.emit("close", 3));
    });
    return child;
  };
  const spec = { file: "/opt/codex", args: ["exec"], env: { A: "1" }, cwd: "/tmp" };
  const events = [];
  const code = await launch(spec, {
    spawn: /** @type {any} */ (spawn),
    parser: "codex",
    onEvent: (e) => events.push(e),
  });
  assert.equal(code, 3);
  assert.equal(seen.file, "/opt/codex");
  assert.deepEqual(seen.opts.env, { A: "1" });
  assert.deepEqual(
    events.map((e) => e.kind),
    ["raw", "raw"],
  );
  await assert.rejects(
    launch(spec, { spawn: /** @type {any} */ (spawn), parser: "nope" }),
    /Unknown parser/,
  );
});

// FR-004. Model-family prefixes followed by a version or tier. A driver id such as
// `claude-code` or the `kimi` binary name does not match.
const MODEL_ID =
  /\b(claude-(?:opus|sonnet|haiku|instant|\d)|gpt-\d|gpt-4o|o[134]-(?:mini|preview|pro)|gemini-(?:\d|pro|flash|ultra|exp)|kimi-(?:k\d|for-coding|latest)|moonshot-v\d)/i;

test("no model id literal under src/drivers/", () => {
  assert.ok(
    MODEL_ID.test("x claude-sonnet-4 y") && MODEL_ID.test("gemini-2.0-flash"),
    "the scan bites",
  );
  assert.ok(!MODEL_ID.test("claude-code") && !MODEL_ID.test('bin: "kimi"'), "driver ids pass");
  const dir = fileURLToPath(new URL("../src/drivers/", import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 3);
  for (const f of files) {
    const hit = readFileSync(join(dir, f), "utf8").match(MODEL_ID);
    assert.equal(hit, null, `${f}: ${hit?.[0]}`);
  }
});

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
import { delimiter, isAbsolute, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSpec, launch } from "../src/drivers/launch.js";
import { DRIVERS, driver } from "../src/drivers/table.js";

const posixOnly = { skip: process.platform === "win32" && "fake CLIs are shell scripts" };
const FIXTURES = fileURLToPath(new URL("./fixtures/drivers/", import.meta.url));
const key = (...parts) => parts.join("_");
const FIXTURE = {
  "claude-code": "claude-code.jsonl",
  codex: "codex.jsonl",
  gemini: "gemini.jsonl",
  kimi: "kimi.txt",
};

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

/** The exact argument list each launchable row builds for the prompt "hello". */
const EXPECTED_ARGS = {
  "claude-code": ["-p", "hello", "--output-format", "stream-json", "--verbose"],
  codex: ["exec", "--json", "hello"],
  gemini: ["-p", "hello", "--output-format", "stream-json"],
};

test(
  "subscription mode: the child env lacks the scrub variables the parent had",
  posixOnly,
  async () => {
    const root = project();
    for (const id of ["claude-code", "codex"]) {
      const row = driver(id);
      const bin = fakeCli(binDir(), row.bin, FIXTURE[id]);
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
      assert.deepEqual(spec.args, EXPECTED_ARGS[id]);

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

test("key variables are scrubbed whatever their case", posixOnly, () => {
  const root = project();
  const bin = fakeCli(binDir(), "claude", FIXTURE["claude-code"]);
  const lower = key("anthropic", "api", "key");
  const mixed = key("Anthropic", "Auth", "Token");
  const spec = buildSpec(driver("claude-code"), {
    prompt: "hello",
    cwd: root,
    mode: "subscription-cli",
    env: envWith(bin, { [lower]: "placeholder", [mixed]: "placeholder" }),
    projectRoot: root,
  });
  assert.ok(!(lower in spec.env) && !(mixed in spec.env));
});

test("without an env argument the scrub applies to the process environment", posixOnly, () => {
  const root = project();
  const bin = fakeCli(binDir(), "codex", FIXTURE.codex);
  const name = key("OPENAI", "API", "KEY");
  const saved = { PATH: process.env.PATH, [name]: process.env[name] };
  process.env[name] = "placeholder";
  process.env.PATH = `${bin}${delimiter}${saved.PATH}`;
  try {
    const spec = buildSpec(driver("codex"), {
      prompt: "hello",
      cwd: root,
      mode: "subscription-cli",
      projectRoot: root,
    });
    assert.ok(!(name in spec.env));
    assert.equal(spec.file, join(bin, "codex"));
  } finally {
    process.env.PATH = saved.PATH;
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("api-key mode keeps the key variable for the vendor to read", posixOnly, () => {
  const root = project();
  const bin = fakeCli(binDir(), "gemini", FIXTURE.gemini);
  const name = key("GEMINI", "API", "KEY");
  const spec = buildSpec(driver("gemini"), {
    prompt: "hello",
    cwd: root,
    mode: "api-key",
    env: envWith(bin, { [name]: "placeholder" }),
    projectRoot: root,
  });
  assert.equal(spec.env[name], "placeholder");
  assert.deepEqual(spec.args, EXPECTED_ARGS.gemini);
});

test("a binary inside the project root is refused", posixOnly, () => {
  const root = project();
  const planted = fakeCli(join(root, "node_modules", ".bin"), "claude", FIXTURE["claude-code"]);
  const outside = fakeCli(binDir(), "claude", FIXTURE["claude-code"]);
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

test("the child PATH drops empty, relative and in-project entries", posixOnly, () => {
  const root = project();
  // An npm-installed CLI starts with `#!/usr/bin/env node`; a planted `node` must not win.
  const planted = join(root, "node_modules", ".bin");
  mkdirSync(planted, { recursive: true });
  writeFileSync(join(planted, "node"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(planted, "node"), 0o755);
  const outside = fakeCli(binDir(), "claude", FIXTURE["claude-code"]);
  const PATH = [planted, ".", "", "bin", root, outside, "/usr/bin"].join(delimiter);
  const spec = buildSpec(driver("claude-code"), {
    prompt: "hello",
    cwd: root,
    mode: "subscription-cli",
    env: { PATH },
    projectRoot: root,
  });
  const entries = spec.env.PATH.split(delimiter);
  assert.ok(!entries.includes(planted));
  assert.ok(entries.every((d) => d && isAbsolute(d) && !under(root, realpathSync(d))));
  assert.ok(entries.includes(outside));
});

test("every spelling of PATH in the environment gets the same cleaned value", posixOnly, () => {
  const root = project();
  const planted = join(root, "node_modules", ".bin");
  mkdirSync(planted, { recursive: true });
  const outside = fakeCli(binDir(), "claude", FIXTURE["claude-code"]);
  // Two keys that differ only by case: the binary resolves through the first one, and the
  // second must not reach the child unfiltered.
  const spec = buildSpec(driver("claude-code"), {
    prompt: "hello",
    cwd: root,
    mode: "subscription-cli",
    env: { Path: outside, PATH: `${planted}${delimiter}/usr/bin` },
    projectRoot: root,
  });
  assert.equal(spec.env.Path, outside);
  assert.equal(spec.env.PATH, outside);
});

test("extra arguments come only from the row's allow-list", posixOnly, () => {
  const root = project();
  const bin = binDir();
  for (const row of DRIVERS) fakeCli(bin, row.bin, FIXTURE[row.id]);
  const base = { prompt: "hello", cwd: root, env: envWith(bin), projectRoot: root };
  const claude = driver("claude-code");
  const codex = driver("codex");
  const sub = { ...base, mode: "subscription-cli" };

  // The reviewer's case: a prompt equal to a forbidden value no longer exempts that value.
  assert.throws(
    () =>
      buildSpec(codex, {
        ...sub,
        prompt: "danger-full-access",
        extraArgs: ["-s", "danger-full-access"],
      }),
    /Refusing/,
  );
  for (const extra of [
    ["--sandbox", "danger-full-access"],
    ["--sandbox=danger-full-access"],
    ["-c", 'sandbox_mode="danger-full-access"'],
    ["--sandbox"],
    ["--sandbox", "--model"],
  ])
    assert.throws(
      () => buildSpec(codex, { ...sub, extraArgs: extra }),
      /Refusing/,
      extra.join(" "),
    );
  for (const extra of [
    ["--settings", '{"permissions":{"defaultMode":"bypassPermissions"}}'],
    ["--permission-mode", "bypassPermissions"],
    ["--permissionMode=bypassPermissions"],
    ["-pv"],
    ["--model=x", "extra-positional"],
  ])
    assert.throws(
      () => buildSpec(claude, { ...sub, extraArgs: extra }),
      /Refusing/,
      extra.join(" "),
    );

  assert.deepEqual(buildSpec(claude, { ...sub, extraArgs: ["--model", "x"] }).args, [
    ...EXPECTED_ARGS["claude-code"],
    "--model",
    "x",
  ]);
  assert.deepEqual(
    buildSpec(claude, { ...sub, extraArgs: ["--model=x", "--max-turns", "3"] }).args.slice(-3),
    ["--model=x", "--max-turns", "3"],
  );
  assert.deepEqual(
    buildSpec(codex, { ...sub, extraArgs: ["--sandbox", "workspace-write", "--model", "x"] }).args,
    [...EXPECTED_ARGS.codex, "--sandbox", "workspace-write", "--model", "x"],
  );
  assert.ok(buildSpec(codex, { ...sub, extraArgs: ["--sandbox=read-only"] }));
  // A prompt that merely mentions a value is fine when no argument uses it.
  assert.ok(buildSpec(codex, { ...sub, prompt: "why is danger-full-access risky?" }));
  assert.ok(buildSpec(driver("gemini"), { ...base, mode: "api-key", extraArgs: ["--model", "x"] }));
  assert.throws(
    () =>
      buildSpec(driver("gemini"), {
        ...base,
        mode: "api-key",
        extraArgs: ["--approval-mode", "yolo"],
      }),
    /Refusing/,
  );
});

test("forbidden flags, disallowed modes and flag-like prompts are refused", posixOnly, () => {
  const root = project();
  const bin = binDir();
  for (const row of DRIVERS) fakeCli(bin, row.bin, FIXTURE[row.id]);
  const base = { prompt: "hello", cwd: root, env: envWith(bin), projectRoot: root };
  for (const row of DRIVERS.filter((r) => !r.refuse)) {
    const mode = row.auth[0];
    assert.deepEqual(buildSpec(row, { ...base, mode }).args, EXPECTED_ARGS[row.id]);
    for (const f of row.forbiddenFlags)
      assert.throws(
        () => buildSpec(row, { ...base, mode, extraArgs: [f] }),
        /Refusing/,
        `${row.id} ${f}`,
      );
    assert.throws(() => buildSpec(row, { ...base, mode: "proxy" }), /does not allow mode/);
    assert.throws(() => buildSpec(row, { ...base, mode, prompt: "--yolo" }), /must not start/);
  }
  assert.ok(driver("codex").forbiddenFlags.includes("--yolo"));
  assert.throws(
    () => buildSpec(driver("gemini"), { ...base, mode: "subscription-cli" }),
    /does not allow mode/,
  );
});

test("a row with a refuse reason is not launchable", posixOnly, () => {
  const root = project();
  const bin = fakeCli(binDir(), "kimi", FIXTURE.kimi);
  const kimi = driver("kimi");
  assert.equal(typeof kimi.refuse, "string");
  assert.throws(
    () =>
      buildSpec(kimi, {
        prompt: "hello",
        cwd: root,
        mode: "subscription-cli",
        env: envWith(bin),
        projectRoot: root,
      }),
    (e) => e instanceof Error && e.message.includes(kimi.refuse),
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

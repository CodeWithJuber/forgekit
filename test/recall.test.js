import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { add, consolidate, list } from "../src/recall.js";
import { fakeGithubPat } from "./_fixtures.js";

// Default is now ledger-only; these cases exercise the legacy FILE store (the
// FORGE_LEDGER_ONLY=0 escape hatch). Pin it here so they test that path directly.
process.env.FORGE_LEDGER_ONLY = "0";

const store = () => mkdtempSync(join(tmpdir(), "forge-recall-"));

test("add stores a fact and updates the index", () => {
  const s = store();
  const res = add(s, "DB port quirk", "Postgres runs on 5433 here, not 5432.");
  assert.equal(res.ok, true);
  assert.deepEqual(list(s), ["db-port-quirk"]);
  assert.match(readFileSync(join(s, "MEMORY.md"), "utf8"), /db-port-quirk/);
});

test("add refuses secrets (stores nothing)", () => {
  const s = store();
  const res = add(s, "api creds", `token is ${fakeGithubPat()}`);
  assert.equal(res.ok, false);
  assert.match(res.reason, /refused/);
  assert.deepEqual(list(s), []);
});

test("add refuses a secret-ish key ASSIGNED to a value", () => {
  const s = store();
  for (const body of [
    'password = "hunter2xyz"',
    "SECRET_KEY: djangoInsecure9",
    "api_key=abcdef12",
  ]) {
    assert.equal(add(s, "k", body).ok, false, `should refuse: ${body}`);
  }
});

test("add allows a bare mention of secret/password/api key (a pointer, not a value)", () => {
  const s = store();
  // These are the legitimate notes the over-broad word match used to reject.
  assert.equal(add(s, "auth note", "implement password hashing with argon2 in auth.js").ok, true);
  assert.equal(add(s, "rotate note", "rotate the api key helper before release").ok, true);
  assert.equal(add(s, "vault note", "the secret lives in the vault, not the repo").ok, true);
});

test("consolidate removes exact-duplicate bodies", () => {
  const s = store();
  add(s, "rule one", "always run migrations before deploy");
  add(s, "rule one restated", "always run migrations before deploy");
  assert.equal(list(s).length, 2);
  const { removed } = consolidate(s);
  assert.equal(removed, 1);
  assert.equal(list(s).length, 1);
});

test("add regression (E5): two non-ASCII fact names no longer overwrite each other", () => {
  // Both names slugged to "" → the "fact" fallback, so the second add overwrote the first.
  const s = store();
  assert.equal(add(s, "مفتاح الواجهة", "the api base is https://a.example").ok, true);
  assert.equal(add(s, "数据库地址", "db host is db.internal").ok, true);
  const slugs = list(s);
  assert.equal(slugs.length, 2, `both facts kept: ${slugs.join(", ")}`);
  assert.ok(!slugs.includes("fact"));
});

test("add: a fact stored under an older, lossier slug is migrated, not duplicated", () => {
  // The Unicode-aware slug changed this fact's key: it used to strip to "" and land on the
  // shared "fact" fallback. Re-adding it must MOVE the fact, not leave the pre-upgrade file
  // behind — a stale twin that list()/MEMORY.md would keep serving (found by review).
  const s = store();
  const dir = join(s, "facts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "fact.md"), "# مفتاح الواجهة\n\nthe api base is https://old.example\n");
  assert.equal(add(s, "مفتاح الواجهة", "the api base is https://new.example").ok, true);
  const slugs = list(s);
  assert.equal(slugs.length, 1, `one entry per name, got: ${slugs.join(", ")}`);
  assert.ok(!existsSync(join(dir, "fact.md")), "the pre-upgrade file is gone");
  assert.match(readFileSync(join(dir, `${slugs[0]}.md`), "utf8"), /new\.example/);
});

test("CLI regression: recall add keeps a fact that starts with a dash or holds a flag, verbatim", (t) => {
  // `recall raw` checks its flags; `recall add` must not, or facts such as
  // "--no-verify must never be used here" are refused as unknown flags.
  const home = mkdtempSync(join(tmpdir(), "forge-recall-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cli = join(fileURLToPath(new URL("..", import.meta.url)), "src", "cli.js");
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "recall", ...args], {
      encoding: "utf8",
      env: { ...process.env, FORGE_HOME: home },
    });
  const facts = [
    ["no-verify", "--no-verify must never be used here"],
    ["unlimited", "-1 means unlimited"],
    ["json-flag", "pass --json to get one JSON document"],
  ];
  for (const [name, fact] of facts) {
    const r = run("add", name, fact);
    assert.equal(r.status, 0, `${fact}: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`saved: ${name}`));
  }
  const s = join(home, "recall");
  assert.deepEqual(list(s).sort(), facts.map(([n]) => n).sort());
  for (const [name, fact] of facts)
    assert.ok(readFileSync(join(s, "facts", `${name}.md`), "utf8").includes(fact), name);
  const listed = run("list");
  assert.equal(listed.status, 0, listed.stderr);
  for (const [name] of facts) assert.match(listed.stdout, new RegExp(`- ${name}$`, "m"));
  const raw = run("raw", "x", "--bogus");
  assert.equal(raw.status, 1);
  assert.match(raw.stderr, /recall: unknown flag --bogus/);
});

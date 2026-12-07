// The uicheck, research, crawl, vault and peer handlers as a package without the full CLI runs
// them: each imports only its own libraries and the command-line kit (never ./shared.js, the
// project ledger or the model loop), works without the optional dependencies the full CLI lends
// it, and says so where a feature is then unavailable. forgekit-only: it reads the repository's
// import graph through scripts/children.mjs, so packages do not copy this file.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { closure, REPO_ROOT } from "../scripts/children.mjs";
import { BRAND, commandLine } from "../src/brand.js";
import { handleCrawl } from "../src/cli/crawl.js";
import { handlePeer } from "../src/cli/peer.js";
import { handleResearch } from "../src/cli/research.js";
import { handleUicheck } from "../src/cli/uicheck.js";
import { handleVault } from "../src/cli/vault.js";
import * as ledger from "../src/ledger.js";
import { jaccard, SKETCH_K, shingles, sketch } from "../src/minhash.js";

const dir = mkdtempSync(join(tmpdir(), "standalone-wave2-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Run a handler in-process with `cwd` as the working folder; what it printed and its status. */
async function capture(fn, cwd = dir) {
  const out = [];
  const err = [];
  const { log, error } = console;
  const before = process.exitCode;
  const here = process.cwd();
  process.exitCode = 0;
  console.log = (...a) => out.push(stripVTControlCharacters(a.join(" ")));
  console.error = (...a) => err.push(stripVTControlCharacters(a.join(" ")));
  process.chdir(cwd);
  try {
    await fn();
    return { out: out.join("\n"), err: err.join("\n"), status: process.exitCode };
  } finally {
    process.chdir(here);
    console.log = log;
    console.error = error;
    process.exitCode = before;
  }
}

/** A handler's import closure without the registry, which a package generates for itself. */
const own = (file) =>
  closure(REPO_ROOT, file).files.filter((f) => !/^src\/commands(_[a-z_]+)?\.js$/.test(f));
const KIT = ["src/brand.js", "src/cli/args.js", "src/command_help.js", "src/fmt.js", "src/math.js"];

test("each handler's closure is its libraries and the kit: no shared.js, ledger or loop", () => {
  const expected = {
    "src/cli/uicheck.js": [
      "src/private_paths.js",
      "src/secrets.js",
      "src/ui_webmcp.js",
      "src/uicheck.js",
      "src/uifingerprint.js",
      "src/uiinteract.js",
      "src/uijourney.js",
      "src/uiscroll.js",
      "src/uivisual.js",
    ],
    "src/cli/research.js": ["src/minhash.js", "src/recent_research.js"],
    "src/cli/crawl.js": [
      "src/crawl.js",
      "src/injection.js",
      "src/pinned_fetch.js",
      "src/private_address.js",
      "src/retrieval.js",
    ],
    "src/cli/vault.js": ["src/vault.js"],
    "src/cli/peer.js": ["src/clean_text.js", "src/peer.js", "src/private_paths.js"],
  };
  for (const [handler, libs] of Object.entries(expected)) {
    const files = own(handler);
    const extra = files.filter((f) => f !== handler && !KIT.includes(f) && !libs.includes(f));
    assert.deepEqual(extra, [], `${handler} imports ${extra.join(", ")}`);
    for (const lib of libs) assert.ok(files.includes(lib), `${handler} no longer reaches ${lib}`);
  }
});

test("the MinHash helpers are one implementation, re-exported by the ledger", () => {
  assert.equal(ledger.jaccard, jaccard);
  assert.equal(ledger.shingles, shingles);
  assert.equal(ledger.sketch, sketch);
  assert.equal(ledger.SKETCH_K, SKETCH_K);
  assert.equal(jaccard(sketch("a b c d e"), sketch("a b c d e")), 1);
});

const CSS = `.card { color: #1f2937; background: #ffffff; padding: 8px 16px; margin: 24px;
  border-radius: 8px; box-shadow: 0 1px 2px rgba(0,0,0,.1); font-family: Inter, sans-serif; }
.btn { color: #ffffff; background: #3b82f6; padding: 4px 12px; border-radius: 4px; }`;

test("uicheck without a ledger: design gates slop-only, --mint and --record are refused", async () => {
  const root = join(dir, "ui-alone");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "app.css"), CSS);
  const design = await capture(() => handleUicheck(["uicheck", "design", "app.css"]), root);
  assert.match(design.out, /slop distance: /);
  assert.match(design.out, /conformance: {3}\(no project fingerprint — slop-only; this command/);
  assert.doesNotMatch(design.out, /--mint/);
  const mint = await capture(
    () => handleUicheck(["uicheck", "fingerprint", "app.css", "--mint"]),
    root,
  );
  assert.equal(mint.status, 1);
  assert.match(mint.err, new RegExp(`${commandLine("uicheck")} fingerprint: --mint stores`));
  assert.equal(mint.out, "", "nothing measured or printed before the refusal");
  const record = await capture(
    () => handleUicheck(["uicheck", "interact", "page.html", "--record"]),
    root,
  );
  assert.equal(record.status, 1);
  assert.match(record.err, /--record stores the verdict in the project ledger/);
  assert.equal(existsSync(join(root, BRAND.dir)), false, "nothing written to the state folder");
  const fp = await capture(() => handleUicheck(["uicheck", "fingerprint", "app.css"]), root);
  assert.equal(fp.status, 0, fp.err);
  assert.match(fp.out, /palette: {2}\d+ color/);
});

test("uicheck: an unknown --taste names the installed profiles, or the caller's hint", async () => {
  const root = join(dir, "ui-taste");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "app.css"), CSS);
  const argv = ["uicheck", "design", "app.css", "--taste", "nope"];
  const alone = await capture(() => handleUicheck(argv), root);
  assert.equal(alone.status, 1);
  assert.match(
    alone.err,
    /unknown taste profile "nope" — (known profiles: [\w, -]+|no taste profile is installed)$/,
  );
  const hinted = await capture(() => handleUicheck(argv, { tasteHint: "ask the designer" }), root);
  assert.match(hinted.err, /unknown taste profile "nope" — ask the designer$/);
});

test("uicheck with a ledger: design reads the stored vector and stamps the verdict", async () => {
  const root = join(dir, "ui-ledger");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "app.css"), CSS);
  const calls = [];
  const stub = {
    loadProjectFingerprint: (r) => {
      calls.push(["load", basename(r)]);
      return null;
    },
    mintProjectFingerprint: (_root, files) => {
      calls.push(["mint", files]);
      return { ok: true, id: "abcdef0123456789", existed: false };
    },
    recordInteraction: () => ({ recorded: false, reason: "stub" }),
    recordUiCheck: (_cwd, stamp) => {
      calls.push(["stamp", stamp.check, stamp.files]);
      return true;
    },
    epochDay: () => 7,
  };
  const deps = { ledger: async () => stub };
  const design = await capture(() => handleUicheck(["uicheck", "design", "app.css"], deps), root);
  assert.match(design.out, /mint one: `.+ fingerprint <ui files> --mint`/);
  const mint = await capture(
    () => handleUicheck(["uicheck", "fingerprint", "app.css", "--mint"], deps),
    root,
  );
  assert.equal(mint.status, 0, mint.err);
  assert.match(mint.out, /minted fingerprint claim abcdef012345 — the gate's "home"/);
  assert.deepEqual(calls, [
    ["load", "ui-ledger"],
    ["stamp", "design", ["app.css"]],
    ["mint", ["app.css"]],
  ]);
});

test("uicheck: the title line comes from the caller, and usage names the command line", async () => {
  const titles = [];
  const r = await capture(() =>
    handleUicheck(["uicheck", "contrast", "#000", "#fff"], { heading: (t) => titles.push(t) }),
  );
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(titles, [`${BRAND.brand} uicheck — deterministic UI review\n`]);
  const quiet = await capture(() => handleUicheck(["uicheck", "contrast", "#000", "#fff"]));
  assert.ok(quiet.out.startsWith("  contrast #000 on #fff: 21:1"), quiet.out);
  const usage = await capture(() => handleUicheck(["uicheck", "visual"]));
  assert.match(usage.err, new RegExp(`^usage: ${commandLine("uicheck")} visual <file-or-url>`));
});

test("research: the title line only from the caller; the reliability file in BRAND.dir", async () => {
  const root = join(dir, "research");
  mkdirSync(root, { recursive: true });
  const items = join(root, "items.json");
  writeFileSync(items, "[]");
  const argv = ["research", "recent", "sync engines", "--no-hn", "--items", items];
  const titles = [];
  const told = await capture(() => handleResearch(argv, { heading: (t) => titles.push(t) }), root);
  assert.equal(told.status, 0, told.err);
  assert.deepEqual(titles, [`${BRAND.brand} research — sync engines (last 30 days)\n`]);
  const quiet = await capture(() => handleResearch(argv), root);
  assert.match(quiet.out, /^ {2}0 items · 0 in the window/);
  await capture(() => handleResearch(["research", "outcome", "example.com", "confirmed"]), root);
  assert.ok(existsSync(join(root, BRAND.dir, "research", "reliability.json")));
  await assert.rejects(
    () => handleResearch(["research", "outcome", "example.com", "maybe"]),
    new RegExp(`^Error: Usage: ${commandLine("research")} outcome <domain>`),
  );
});

test("crawl: a missing start URL names the command line", async () => {
  await assert.rejects(
    () => handleCrawl(["crawl"]),
    new RegExp(`^Error: Name a start URL: ${commandLine("crawl")} <url>`),
  );
});

test("vault: the snapshot is kept in the vault's state folder, BRAND.dir", async () => {
  const root = join(dir, "vault");
  await capture(() => handleVault(["vault", "init", root]));
  writeFileSync(join(root, "notes", "a.md"), "---\ntitle: A\n---\nsome words\n");
  const snap = await capture(() => handleVault(["vault", "diff", root, "--snapshot"]));
  assert.equal(snap.status, 0, snap.err);
  assert.match(snap.out, new RegExp(`${commandLine("vault")} diff shows what changes next`));
  assert.ok(existsSync(join(root, BRAND.dir, "vault-snapshot.json")));
  const bad = await capture(() => handleVault(["vault", "check", "--bogus"]));
  assert.equal(bad.status, 1);
  assert.match(bad.err, new RegExp(`^ {2}${commandLine("vault")}: unknown flag --bogus`));
});

test("peer: keys go where the caller says, else under BRAND.home; never inside the workspace", async () => {
  const given = join(dir, "peer-state");
  const work = join(dir, "peer-work");
  mkdirSync(work, { recursive: true });
  const placed = await capture(
    () => handlePeer(["peer", "init", "--name", "ann"], { stateDir: given }),
    work,
  );
  assert.equal(placed.status, 0, placed.err);
  assert.ok(existsSync(join(given, "identity.json")));
  assert.match(placed.out, new RegExp(`next: ${commandLine("peer")} invite`));

  // Without a state folder from the caller: `peer` under BRAND.home, `~` being the home folder.
  const home = join(dir, "peer-home");
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    assert.equal(homedir(), home);
    const r = await capture(() => handlePeer(["peer", "init", "--name", "bob"]), work);
    assert.equal(r.status, 0, r.err);
    const expected = join(String(BRAND.home).replace(/^~/, home), "peer", "identity.json");
    assert.ok(existsSync(expected), `identity.json not at ${expected}`);
    // The same folder seen from inside it is refused, with the package's own fix.
    const inside = await capture(() => handlePeer(["peer", "peers"]), home);
    assert.equal(inside.status, 1);
    assert.match(
      inside.err,
      /peer keys must live outside the workspace: run .+ from a folder that does not hold /,
    );
  } finally {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
  const fixed = await capture(
    () => handlePeer(["peer", "peers"], { stateDir: join(work, "s"), stateFix: "move it" }),
    work,
  );
  assert.match(fixed.err, /peer keys must live outside the workspace: move it$/);
  const approve = await capture(
    () => handlePeer(["peer", "approve", "x"], { stateDir: given }),
    work,
  );
  assert.equal(approve.status, 1);
  assert.match(approve.err, /approve needs a person at an interactive terminal/);
});

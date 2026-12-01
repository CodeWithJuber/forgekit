// Access to `forge dash` is bound to the OS user who started it (src/dash.js): the page carries no
// write token. A one-time launch code, printed by the CLI and kept in that user's private launch
// file, is exchanged once for an HttpOnly session cookie and the write token; writes need both,
// and so do the workspace reads. Everything runs through the real server on 127.0.0.1:0.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DASH_SESSIONS_MAX,
  LAUNCH_CODE_TTL_MS,
  launchFile,
  SESSION_PATH,
  serve,
  sessionCookieName,
} from "../src/dash.js";
import { mintClaim } from "../src/ledger.js";
import { loadClaims, putClaim, repoLedger } from "../src/ledger_store.js";
import { launchCode } from "./_dash_session.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
// FORGE_HOME may be a folder other users share; the launch file never goes there.
const HOME = mkdtempSync(join(tmpdir(), "forge-dash-session-home-"));
process.env.FORGE_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));
const POSIX = process.platform !== "win32";

/** A repo with one claim, and a dashboard on it. */
async function start(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), "forge-dash-session-"));
  const claim = mintClaim({
    kind: "fact",
    body: { name: "port", text: "the dev server listens on 4242" },
    provenance: { author: "alice" },
    t: 100,
  }).claim;
  putClaim(repoLedger(root), claim);
  const server = serve(root, { port: 0, warn: () => {}, ...opts });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  if (!server.listening) await new Promise((r) => server.once("listening", r));
  const port = /** @type {any} */ (server.address()).port;
  return {
    root,
    claim,
    server,
    port,
    base: `http://127.0.0.1:${port}`,
    link: () => /** @type {any} */ (server).dashLaunchLink(),
    token: /** @type {any} */ (server).dashToken,
  };
}

/** A raw request: fetch adds headers of its own, this sends exactly what the test names. */
const raw = (port, { method = "GET", path = "/", headers = {}, body } = {}) =>
  new Promise((resolve) => {
    const r = request(
      { host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = "";
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    r.on("error", () => resolve({ status: -1, headers: {}, body: "" }));
    r.end(body);
  });

const exchange = (base, code, headers = {}) =>
  fetch(`${base}${SESSION_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ code }),
  });

const cli = (args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, FORGE_HOME: HOME, NO_COLOR: "1" },
    timeout: 60000,
  });

test("GET / serves the page with no write token and no launch code in it", async (t) => {
  const d = await start(t);
  const res = await fetch(`${d.base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(d.token, "the server has a write token");
  assert.ok(!html.includes(d.token), "the page does not carry the write token");
  assert.ok(!html.includes(launchCode(d.link())), "nor the launch code");
  assert.doesNotMatch(html, /__FORGE_DASH_TOKEN__|forge-dash-token/);
});

/** Exchange the current launch code: the `name=value` cookie and the token. */
async function session(d) {
  const res = await exchange(d.base, launchCode(d.link()));
  assert.equal(res.status, 200);
  const { token } = await res.json();
  return { token, cookie: String(res.headers.get("set-cookie")).split(";")[0] };
}

const TOKEN_PATH = "/api/session/token";

test("GET / works without a cookie and carries no project data", async (t) => {
  const d = await start(t);
  const res = await raw(d.port, { path: "/" });
  assert.equal(res.status, 200);
  assert.match(String(res.headers["content-type"]), /text\/html/);
  assert.ok(!res.body.includes(d.claim.body.text), "no claim text in the page shell");
  assert.ok(!res.body.includes(d.root), "no project path in the page shell");
});

test("every /api read needs the session cookie, and works with it", async (t) => {
  const d = await start(t);
  const reads = [
    "/api/data",
    "/api/standup",
    "/api/spend",
    "/api/data-views",
    "/api/claims?q=port",
    "/api/timeline",
    "/api/plans",
    "/api/harness",
    "/api/history",
    "/api/radar",
  ];
  for (const path of reads) {
    const bare = await raw(d.port, { path });
    assert.equal(bare.status, 403, `${path} without a session: ${bare.body.slice(0, 80)}`);
    assert.ok(!bare.body.includes(d.claim.body.text), `${path}: no data in the refusal`);
  }
  const { cookie } = await session(d);
  for (const path of reads) {
    const ok = await raw(d.port, { path, headers: { cookie } });
    assert.equal(ok.status, 200, `${path} with the session cookie: ${ok.body.slice(0, 80)}`);
  }
  const data = JSON.parse((await raw(d.port, { path: "/api/data", headers: { cookie } })).body);
  assert.equal(data.ledger.stats.total, 1, "the data itself is served with the cookie");
});

test("a reload: the session cookie alone gets the write token back, no-store, and writes work", async (t) => {
  const d = await start(t);
  const { cookie } = await session(d);
  // A fresh page load: no token in memory, only the cookie the browser kept.
  for (const browser of [
    {},
    { "sec-fetch-site": "same-origin" },
    { "sec-fetch-site": "none" },
    { "sec-fetch-site": "same-origin", origin: d.base },
  ]) {
    const res = await raw(d.port, { path: TOKEN_PATH, headers: { cookie, ...browser } });
    assert.equal(res.status, 200, `${JSON.stringify(browser)}: ${res.body}`);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(res.body), { token: d.token }, "the write token itself");
  }
  const { token } = JSON.parse((await raw(d.port, { path: TOKEN_PATH, headers: { cookie } })).body);
  const write = await raw(d.port, {
    method: "POST",
    path: "/api/ratify",
    headers: { "content-type": "application/json", "x-forge-token": token, cookie },
    body: JSON.stringify({ id: d.claim.id.slice(0, 8) }),
  });
  assert.equal(write.status, 200, write.body);
});

test("the token is given back only to this origin's own page with a live session", async (t) => {
  const d = await start(t);
  const { cookie } = await session(d);
  const refused = [
    [{}, "no cookie"],
    [{ cookie: `${sessionCookieName(d.port)}=${"A".repeat(43)}` }, "a cookie no exchange issued"],
    [{ cookie, origin: "https://evil.example" }, "a foreign origin"],
    [{ cookie, origin: "http://127.0.0.1:1" }, "another port"],
    [{ cookie, origin: `https://127.0.0.1:${d.port}` }, "another scheme"],
    [{ cookie, origin: "null" }, "an opaque origin"],
    [{ cookie, "sec-fetch-site": "cross-site" }, "a cross-site fetch"],
    [{ cookie, "sec-fetch-site": "same-site" }, "a same-site fetch from another origin"],
  ];
  for (const [headers, why] of refused) {
    const res = await raw(d.port, { path: TOKEN_PATH, headers });
    assert.equal(res.status, 403, why);
    assert.deepEqual(JSON.parse(res.body), { error: "refused" }, why);
  }
  const foreignHost = await raw(d.port, {
    path: TOKEN_PATH,
    headers: { cookie, host: "attacker.invalid" },
  });
  assert.equal(foreignHost.status, 403, "a request not addressed to this server");
  assert.ok(!foreignHost.body.includes(d.token));
});

test("sessions: past DASH_SESSIONS_MAX the oldest goes first; a failed exchange evicts nothing", async (t) => {
  const d = await start(t);
  const live = async (cookie) =>
    (await raw(d.port, { path: TOKEN_PATH, headers: { cookie } })).status;
  const cookies = [];
  for (let i = 0; i < DASH_SESSIONS_MAX; i++) cookies.push((await session(d)).cookie);
  for (const cookie of cookies) assert.equal(await live(cookie), 200, "all within the cap");
  assert.equal((await exchange(d.base, "A".repeat(43))).status, 403);
  for (const cookie of cookies) assert.equal(await live(cookie), 200, "a refusal evicts nobody");
  const newest = (await session(d)).cookie;
  assert.equal(await live(cookies[0]), 403, "the oldest session is gone");
  for (const cookie of [...cookies.slice(1), newest]) assert.equal(await live(cookie), 200);
});

test("concurrent exchanges of one code: exactly one succeeds", async (t) => {
  const d = await start(t);
  const code = launchCode(d.link());
  const statuses = await Promise.all(Array.from({ length: 8 }, () => exchange(d.base, code)));
  assert.deepEqual(statuses.map((r) => r.status).sort(), [200, 403, 403, 403, 403, 403, 403, 403]);
});

test("the page's session code: the code leaves the address bar before it is sent, and no token is stored or logged", () => {
  // Windows checks the repo out with CRLF line ends.
  const html = readFileSync(join(dirname(CLI), "dash.html"), "utf8").replace(/\r\n/g, "\n");
  const body = /function openSession\(\) \{\n([\s\S]*?)\n {4}\}\n/.exec(html)?.[1] ?? "";
  assert.ok(body.includes("#k="), "openSession found");
  const cleared = body.indexOf("history.replaceState(");
  const sent = body.indexOf("fetch(");
  assert.ok(cleared >= 0 && sent > cleared, "replaceState runs before the first fetch");
  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  assert.ok(script.length > 0, "the page script found");
  assert.doesNotMatch(body, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  for (const line of script.split("\n")) {
    if (!/writeToken|keepToken|launch\[1\]|"\/api\/session/.test(line)) continue;
    assert.doesNotMatch(line, /localStorage|sessionStorage|indexedDB|document\.cookie/, line);
  }
  assert.doesNotMatch(script, /console\.\w+\([^)]*(writeToken|launch|token|code)/i);
});

test("a write with the right token but no session cookie is refused, browser headers or not", async (t) => {
  const d = await start(t);
  const json = { "content-type": "application/json", "x-forge-token": d.token };
  const body = JSON.stringify({ id: d.claim.id.slice(0, 8) });
  for (const path of ["/api/ratify", "/api/retract", "/api/plans/decision", "/api/harness/runs"])
    for (const extra of [{}, { origin: d.base, "sec-fetch-site": "same-origin" }]) {
      const res = await raw(d.port, { method: "POST", path, headers: { ...json, ...extra }, body });
      assert.equal(res.status, 403, `${path} ${JSON.stringify(extra)}: ${res.body}`);
    }
  const ws = await raw(d.port, {
    method: "POST",
    path: "/api/ws/sessions",
    headers: json,
    body: JSON.stringify({ agent: "claude", mode: "ask", prompt: "hi" }),
  });
  assert.equal(ws.status, 403, ws.body);
  // A cookie that no exchange issued is no better than none.
  const forged = await raw(d.port, {
    method: "POST",
    path: "/api/ratify",
    headers: { ...json, cookie: `${sessionCookieName(d.port)}=${"A".repeat(43)}` },
    body,
  });
  assert.equal(forged.status, 403);
  assert.ok(!loadClaims(repoLedger(d.root)).some((c) => c.kind === "decision"), "nothing written");
});

test("the workspace reads need the session cookie as well as the token", async (t) => {
  const d = await start(t, { workspace: { detect: async () => [] } });
  const token = { "x-forge-token": d.token };
  for (const path of [
    "/api/ws/sessions",
    "/api/ws/agents",
    "/api/ws/sessions/0b6c8f2e-1111-4a2b-8c3d-00000000ffff",
    "/api/ws/sessions/0b6c8f2e-1111-4a2b-8c3d-00000000ffff/events",
  ])
    assert.equal((await raw(d.port, { path, headers: token })).status, 403, path);
  const res = await exchange(d.base, launchCode(d.link()));
  const cookie = String(res.headers.get("set-cookie")).split(";")[0];
  const ok = await raw(d.port, { path: "/api/ws/sessions", headers: { ...token, cookie } });
  assert.equal(ok.status, 200, ok.body);
  assert.deepEqual(JSON.parse(ok.body), { sessions: [] });
  assert.equal(
    (await raw(d.port, { path: "/api/ws/sessions", headers: { cookie } })).status,
    403,
    "the cookie alone is not enough either",
  );
});

test("exchange: the right code gives the cookie and the token, once", async (t) => {
  const d = await start(t);
  const first = launchCode(d.link());
  assert.match(first, /^[A-Za-z0-9_-]{43}$/, "32 random bytes, base64url");
  assert.equal(
    d.link(),
    `http://127.0.0.1:${d.port}/#k=${first}`,
    "the code rides in the fragment",
  );
  const res = await exchange(d.base, first, { origin: d.base });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { token: d.token });
  const cookie = String(res.headers.get("set-cookie"));
  const name = sessionCookieName(d.port);
  assert.match(cookie, new RegExp(`^${name}=[A-Za-z0-9_-]{43}; `));
  for (const attr of ["HttpOnly", "SameSite=Strict", "Path=/"])
    assert.ok(cookie.split("; ").includes(attr), `${attr} in ${cookie}`);
  assert.doesNotMatch(
    cookie,
    /Secure|Domain|Max-Age|Expires/i,
    "a browser-session cookie on loopback http",
  );

  // Used once: the same code is refused, with no detail, and a fresh one replaces it.
  const again = await exchange(d.base, first);
  assert.equal(again.status, 403);
  assert.deepEqual(await again.json(), { error: "refused" });
  assert.equal(again.headers.get("set-cookie"), null);
  const next = launchCode(d.link());
  assert.ok(next && next !== first, "a fresh code after each exchange");
  assert.equal((await exchange(d.base, next)).status, 200, "the fresh code works");

  // Wrong, empty, malformed or foreign: the same refusal.
  for (const bad of ["A".repeat(43), "", 7, null, "x".repeat(5000)])
    assert.equal((await exchange(d.base, bad)).status, 403, String(bad).slice(0, 20));
  const foreign = await exchange(d.base, launchCode(d.link()), { origin: "http://127.0.0.1:1" });
  assert.equal(foreign.status, 403, "a page on another origin cannot exchange a code");
  assert.equal(
    (await exchange(d.base, launchCode(d.link()))).status,
    200,
    "a refusal spends nothing",
  );
  // GET is not the exchange: like any /api/ path it needs a session, and with one it is 404.
  const get = await fetch(`${d.base}${SESSION_PATH}`, {
    headers: { cookie: cookie.split(";")[0] },
  });
  assert.equal(get.status, 404, "the exchange is POST only");
});

test("exchange: a code is refused once LAUNCH_CODE_TTL_MS has passed", async (t) => {
  let now = 1_000_000;
  const d = await start(t, { now: () => now });
  const code = launchCode(d.link());
  now += LAUNCH_CODE_TTL_MS;
  assert.equal((await exchange(d.base, code)).status, 403, "expired");
  assert.ok(LAUNCH_CODE_TTL_MS >= 60_000 && LAUNCH_CODE_TTL_MS <= 30 * 60_000, "short, hand-set");
});

test("with the cookie and the token, writes work as before", async (t) => {
  process.env.FORGE_AUTHOR = "session-tester";
  t.after(() => {
    delete process.env.FORGE_AUTHOR;
  });
  const d = await start(t);
  const res = await exchange(d.base, launchCode(d.link()));
  const { token } = await res.json();
  const cookie = String(res.headers.get("set-cookie")).split(";")[0];
  const ok = await raw(d.port, {
    method: "POST",
    path: "/api/ratify",
    headers: { "content-type": "application/json", "x-forge-token": token, cookie },
    body: JSON.stringify({ id: d.claim.id.slice(0, 8) }),
  });
  assert.equal(ok.status, 200, ok.body);
  const decision = loadClaims(repoLedger(d.root)).find((c) => c.kind === "decision");
  assert.equal(decision?.provenance.author, "session-tester");
});

test("launch file: 0600 in a 0700 folder under umask 022, rewritten after an exchange", async (t) => {
  if (!POSIX) return t.skip("POSIX modes");
  const old = process.umask(0o022);
  t.after(() => process.umask(old));
  const dir = dirname(launchFile(1));
  rmSync(dir, { recursive: true, force: true });
  const d = await start(t);
  const file = launchFile(d.port);
  assert.equal(dirname(file), dir);
  assert.ok(!file.startsWith(HOME), "never under FORGE_HOME");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.link, d.link());
  assert.equal(saved.port, d.port);
  await exchange(d.base, launchCode(d.link()));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).link, d.link(), "the fresh code is saved");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  d.server.close();
  assert.equal(existsSync(file), false, "a stopped dashboard leaves no link behind");
});

test("launch file: an exchange still in flight when the server stops leaves no link behind", async (t) => {
  const d = await start(t);
  const file = launchFile(d.port);
  const code = launchCode(d.link());
  const answered = new Promise((resolve) => {
    const r = request(
      {
        host: "127.0.0.1",
        port: d.port,
        method: "POST",
        path: SESSION_PATH,
        headers: { host: `127.0.0.1:${d.port}`, "content-type": "application/json" },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    r.on("error", () => resolve(-1));
    r.write('{"code":"');
    // The body ends only after close() has begun: the exchange finishes on a stopping server.
    setTimeout(() => {
      d.server.close();
      r.end(`${code}"}`);
    }, 50);
  });
  await answered;
  // Neither under its own port nor under the one it was asked for (0): a stopped server has none.
  for (const left of [file, launchFile(0)])
    assert.equal(existsSync(left), false, `no link is saved for a stopped dashboard: ${left}`);
});

test("launch codes rotate every half of their life; a printed link keeps working", async (t) => {
  const now = 5_000_000; // a still clock: only the rotation timer (real time) moves
  const d = await start(t, { now: () => now, launchTtlMs: 400 });
  const printed = d.link();
  const deadline = Date.now() + 5000;
  while (d.link() === printed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  assert.notEqual(d.link(), printed, "a new code is minted on the timer");
  assert.equal(JSON.parse(readFileSync(launchFile(d.port), "utf8")).link, d.link(), "saved");
  assert.equal(
    (await exchange(d.base, launchCode(printed))).status,
    200,
    "the link printed at start is still valid within its life",
  );
});

test("launch file: a wider folder is tightened; a symlinked folder or file is refused", async (t) => {
  if (!POSIX) return t.skip("POSIX modes and symlinks");
  const dir = dirname(launchFile(1));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  const wide = await start(t);
  assert.equal(statSync(dir).mode & 0o777, 0o700, "tightened");
  assert.ok(existsSync(launchFile(wide.port)));
  wide.server.close();

  // The folder is a symlink: nothing is written through it, the server still runs and says so.
  const elsewhere = mkdtempSync(join(tmpdir(), "forge-dash-elsewhere-"));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  rmSync(dir, { recursive: true, force: true });
  symlinkSync(elsewhere, dir, "dir");
  const warnings = [];
  const linked = await start(t, { warn: (m) => warnings.push(m) });
  assert.equal(lstatSync(dir).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(elsewhere), [], "nothing landed in the target");
  assert.match(warnings.join("\n"), /launch file/);
  assert.equal(
    (await exchange(linked.base, launchCode(linked.link()))).status,
    200,
    "still usable",
  );
  linked.server.close();
  rmSync(dir, { force: true });

  // The file is a symlink: refused, never written through.
  const probe = createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", () => r(undefined)));
  const port = /** @type {any} */ (probe.address()).port;
  await new Promise((r) => probe.close(r));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(elsewhere, "target.json");
  symlinkSync(target, launchFile(port));
  const fileWarnings = [];
  await start(t, { port, warn: (m) => fileWarnings.push(m) });
  assert.equal(existsSync(target), false, "nothing written through the symlink");
  assert.match(fileWarnings.join("\n"), /launch file/);
});

/** Is `path` inside `folder`? */
const inside = (folder, path) => {
  const rel = relative(folder, path);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/");
};

/** Set (or, with undefined, remove) XDG_RUNTIME_DIR for this test only. */
function runtimeDir(t, value) {
  const was = process.env.XDG_RUNTIME_DIR;
  if (value === undefined) delete process.env.XDG_RUNTIME_DIR;
  else process.env.XDG_RUNTIME_DIR = value;
  t.after(() => {
    if (was === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = was;
  });
}

test("launch folder: per-user, never under FORGE_HOME", async (t) => {
  runtimeDir(t, undefined);
  const d = await start(t);
  const file = launchFile(d.port);
  assert.ok(!inside(HOME, file), `${file} is not under FORGE_HOME (${HOME})`);
  assert.ok(inside(homedir(), file), `${file} is under this user's home`);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).link, d.link());
  if (POSIX)
    assert.equal(
      file,
      join(homedir(), ".local", "state", "forgekit", "dash", `launch-${d.port}.json`),
    );
});

test("launch folder: XDG_RUNTIME_DIR when it is ours and 0700, skipped otherwise", async (t) => {
  if (!POSIX) return t.skip("XDG_RUNTIME_DIR is POSIX");
  const fallback = join(homedir(), ".local", "state", "forgekit", "dash");
  const run = mkdtempSync(join(tmpdir(), "forge-dash-run-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  chmodSync(run, 0o700);
  runtimeDir(t, run);
  assert.equal(dirname(launchFile(1)), join(run, "forgekit-dash"), "ours and 0700: used");
  const d = await start(t);
  const file = launchFile(d.port);
  assert.ok(inside(run, file));
  assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const out = cli(["dash", "--url", "--port", String(d.port)]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), d.link(), "--url reads from the same place");

  chmodSync(run, 0o755);
  assert.equal(dirname(launchFile(1)), fallback, "not 0700: skipped");
  chmodSync(run, 0o700);
  const linked = `${run}-link`;
  symlinkSync(run, linked, "dir");
  t.after(() => rmSync(linked, { force: true }));
  runtimeDir(t, linked);
  assert.equal(dirname(launchFile(1)), fallback, "a symlink: skipped");
  runtimeDir(t, "relative/run");
  assert.equal(dirname(launchFile(1)), fallback, "not absolute: skipped");
  runtimeDir(t, join(run, "missing"));
  assert.equal(dirname(launchFile(1)), fallback, "missing: skipped");
  // A 0700 folder another account owns (root's home, when this test does not run as root).
  const theirs = ["/root", "/var/root"].find((p) => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    return st?.isDirectory() && (st.mode & 0o777) === 0o700 && st.uid !== process.getuid?.();
  });
  if (!theirs) t.diagnostic("no 0700 folder owned by another account here: ownership case not run");
  else {
    runtimeDir(t, theirs);
    assert.equal(dirname(launchFile(1)), fallback, "not ours: skipped");
  }
});

test("forge dash --url prints a fresh link from the private launch file", async (t) => {
  const d = await start(t);
  const out = cli(["dash", "--url", "--port", String(d.port)]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), d.link());
  const json = cli(["dash", "--url", "--port", String(d.port), "--json"]);
  assert.equal(json.status, 0, json.stderr);
  const body = JSON.parse(json.stdout);
  assert.equal(body.link, d.link());
  assert.equal(body.port, d.port);
  assert.ok(body.expiresAt > Date.now());

  assert.equal((await exchange(d.base, launchCode(out.stdout.trim()))).status, 200);
  const after = cli(["dash", "--url", "--port", String(d.port)]).stdout.trim();
  assert.notEqual(after, out.stdout.trim(), "the used link is replaced");
  assert.equal((await exchange(d.base, launchCode(after))).status, 200, "the new one works");

  const none = cli(["dash", "--url", "--port", "1"]);
  assert.equal(none.status, 1);
  assert.equal(none.stdout, "");
  assert.match(none.stderr, /no dashboard/i);

  if (POSIX) {
    const real = join(dirname(launchFile(d.port)), "real.json");
    writeFileSync(real, readFileSync(launchFile(d.port)), { mode: 0o600 });
    rmSync(launchFile(d.port));
    symlinkSync(real, launchFile(d.port));
    const viaLink = cli(["dash", "--url", "--port", String(d.port)]);
    assert.equal(viaLink.status, 1, "a symlink at the launch file is not followed");
    assert.match(viaLink.stderr, /private/);
    rmSync(launchFile(d.port));
    writeFileSync(launchFile(d.port), readFileSync(real), { mode: 0o600 });
    rmSync(real);
    chmodSync(launchFile(d.port), 0o644);
    const loose = cli(["dash", "--url", "--port", String(d.port)]);
    assert.equal(loose.status, 1, "a launch file others can read is not trusted");
    assert.equal(loose.stdout, "");
    assert.match(loose.stderr, /private/);
  }
});

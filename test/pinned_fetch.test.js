// The DNS-pinned fetch (2026-11-30 review): one resolution per request, a refused answer opens
// no connection, the connection uses only the checked answer, and the original name stays the
// Host header and the TLS server name. Offline: resolvers are scripted, servers listen on
// 127.0.0.1, and a recording transport stands in wherever a public address would be dialled.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import {
  ADDRESS_REFUSED,
  createPinnedFetch,
  MAX_REDIRECTS,
  noProxyMatches,
  PROXY_UNSUPPORTED,
  proxyVariablesFor,
} from "../src/pinned_fetch.js";

// Hermetic: a proxy exported in the developer's shell would make every default-env case refuse.
for (const k of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "NODE_USE_ENV_PROXY"])
  delete process.env[k];

// ── helpers ─────────────────────────────────────────────────────────────────────────────

/** An HTTP server on 127.0.0.1 that logs every request it receives. */
async function localServer(handler = (_req, res) => res.end("ok")) {
  const log = [];
  const server = createServer((req, res) => {
    log.push({ url: req.url, method: req.method, headers: req.headers });
    handler(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    port,
    log,
    close: () => {
      server.closeAllConnections();
      return new Promise((done) => server.close(() => done(undefined)));
    },
  };
}

/** A resolver that gives `answers[n]` on its n-th call (the last one after that). */
function scripted(...answers) {
  const calls = [];
  const resolve = async (host) => {
    calls.push(host);
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    return typeof a === "function" ? a(host) : a;
  };
  return Object.assign(resolve, { calls });
}

/** Ask a transport option's `lookup` the way net does. */
const ask = (options, opts) =>
  new Promise((resolve, reject) =>
    options.lookup(options.hostname, opts, (err, address, family) =>
      err ? reject(err) : resolve(opts.all ? address : { address, family }),
    ),
  );

/** A node:http-like response with no socket behind it. */
function fakeMessage({ status = 200, headers = {}, body = "" }) {
  const res = new PassThrough();
  Object.assign(res, {
    statusCode: status,
    statusMessage: "OK",
    rawHeaders: Object.entries(headers).flat(),
  });
  res.end(body);
  return res;
}

/**
 * A transport that records each request's options and answers with `reply(options)` without
 * opening a socket. `reply` may be async (to probe the lookup first).
 */
function recorder(reply = () => ({ status: 200, body: "ok" })) {
  const seen = [];
  const transport = (options, onResponse) => {
    seen.push(options);
    const req = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy(err) {
        req.destroyed = true;
        if (err) req.emit("error", err);
      },
      end() {
        Promise.resolve(reply(options)).then(
          (r) => !req.destroyed && onResponse(fakeMessage(r)),
          (err) => req.emit("error", err),
        );
      },
    });
    return req;
  };
  return Object.assign(transport, { seen });
}

/** fetch()'s network error: TypeError "fetch failed" with the system error as its cause. */
const fetchFailed = (code) => (err) => {
  assert.ok(err instanceof TypeError, String(err));
  assert.equal(err.message, "fetch failed");
  assert.equal(err.cause?.code, code);
  return true;
};

const PUBLIC = [{ address: "203.0.113.5", family: 4 }];
const LOOPBACK = [{ address: "127.0.0.1", family: 4 }];

// ── FR-003 / FR-004: one resolution, pinned connection ──────────────────────────────────

test("a rebinding resolver is asked once, and every connection attempt gets the first answer", async () => {
  const local = await localServer();
  try {
    const resolve = scripted(PUBLIC, LOOPBACK);
    const probes = [];
    const transport = recorder(async (options) => {
      probes.push(await ask(options, { all: true }));
      probes.push(await ask(options, {}));
      probes.push(await ask(options, { family: 4 }));
      await assert.rejects(ask(options, { family: 6 }), { code: "ENOTFOUND" });
      await assert.rejects(
        new Promise((res, rej) =>
          options.lookup("other.test", {}, (err, a) => (err ? rej(err) : res(a))),
        ),
        { code: "ENOTFOUND" },
        "the lookup answers for the checked name only",
      );
      return { status: 200, body: "public page" };
    });
    const pf = createPinnedFetch({ resolve, transport });
    const res = await pf(`http://rebind.test:${local.port}/`);
    assert.equal(await res.text(), "public page");
    assert.deepEqual(resolve.calls, ["rebind.test"], "resolved once");
    assert.deepEqual(probes, [
      [{ address: "203.0.113.5", family: 4 }],
      { address: "203.0.113.5", family: 4 },
      { address: "203.0.113.5", family: 4 },
    ]);
    assert.equal(local.log.length, 0, "the local server was never reached");
  } finally {
    local.close();
  }
});

test("real sockets: the connection goes to the checked answer and each request checks its own", async () => {
  const local = await localServer();
  try {
    // Test policy: only 127.0.0.1 counts as public, so a real socket can be used offline.
    const resolve = scripted([{ address: "127.0.0.1" }], [{ address: "10.0.0.9" }]);
    const pf = createPinnedFetch({ resolve, refuse: (ip) => ip !== "127.0.0.1" });
    const res = await pf(`http://rebind.test:${local.port}/page?q=1`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ok");
    assert.equal(resolve.calls.length, 1);
    assert.equal(local.log[0].headers.host, `rebind.test:${local.port}`);
    assert.equal(local.log[0].url, "/page?q=1");
    await assert.rejects(pf(`http://rebind.test:${local.port}/again`), { code: ADDRESS_REFUSED });
    assert.equal(local.log.length, 1, "the refused request opened no connection");
  } finally {
    local.close();
  }
});

test("private, mixed, malformed and empty answers are refused before any connection", async () => {
  const transport = recorder();
  const refused = async (answer, url = "http://evil.test/") => {
    const resolve = scripted(answer);
    await assert.rejects(createPinnedFetch({ resolve, transport })(url), (err) => {
      assert.equal(err.code, ADDRESS_REFUSED, String(err));
      return true;
    });
    return resolve.calls;
  };
  await refused(LOOPBACK);
  await refused([...PUBLIC, { address: "10.1.2.3", family: 4 }]);
  await refused([{ address: "169.254.169.254" }]);
  await refused([{ address: "::ffff:7f00:1" }]);
  await refused([{ address: "fd00::1" }]);
  for (const bad of [[{ address: "not-an-ip" }], [null], [{}], [{ address: 7 }], ["", "x"]])
    await refused(bad);
  // IP literals are judged as written, without DNS.
  for (const url of [
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest",
    "http://2130706433/",
  ])
    assert.deepEqual(await refused(PUBLIC, url), [], url);
  // No address at all, or a resolver failure, is a network error like fetch's.
  for (const answer of [[], null, undefined]) {
    const pf = createPinnedFetch({ resolve: scripted(answer), transport });
    await assert.rejects(pf("http://gone.test/"), fetchFailed("ENOTFOUND"));
  }
  const failing = async () => {
    throw Object.assign(new Error("getaddrinfo ENOTFOUND gone.test"), { code: "ENOTFOUND" });
  };
  await assert.rejects(
    createPinnedFetch({ resolve: failing, transport })("http://gone.test/"),
    fetchFailed("ENOTFOUND"),
  );
  assert.equal(transport.seen.length, 0, "no request was sent");
});

// ── FR-005: Host header, SNI, certificate checks ────────────────────────────────────────

test("the original name is the Host header and the TLS server name; certificates stay checked", async () => {
  const transport = recorder();
  const pf = createPinnedFetch({ resolve: scripted(PUBLIC), transport });
  await pf("https://secure.test/a?b=1");
  await pf("https://secure.test:8443/x");
  await pf("https://203.0.113.9/");
  await pf("http://plain.test/");
  await pf("https://[2001:db8::1]:8443/");
  const [a, b, c, d, e] = transport.seen;
  assert.equal(a.protocol, "https:");
  assert.equal(a.hostname, "secure.test");
  assert.equal(a.servername, "secure.test");
  assert.equal(a.headers.host, "secure.test");
  assert.equal(a.port, 443);
  assert.equal(a.path, "/a?b=1");
  assert.equal(a.agent, false, "no pooled socket from another caller");
  for (const o of transport.seen) {
    assert.notEqual(o.rejectUnauthorized, false);
    assert.equal(o.checkServerIdentity, undefined);
  }
  assert.equal(b.headers.host, "secure.test:8443");
  assert.equal(b.port, 8443);
  assert.equal(c.servername, undefined, "RFC 6066: no IP literal in SNI");
  assert.equal(c.headers.host, "203.0.113.9");
  assert.equal(d.servername, undefined);
  assert.equal(d.port, 80);
  assert.equal(e.hostname, "2001:db8::1");
  assert.equal(e.headers.host, "[2001:db8::1]:8443");
  assert.equal(e.servername, undefined);
});

test("real socket: the TLS ClientHello names the original host, sent to the checked address", async () => {
  let hello = null;
  const server = createTcpServer((sock) => {
    sock.once("data", (chunk) => {
      hello = chunk;
      sock.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    const pf = createPinnedFetch({ resolve: scripted(LOOPBACK), refuse: () => false });
    await assert.rejects(pf(`https://secure.test:${port}/`), { message: "fetch failed" });
    assert.ok(hello, "the connection reached the checked address");
    assert.equal(hello[0], 0x16, "a TLS handshake record");
    assert.ok(hello.includes("secure.test"), "SNI carries the original name");
  } finally {
    server.close();
  }
});

// ── FR-006: redirects ───────────────────────────────────────────────────────────────────

test("redirects: every hop is checked again; a redirect to a private address is refused", async () => {
  const routes = {
    "public.test/": { status: 302, headers: { location: "http://internal.test/admin" } },
    "public.test/meta": { status: 301, headers: { location: "http://169.254.169.254/latest" } },
    "public.test/file": { status: 302, headers: { location: "file:///etc/passwd" } },
    "public.test/go": { status: 307, headers: { location: "https://other.test/end" } },
    "public.test/same": { status: 308, headers: { location: "/end" } },
    "public.test/end": { status: 200, body: "same origin" },
    "other.test/end": { status: 200, body: "done" },
  };
  const at = (o) => `${o.hostname}${o.path}`;
  const resolve = scripted((host) =>
    host === "internal.test" ? [{ address: "10.0.0.5" }] : [{ address: "203.0.113.7" }],
  );
  const transport = recorder((o) => routes[at(o)] ?? { status: 404 });
  const pf = createPinnedFetch({ resolve, transport });

  await assert.rejects(pf("http://public.test/"), { code: ADDRESS_REFUSED });
  assert.deepEqual(resolve.calls, ["public.test", "internal.test"]);
  assert.deepEqual(transport.seen.map(at), ["public.test/"], "the private hop was not requested");

  await assert.rejects(pf("http://public.test/meta"), { code: ADDRESS_REFUSED });
  await assert.rejects(pf("http://public.test/file"), TypeError);

  const manual = await pf("http://public.test/", { redirect: "manual" });
  assert.equal(manual.status, 302);
  assert.equal(manual.headers.get("location"), "http://internal.test/admin");
  await assert.rejects(pf("http://public.test/", { redirect: "error" }), /redirect/);

  transport.seen.length = 0;
  const secret = {
    authorization: "Bearer T",
    cookie: "c=1",
    "proxy-authorization": "P",
    "x-keep": "1",
  };
  const moved = await pf("http://public.test/go", { headers: secret });
  assert.equal(await moved.text(), "done");
  assert.equal(moved.url, "https://other.test/end");
  const [first, second] = transport.seen;
  assert.equal(first.headers.authorization, "Bearer T");
  assert.equal(second.hostname, "other.test");
  assert.equal(second.servername, "other.test");
  for (const h of ["authorization", "cookie", "proxy-authorization"])
    assert.equal(second.headers[h], undefined, `${h} dropped on a cross-origin hop`);
  assert.equal(second.headers["x-keep"], "1");

  transport.seen.length = 0;
  const same = await pf("http://public.test/same", { headers: secret });
  assert.equal(await same.text(), "same origin");
  assert.equal(transport.seen[1].headers.authorization, "Bearer T", "kept on the same origin");
});

test(`redirects: at most ${MAX_REDIRECTS} hops are followed`, async () => {
  const transport = recorder((o) => {
    const n = Number(o.path.slice(1));
    return { status: 302, headers: { location: `/${n + 1}` } };
  });
  const pf = createPinnedFetch({ resolve: scripted(PUBLIC), transport });
  await assert.rejects(
    pf("http://loop.test/0"),
    new RegExp(`more than ${MAX_REDIRECTS} redirects`),
  );
  assert.equal(transport.seen.length, MAX_REDIRECTS + 1);
});

// ── FR-007: behaves like fetch for the callers ──────────────────────────────────────────

test("responses: status, headers, decoded bodies, empty bodies and default request headers", async () => {
  const page = "<p>hello, pinned world</p>".repeat(2000);
  const local = await localServer((req, res) => {
    const coding = { "/gz": "gzip", "/df": "deflate", "/br": "br", "/odd": "zstd" }[req.url];
    if (req.url === "/none") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/missing") {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("no");
      return;
    }
    const body = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync }[coding]?.(page);
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(coding ? { "content-encoding": coding } : {}),
    });
    res.end(body ?? (coding ? "raw" : page));
  });
  try {
    const pf = createPinnedFetch({ resolve: scripted(LOOPBACK), refuse: () => false });
    const url = (p) => `http://site.test:${local.port}${p}`;
    const plain = await pf(url("/"));
    assert.equal(plain.status, 200);
    assert.equal(plain.statusText, "OK");
    assert.equal(plain.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(plain.url, url("/"));
    assert.equal(await plain.text(), page);
    for (const p of ["/gz", "/df", "/br"]) assert.equal(await (await pf(url(p))).text(), page, p);
    assert.equal(await (await pf(url("/odd"))).text(), "raw", "an unknown coding passes as is");
    const missing = await pf(url("/missing"));
    assert.equal(missing.status, 404);
    assert.equal(await missing.text(), "no");
    assert.equal((await pf(url("/none"))).body, null);
    const head = await pf(url("/"), { method: "HEAD" });
    assert.equal(head.body, null);
    assert.equal(head.status, 200);
    const sent = local.log[0].headers;
    assert.equal(sent.accept, "*/*");
    assert.equal(sent["user-agent"], "node");
    assert.equal(sent["accept-encoding"], "gzip, deflate");
    await pf(url("/"), { headers: { "user-agent": "pinned-test", accept: "text/html" } });
    const custom = local.log.at(-1).headers;
    assert.equal(custom["user-agent"], "pinned-test");
    assert.equal(custom.accept, "text/html");
  } finally {
    local.close();
  }
});

test("abort, network errors and refused inputs", async () => {
  const transport = recorder();
  const resolve = scripted(PUBLIC);
  const pf = createPinnedFetch({ resolve, transport });
  const reason = new DOMException("stop", "AbortError");
  await assert.rejects(pf("http://a.test/", { signal: AbortSignal.abort(reason) }), reason);
  // A resolver that never answers still ends when the signal fires. A plain (ref'd) timer, not
  // AbortSignal.timeout(): that timer is unref'd, and a bare pending promise holds no handle, so
  // the event loop could empty before it fired.
  const stuck = createPinnedFetch({ resolve: () => new Promise(() => {}), transport });
  const expiry = new AbortController();
  const timer = setTimeout(() => expiry.abort(new DOMException("late", "TimeoutError")), 50);
  const t0 = Date.now();
  await assert.rejects(stuck("http://a.test/", { signal: expiry.signal }), {
    name: "TimeoutError",
  });
  clearTimeout(timer);
  assert.ok(Date.now() - t0 < 5000);
  for (const [url, init] of [
    ["http://a.test/", { method: "POST" }],
    ["http://a.test/", { body: "x" }],
    ["http://a.test/", { redirect: "sideways" }],
    ["ftp://a.test/", {}],
    ["http://user:pw@a.test/", {}],
    ["not a url", {}],
  ])
    await assert.rejects(pf(url, init), TypeError, `${url} ${JSON.stringify(init)}`);
  assert.equal(transport.seen.length, 0);

  // A body that stalls after the headers errors when the signal fires.
  const slow = await localServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("first");
  });
  try {
    const real = createPinnedFetch({ resolve: scripted(LOOPBACK), refuse: () => false });
    const controller = new AbortController();
    const res = await real(`http://slow.test:${slow.port}/`, { signal: controller.signal });
    const reader = /** @type {ReadableStream} */ (res.body).getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "first");
    controller.abort(reason);
    await assert.rejects(reader.read());
  } finally {
    slow.close();
  }

  // Nothing listening: fetch's error shape, with the system error as the cause.
  const gone = await localServer();
  await gone.close();
  const real = createPinnedFetch({ resolve: scripted(LOOPBACK), refuse: () => false });
  await assert.rejects(real(`http://gone.test:${gone.port}/`), fetchFailed("ECONNREFUSED"));
});

// ── proxies: pinning cannot apply through one, so a proxied request is refused ──────────

const SECRET_PROXY = "http://user:s3cret-pw@proxy.corp.example:3128";

test("a configured proxy refuses the request with a typed error that names variables, never values", async () => {
  const cases = [
    [{ HTTPS_PROXY: SECRET_PROXY }, "https://site.test/", ["HTTPS_PROXY"]],
    [{ https_proxy: SECRET_PROXY }, "https://site.test/", ["https_proxy"]],
    [{ HTTP_PROXY: SECRET_PROXY }, "http://site.test/", ["HTTP_PROXY"]],
    [{ http_proxy: SECRET_PROXY }, "http://site.test/", ["http_proxy"]],
    [{ NODE_USE_ENV_PROXY: "1" }, "http://site.test/", ["NODE_USE_ENV_PROXY"]],
    [
      { HTTPS_PROXY: SECRET_PROXY, NODE_USE_ENV_PROXY: "1" },
      "https://site.test/",
      ["HTTPS_PROXY", "NODE_USE_ENV_PROXY"],
    ],
    // The proxy for another scheme still sees nothing of a request it would not carry...
    [{ HTTP_PROXY: SECRET_PROXY }, "https://site.test/", []],
    [{ HTTPS_PROXY: SECRET_PROXY }, "http://site.test/", []],
    // ...and an empty or switched-off variable is no proxy.
    [{ HTTPS_PROXY: "  ", NODE_USE_ENV_PROXY: "0" }, "https://site.test/", []],
    [{ NODE_USE_ENV_PROXY: "false" }, "https://site.test/", []],
  ];
  for (const [env, url, names] of cases) {
    assert.deepEqual(proxyVariablesFor(new URL(url), env), names, `${JSON.stringify(env)} ${url}`);
    const resolve = scripted(PUBLIC);
    const transport = recorder();
    const pf = createPinnedFetch({ resolve, transport, env });
    if (!names.length) {
      assert.equal((await pf(url)).status, 200, "no proxy: unchanged");
      continue;
    }
    await assert.rejects(pf(url), (err) => {
      assert.ok(err instanceof TypeError);
      assert.equal(err.code, PROXY_UNSUPPORTED);
      assert.deepEqual(err.variables, names);
      for (const n of names) assert.ok(err.message.includes(n), err.message);
      assert.match(err.message, /DNS pinning cannot apply through a proxy/);
      assert.match(err.message, /Unset .* for this command, or add site\.test to NO_PROXY/);
      assert.ok(!err.message.includes("s3cret"), "a proxy URL can carry credentials");
      assert.ok(!err.message.includes("proxy.corp.example"), "values are never printed");
      return true;
    });
    assert.deepEqual(resolve.calls, [], "refused before any DNS lookup");
    assert.equal(transport.seen.length, 0, "refused before any connection");
  }
});

test("NO_PROXY: the host listed, a parent domain, `*` or a matching port proceeds pinned", async () => {
  const bypass = [
    ["*", "https://site.test/"],
    ["site.test", "https://site.test/"],
    ["site.test", "https://www.site.test/"],
    [".site.test", "https://a.b.site.test/"],
    ["*.site.test", "https://a.site.test/"],
    ["other.test, SITE.TEST ", "https://site.test/"],
    ["site.test:8443", "https://site.test:8443/"],
    ["site.test:443", "https://site.test/"],
    ["203.0.113.9", "http://203.0.113.9/"],
    ["2001:db8::1", "http://[2001:db8::1]/"],
    ["[2001:db8::1]:8080", "http://[2001:db8::1]:8080/"],
  ];
  const direct = [
    ["", "https://site.test/"],
    ["other.test", "https://site.test/"],
    ["te.test", "https://site.test/"],
    ["site.test", "https://site.test.evil/"],
    ["site.test:8443", "https://site.test/"],
    ["203.0.113.0/24", "http://203.0.113.9/"],
    ["113.9", "http://203.0.113.9/"],
    [",,", "https://site.test/"],
    ["__proto__,constructor", "https://site.test/"],
  ];
  for (const [list, url] of bypass)
    assert.equal(noProxyMatches(new URL(url), list), true, `${list} ${url}`);
  for (const [list, url] of direct)
    assert.equal(noProxyMatches(new URL(url), list), false, `${list} ${url}`);
  // A long hostile list still answers quickly (linear in its length).
  const long = `${"x.".repeat(50_000)}test,`.repeat(4);
  const t0 = Date.now();
  assert.equal(noProxyMatches(new URL("https://site.test/"), long), false);
  assert.ok(Date.now() - t0 < 2000);

  // Through the fetch: a bypassed host goes direct and is still pinned to the checked answer.
  for (const env of [
    { HTTPS_PROXY: SECRET_PROXY, NO_PROXY: "site.test" },
    { HTTPS_PROXY: SECRET_PROXY, no_proxy: "*" },
    { https_proxy: SECRET_PROXY, NODE_USE_ENV_PROXY: "1", NO_PROXY: ".test" },
  ]) {
    const resolve = scripted(PUBLIC, LOOPBACK);
    const probes = [];
    const transport = recorder(async (options) => {
      probes.push(await ask(options, { all: true }));
      return { status: 200, body: "direct" };
    });
    const pf = createPinnedFetch({ resolve, transport, env });
    assert.equal(await (await pf("https://site.test/")).text(), "direct", JSON.stringify(env));
    assert.deepEqual(probes, [[{ address: "203.0.113.5", family: 4 }]]);
    assert.equal(resolve.calls.length, 1);
  }
  // no_proxy wins over NO_PROXY when both are set (Node's rule).
  const both = { HTTPS_PROXY: SECRET_PROXY, no_proxy: "other.test", NO_PROXY: "site.test" };
  assert.deepEqual(proxyVariablesFor(new URL("https://site.test/"), both), ["HTTPS_PROXY"]);
});

test("every redirect hop is judged against the proxy settings again", async () => {
  const transport = recorder((o) =>
    o.hostname === "inside.test"
      ? { status: 302, headers: { location: "https://outside.test/" } }
      : { status: 200, body: "never" },
  );
  const env = { HTTPS_PROXY: SECRET_PROXY, NO_PROXY: "inside.test" };
  const pf = createPinnedFetch({ resolve: scripted(PUBLIC), transport, env });
  await assert.rejects(pf("https://inside.test/"), { code: PROXY_UNSUPPORTED });
  assert.deepEqual(
    transport.seen.map((o) => o.hostname),
    ["inside.test"],
    "the hop outside NO_PROXY was refused before it was requested",
  );
});

// Email deliverability audit: offline, against a fake resolver and a fake fetch. Every check
// fires on a record that breaks it and stays quiet on one that does not.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import test from "node:test";
import {
  MAX_ECHO_CHARS,
  MAX_RECORD_CHARS,
  MAX_SPF_QUERIES,
  mailAudit,
  parseDkimKey,
  parseDmarc,
  parseMtaSts,
  parseMtaStsPolicy,
  parseSpf,
  parseTlsRpt,
} from "../src/mail_audit.js";

// Hermetic: a proxy exported in the developer's shell would make the default policy fetch refuse.
for (const k of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "NODE_USE_ENV_PROXY"])
  delete process.env[k];

// ── fakes ───────────────────────────────────────────────────────────────────

/** A DNS error as node:dns/promises throws it; the message must never reach a finding. */
const dnsError = (code) => Object.assign(new Error(`query failed SECRET-${code}`), { code });

/**
 * A resolver over `zone`, keyed "TYPE name". A value is the answer, an error code string, or a
 * function. A missing key answers ENODATA when the name has another type, else ENOTFOUND.
 */
function fakeResolver(zone) {
  const calls = [];
  const names = new Set(Object.keys(zone).map((k) => k.slice(k.indexOf(" ") + 1)));
  const answer = (type) => async (name) => {
    calls.push(`${type} ${name}`);
    const v = zone[`${type} ${name}`];
    if (v === undefined) throw dnsError(names.has(name) ? "ENODATA" : "ENOTFOUND");
    if (typeof v === "string") throw dnsError(v);
    if (typeof v === "function") return v();
    // TXT answers are written as strings and split into 255-character chunks, as DNS does.
    if (type === "TXT") return v.map((r) => (r.length ? r.match(/[\s\S]{1,255}/g) : [""]));
    return v;
  };
  return {
    calls,
    resolveTxt: answer("TXT"),
    resolveMx: answer("MX"),
    resolve4: answer("A"),
    resolve6: answer("AAAA"),
  };
}

const POLICY =
  "version: STSv1\nmode: enforce\nmx: mx1.example.com\nmx: *.example.com\nmax_age: 604800\n";

function fakeFetch(handler = () => text(POLICY)) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  f.calls = calls;
  return f;
}
const text = (body, status = 200, type = "text/plain") =>
  new Response(body, { status, headers: { "content-type": type } });

const rsaKey = (bits, type = "spki") =>
  generateKeyPairSync("rsa", { modulusLength: bits })
    .publicKey.export({ type, format: "der" })
    .toString("base64");
const KEY2048 = rsaKey(2048);
const KEY1024 = rsaKey(1024);
const KEY1024_PKCS1 = rsaKey(1024, "pkcs1");
const KEY512 = rsaKey(512);

/** A domain with everything set up well. */
const healthy = () => ({
  "MX example.com": [
    { exchange: "mx1.example.com", priority: 10 },
    { exchange: "mx2.example.com", priority: 20 },
  ],
  "TXT example.com": ["v=spf1 include:_spf.example.net -all", "site-verification=abc"],
  "TXT _spf.example.net": ["v=spf1 ip4:203.0.113.0/24 ip6:2001:db8::/32 -all"],
  "TXT sel1._domainkey.example.com": [`v=DKIM1; k=rsa; p=${KEY2048}`],
  "TXT _dmarc.example.com": ["v=DMARC1; p=reject; rua=mailto:dmarc@example.com"],
  "TXT _mta-sts.example.com": ["v=STSv1; id=20261130T000000"],
  "A mta-sts.example.com": ["203.0.113.10"],
  "TXT _smtp._tls.example.com": ["v=TLSRPTv1; rua=mailto:tls@example.com"],
});

const NOW = () => new Date("2026-11-30T00:00:00Z");

/** Run the audit on example.com with `changes` merged into the healthy zone. */
async function run(changes = {}, opts = {}) {
  const zone = { ...healthy(), ...changes };
  for (const [k, v] of Object.entries(zone)) if (v === null) delete zone[k];
  const resolver = fakeResolver(zone);
  const fetch = opts.fetch ?? fakeFetch();
  const r = await mailAudit({
    domain: "example.com",
    selectors: ["sel1"],
    resolver,
    fetch,
    now: NOW,
    ...opts,
  });
  return { ...r, resolver, fetch };
}

/** Findings of one check, optionally at one level. */
const of = (r, check, level) =>
  r.findings.filter((f) => f.check === check && (!level || f.level === level));
const has = (r, check, level, re) =>
  of(r, check, level).some((f) => re.test(f.message)) ||
  assert.fail(
    `no ${level} ${check} finding matching ${re}; got:\n${r.findings.map((f) => `  ${f.level} ${f.check}: ${f.message}`).join("\n")}`,
  );
const none = (r, check, levels = ["error", "warn"]) =>
  assert.deepEqual(
    of(r, check).filter((f) => levels.includes(f.level)),
    [],
    `${check} should have no ${levels.join("/")} finding`,
  );

// ── the healthy baseline ────────────────────────────────────────────────────

test("a well set-up domain gives no error or warning", async () => {
  const r = await run();
  assert.deepEqual(
    r.findings.filter((f) => f.level !== "info"),
    [],
    r.findings.map((f) => f.message).join("\n"),
  );
  assert.equal(r.domain, "example.com");
  assert.equal(r.summary.checkedAt, "2026-11-30T00:00:00.000Z");
  assert.deepEqual(r.summary.mx.hosts, ["mx1.example.com", "mx2.example.com"]);
  assert.equal(r.summary.spf.lookups, 1);
  assert.equal(r.summary.dkim[0].bits, 2048);
  assert.equal(r.summary.dmarc.p, "reject");
  assert.equal(r.summary.mtaSts.mode, "enforce");
  assert.equal(r.summary.tlsRpt.record, true);
  // The policy request is one GET to the documented URL, refusing redirects.
  assert.equal(r.fetch.calls.length, 1);
  assert.equal(r.fetch.calls[0].url, "https://mta-sts.example.com/.well-known/mta-sts.txt");
  assert.equal(r.fetch.calls[0].init.method, "GET");
  assert.equal(r.fetch.calls[0].init.redirect, "manual");
  assert.ok(r.fetch.calls[0].init.signal instanceof AbortSignal);
});

// ── FR-001 input ────────────────────────────────────────────────────────────

test("bad domains and selectors are refused before any query", async () => {
  const resolver = fakeResolver(healthy());
  const fetch = fakeFetch();
  const bad = [
    "",
    "https://example.com",
    "example.com/path",
    "example.com:25",
    "user@example.com",
    "192.0.2.1",
    "[2001:db8::1]",
    "2001:db8::1",
    "localhost",
    `${"a".repeat(64)}.com`,
    `${"a.".repeat(127)}com`,
    "exa mple.com",
    "-bad.com",
    "bad-.com",
    "ex_ample.com",
    "example..com",
    "1.2.3.4.5",
  ];
  for (const domain of bad)
    await assert.rejects(mailAudit({ domain, resolver, fetch }), /host name|domain/i, domain);
  for (const selectors of [["bad selector"], ["a..b"], [""], ["x/y"], Array(11).fill("s")])
    await assert.rejects(
      mailAudit({ domain: "example.com", selectors, resolver, fetch }),
      /selector/i,
      JSON.stringify(selectors).slice(0, 40),
    );
  await assert.rejects(mailAudit({ domain: 42, resolver, fetch }), /host name|domain/i);
  assert.deepEqual(resolver.calls, []);
  assert.deepEqual(fetch.calls, []);
});

test("a Unicode name, upper case and a trailing dot are normalised", async () => {
  const resolver = fakeResolver({ "MX xn--bcher-kva.example": "ENOTFOUND" });
  const r = await mailAudit({ domain: "Bücher.Example.", resolver, fetch: fakeFetch() });
  assert.equal(r.domain, "xn--bcher-kva.example");
  assert.deepEqual(resolver.calls, ["MX xn--bcher-kva.example"]);
});

// ── FR-002 MX ───────────────────────────────────────────────────────────────

test("a name that does not exist ends the audit after one query", async () => {
  const resolver = fakeResolver({});
  const fetch = fakeFetch();
  const r = await mailAudit({ domain: "nope.example", selectors: ["s"], resolver, fetch });
  assert.deepEqual(resolver.calls, ["MX nope.example"]);
  assert.equal(r.findings.length, 1);
  has(r, "mx", "error", /does not exist/);
  assert.equal(fetch.calls.length, 0);
});

test("no MX, a null MX, and a null MX next to another MX", async () => {
  has(await run({ "MX example.com": null }), "mx", "warn", /no MX record/);
  const nullMx = await run({ "MX example.com": [{ exchange: "", priority: 0 }] });
  has(nullMx, "mx", "info", /accepts no mail/);
  assert.equal(nullMx.summary.mx.nullMx, true);
  none(nullMx, "mx");
  const dot = await run({ "MX example.com": [{ exchange: ".", priority: 0 }] });
  has(dot, "mx", "info", /accepts no mail/);
  const mixed = await run({
    "MX example.com": [
      { exchange: "", priority: 0 },
      { exchange: "mx1.example.com", priority: 10 },
    ],
  });
  has(mixed, "mx", "error", /null MX/);
  has(await run({ "MX example.com": "ESERVFAIL" }), "mx", "warn", /ESERVFAIL/);
});

// ── FR-003 SPF record ───────────────────────────────────────────────────────

test("no SPF record, and two SPF records", async () => {
  has(await run({ "TXT example.com": ["site-verification=abc"] }), "spf", "error", /no SPF record/);
  has(await run({ "TXT example.com": null }), "spf", "error", /no SPF record/);
  const two = await run({ "TXT example.com": ["v=spf1 -all", "v=spf1 mx -all"] });
  has(two, "spf", "error", /2 SPF records/);
  // "v=spf10" is not an SPF record.
  has(await run({ "TXT example.com": ["v=spf10 -all"] }), "spf", "error", /no SPF record/);
});

// ── FR-004 lookup count ─────────────────────────────────────────────────────

/** A top record with `n` includes, each to a record with no lookups. */
function includes(n) {
  const zone = {
    "TXT example.com": [
      `v=spf1 ${Array.from({ length: n }, (_, i) => `include:i${i}.spf.test`).join(" ")} -all`,
    ],
  };
  for (let i = 0; i < n; i++) zone[`TXT i${i}.spf.test`] = ["v=spf1 ip4:203.0.113.1 -all"];
  return zone;
}

test("10 lookups pass, 11 fail", async () => {
  const ten = await run(includes(10));
  assert.equal(ten.summary.spf.lookups, 10);
  none(ten, "spf");
  const eleven = await run(includes(11));
  assert.equal(eleven.summary.spf.lookups, 11);
  has(eleven, "spf", "error", /11 lookups/);
});

test("lookups are counted through nested includes and redirects", async () => {
  const r = await run({
    "TXT example.com": ["v=spf1 include:n1.spf.test mx a -all"],
    "TXT n1.spf.test": ["v=spf1 include:n2.spf.test a:example.com -all"],
    "TXT n2.spf.test": ["v=spf1 redirect=n3.spf.test"],
    "TXT n3.spf.test": ["v=spf1 exists:example.com -all"],
    "A example.com": ["203.0.113.5"],
  });
  // example.com: include, mx, a (3); n1: include, a (2); n2: redirect (1); n3: exists (1).
  assert.equal(r.summary.spf.lookups, 7);
  assert.equal(r.summary.spf.complete, true);
});

test("terms after all, and a redirect next to all, are not counted", async () => {
  const r = await run({
    "TXT example.com": ["v=spf1 -all include:x.spf.test redirect=y.spf.test"],
  });
  assert.equal(r.summary.spf.lookups, 0);
  has(r, "spf", "warn", /after "-all"/);
  has(r, "spf", "warn", /redirect.*ignored/);
});

// ── FR-005 void lookups and targets ─────────────────────────────────────────

test("3 void lookups fail, 2 pass", async () => {
  const two = await run({ "TXT example.com": ["v=spf1 a:v1.test mx:v2.test -all"] });
  assert.equal(two.summary.spf.voidLookups, 2);
  none(two, "spf");
  const three = await run({
    "TXT example.com": ["v=spf1 a:v1.test mx:v2.test exists:v3.test -all"],
  });
  assert.equal(three.summary.spf.voidLookups, 3);
  has(three, "spf", "error", /3 void lookups/);
});

test("an include target with no SPF record, or a DNS failure, is reported", async () => {
  const noSpf = await run({
    "TXT example.com": ["v=spf1 include:gone.test include:other.test -all"],
    "TXT other.test": ["not spf"],
  });
  has(noSpf, "spf", "error", /gone\.test has no SPF record/);
  has(noSpf, "spf", "error", /other\.test has no SPF record/);
  const fail = await run({
    "TXT example.com": ["v=spf1 include:flaky.test -all"],
    "TXT flaky.test": "ESERVFAIL",
  });
  has(fail, "spf", "warn", /temperror/);
  has(fail, "spf", "warn", /ESERVFAIL/);
  assert.ok(!JSON.stringify(fail).includes("SECRET"), "a resolver's message leaked");
  const redirect = await run({ "TXT example.com": ["v=spf1 redirect=gone.test"] });
  has(redirect, "spf", "error", /gone\.test has no SPF record/);
});

test("an mx target with 11 MX records, and an included +all", async () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ exchange: `m${i}.test`, priority: i }));
  has(
    await run({ "TXT example.com": ["v=spf1 mx:big.test -all"], "MX big.test": many }),
    "spf",
    "error",
    /11 MX records/,
  );
  for (const all of ["+all", "all"])
    has(
      await run({
        "TXT example.com": ["v=spf1 include:open.test -all"],
        "TXT open.test": [`v=spf1 ${all}`],
      }),
      "spf",
      "error",
      /open\.test.*\+all/,
    );
});

// ── FR-006 bounds ───────────────────────────────────────────────────────────

test("an include loop and a self-redirect end with a loop error", async () => {
  const loop = await run({
    "TXT example.com": ["v=spf1 include:b.spf.test -all"],
    "TXT b.spf.test": ["v=spf1 include:example.com -all"],
  });
  has(loop, "spf", "error", /loop/);
  assert.equal(loop.resolver.calls.filter((c) => c === "TXT b.spf.test").length, 1);
  const self = await run({ "TXT example.com": ["v=spf1 redirect=example.com"] });
  has(self, "spf", "error", /loop/);
});

test("a deep chain and a wide tree stop at the caps with a lower-bound warning", async () => {
  const chain = {};
  for (let i = 0; i < 60; i++)
    chain[`TXT c${i}.spf.test`] = [`v=spf1 include:c${i + 1}.spf.test -all`];
  const deep = await run({ ...chain, "TXT example.com": ["v=spf1 include:c0.spf.test -all"] });
  has(deep, "spf", "warn", /lower bound/);
  assert.equal(deep.summary.spf.complete, false);
  assert.ok(deep.resolver.calls.filter((c) => c.endsWith(".spf.test")).length <= 12);

  const wide = {};
  const kids = (p) => Array.from({ length: 9 }, (_, i) => `${p}${i}`);
  for (const a of kids("w")) {
    wide[`TXT ${a}.spf.test`] = [
      `v=spf1 ${kids(a)
        .map((b) => `include:${b}.spf.test`)
        .join(" ")} -all`,
    ];
    for (const b of kids(a))
      wide[`TXT ${b}.spf.test`] = [
        `v=spf1 ${kids(b)
          .map((c) => `include:${c}.spf.test`)
          .join(" ")} -all`,
      ];
  }
  const top = `v=spf1 ${kids("w")
    .map((a) => `include:${a}.spf.test`)
    .join(" ")} -all`;
  const r = await run({ ...wide, "TXT example.com": [top] });
  has(r, "spf", "warn", /lower bound/);
  has(r, "spf", "error", /lookups/);
  const spfCalls = r.resolver.calls.filter((c) => c.includes(".spf.test")).length;
  assert.ok(spfCalls <= MAX_SPF_QUERIES, `${spfCalls} SPF queries`);
});

test("a macro target is counted and not followed", async () => {
  const r = await run({ "TXT example.com": ["v=spf1 exists:%{i}._spf.example.com -all"] });
  assert.equal(r.summary.spf.lookups, 1);
  has(r, "spf", "info", /macro/);
  assert.ok(!r.resolver.calls.some((c) => c.includes("%")));
});

// ── FR-007 terms ────────────────────────────────────────────────────────────

test("each risky SPF term is reported", async () => {
  const spf = (record, more = {}) => run({ "TXT example.com": [record], ...more });
  has(await spf("v=spf1 ip4:203.0.113.1 +all"), "spf", "error", /\+all/);
  has(await spf("v=spf1 ip4:203.0.113.1 all"), "spf", "error", /\+all/);
  has(await spf("v=spf1 ip4:203.0.113.1 ?all"), "spf", "warn", /\?all/);
  has(await spf("v=spf1 ip4:203.0.113.1"), "spf", "warn", /neutral/);
  has(await spf("v=spf1 ip4:203.0.113.1 ptr -all"), "spf", "warn", /ptr/);
  has(await spf("v=spf1 ip4:203.0.113.1 bogus:x -all"), "spf", "error", /bogus:x/);
  has(
    await spf("v=spf1 redirect=a.spf.test redirect=b.spf.test", {
      "TXT a.spf.test": ["v=spf1 -all"],
    }),
    "spf",
    "error",
    /more than once/,
  );
  none(await spf("v=spf1 ip4:203.0.113.1 ~all"), "spf");
  // The redirect target's all is the domain's own policy.
  has(
    await spf("v=spf1 redirect=r.spf.test", { "TXT r.spf.test": ["v=spf1 ?all"] }),
    "spf",
    "warn",
    /\?all/,
  );
  // An unknown modifier is ignored.
  none(await spf("v=spf1 foo=bar -all"), "spf");
});

// ── FR-008 DKIM ─────────────────────────────────────────────────────────────

test("DKIM with no selector says it was not checked", async () => {
  const r = await run({}, { selectors: [] });
  has(r, "dkim", "info", /not checked/);
  none(r, "dkim");
  assert.deepEqual(r.summary.dkim, []);
  assert.ok(!r.resolver.calls.some((c) => c.includes("_domainkey")));
});

test("each DKIM key is judged by its record and its size", async () => {
  const key = (record) =>
    run({ "TXT sel1._domainkey.example.com": record === null ? null : [record] });
  has(await key(null), "dkim", "error", /no DKIM key/);
  has(await key("v=DKIM1; k=rsa; p="), "dkim", "error", /revoked/);
  has(await key("v=DKIM1; k=rsa"), "dkim", "error", /no p=/);
  has(await key(`k=rsa; v=DKIM1; p=${KEY2048}`), "dkim", "error", /first/);
  has(await key(`v=DKIM2; p=${KEY2048}`), "dkim", "error", /DKIM1/);
  has(await key(`v=DKIM1; p=${KEY512}`), "dkim", "error", /512 bits/);
  const k1024 = await key(`v=DKIM1; k=rsa; p=${KEY1024}`);
  has(k1024, "dkim", "warn", /1024 bits/);
  assert.equal(k1024.summary.dkim[0].bits, 1024);
  has(await key(`v=DKIM1; p=${KEY1024_PKCS1}`), "dkim", "warn", /1024 bits/);
  // Folding white space inside p= is allowed; no v= is allowed.
  const folded = KEY2048.replace(/(.{64})/g, "$1 ");
  none(await key(`k=rsa; p=${folded}`), "dkim");
  has(await key("v=DKIM1; p=!!!notbase64"), "dkim", "error", /not a readable/);
  has(
    await key(`v=DKIM1; p=${Buffer.from("not a key").toString("base64")}`),
    "dkim",
    "error",
    /not a readable/,
  );
  none(await key(`v=DKIM1; k=ed25519; p=${Buffer.alloc(32, 7).toString("base64")}`), "dkim");
  has(
    await key(`v=DKIM1; k=ed25519; p=${Buffer.alloc(31, 7).toString("base64")}`),
    "dkim",
    "error",
    /32 bytes/,
  );
  has(await key(`v=DKIM1; k=dsa; p=${KEY2048}`), "dkim", "warn", /dsa/);
  has(await key(`v=DKIM1; t=y; p=${KEY2048}`), "dkim", "warn", /testing/);
  const two = await run({
    "TXT sel1._domainkey.example.com": [`v=DKIM1; p=${KEY2048}`, `v=DKIM1; p=${KEY2048}`],
  });
  has(two, "dkim", "warn", /2 key records/);
});

// ── FR-009 DMARC ────────────────────────────────────────────────────────────

test("each DMARC problem is reported", async () => {
  const dmarc = (...records) => run({ "TXT _dmarc.example.com": records.length ? records : null });
  has(await dmarc(), "dmarc", "error", /no DMARC record/);
  has(await dmarc("v=DMARC1; p=reject", "v=DMARC1; p=none"), "dmarc", "error", /2 DMARC records/);
  has(await dmarc("v=DMARC1; rua=mailto:d@example.com"), "dmarc", "warn", /no valid p/);
  has(await dmarc("v=DMARC1; p=maybe"), "dmarc", "error", /no valid p/);
  has(await dmarc("v=DMARC1; p=none; rua=mailto:d@example.com"), "dmarc", "warn", /p=none/);
  has(await dmarc("v=DMARC1; p=reject"), "dmarc", "warn", /rua/);
  has(
    await dmarc("v=DMARC1; p=reject; pct=50; rua=mailto:d@example.com"),
    "dmarc",
    "warn",
    /pct=50/,
  );
  has(await dmarc("v=DMARC1; p=reject; t=y; rua=mailto:d@example.com"), "dmarc", "warn", /t=y/);
  has(
    await dmarc("v=DMARC1; p=reject; adkim=x; rua=mailto:d@example.com"),
    "dmarc",
    "warn",
    /adkim/,
  );
  has(await dmarc("v=DMARC1; p=reject; sp=all; rua=mailto:d@example.com"), "dmarc", "warn", /sp=/);
  // A record whose first tag is not v=DMARC1 is not a DMARC record.
  has(await dmarc("p=reject; v=DMARC1"), "dmarc", "error", /no DMARC record/);
  const strict = await dmarc("v=DMARC1; p=quarantine; adkim=s; rua=mailto:d@example.com");
  none(strict, "dmarc");
  assert.equal(strict.summary.dmarc.adkim, "s");
  assert.equal(strict.summary.dmarc.aspf, "r");
});

test("a missing DMARC record on a subdomain is a warning that names the parent", async () => {
  const resolver = fakeResolver({
    "MX mail.example.com": [{ exchange: "mx.example.com", priority: 1 }],
  });
  const r = await mailAudit({ domain: "mail.example.com", resolver, fetch: fakeFetch() });
  has(r, "dmarc", "warn", /parent/);
});

// ── FR-010 Google and Yahoo ─────────────────────────────────────────────────

test("Google and Yahoo requirements", async () => {
  const bare = await run({
    "TXT example.com": null,
    "TXT sel1._domainkey.example.com": null,
    "TXT _dmarc.example.com": null,
  });
  has(bare, "senders", "error", /SPF or DKIM/);
  has(bare, "senders", "warn", /5,000/);
  none(await run(), "senders");
  has(await run({}, { selectors: [] }), "senders", "info", /DKIM/);
  has(await run(), "senders", "info", /alignment/i);
  // DKIM alone meets the all-senders rule.
  const dkimOnly = await run({ "TXT example.com": null });
  assert.equal(of(dkimOnly, "senders", "error").length, 0);
  has(dkimOnly, "senders", "warn", /SPF/);
});

// ── FR-011 to FR-013 MTA-STS ────────────────────────────────────────────────

test("no MTA-STS record means no fetch", async () => {
  const r = await run({ "TXT _mta-sts.example.com": null });
  has(r, "mta-sts", "info", /no MTA-STS/);
  none(r, "mta-sts");
  assert.equal(r.fetch.calls.length, 0);
});

test("two MTA-STS records, and a bad id", async () => {
  has(
    await run({ "TXT _mta-sts.example.com": ["v=STSv1; id=1", "v=STSv1; id=2"] }),
    "mta-sts",
    "error",
    /2 MTA-STS records/,
  );
  has(await run({ "TXT _mta-sts.example.com": ["v=STSv1;"] }), "mta-sts", "error", /id/);
  has(
    await run({ "TXT _mta-sts.example.com": [`v=STSv1; id=${"a".repeat(33)}`] }),
    "mta-sts",
    "error",
    /id/,
  );
});

test("the policy fetch: redirect, status, size, timeout, network, private host, media type", async () => {
  const redirect = await run(
    {},
    {
      fetch: fakeFetch(
        () => new Response(null, { status: 301, headers: { location: "https://x.test/" } }),
      ),
    },
  );
  has(redirect, "mta-sts", "error", /redirect/);
  has(await run({}, { fetch: fakeFetch(() => text("nope", 404)) }), "mta-sts", "error", /404/);
  has(
    await run({}, { fetch: fakeFetch(() => text(`${POLICY}${"#".repeat(70_000)}`)) }),
    "mta-sts",
    "error",
    /65536 bytes/,
  );
  // A fetch that never settles and ignores its signal still ends at the timeout.
  const t0 = Date.now();
  const stalled = await run({}, { fetch: fakeFetch(() => new Promise(() => {})), timeoutMs: 50 });
  has(stalled, "mta-sts", "error", /did not answer within 50 ms/);
  assert.ok(Date.now() - t0 < 5000);
  // A body that stalls after the headers ends at the timeout too.
  const slowBody = new ReadableStream({ start() {} });
  has(
    await run(
      {},
      { fetch: fakeFetch(() => new Response(slowBody, { status: 200 })), timeoutMs: 50 },
    ),
    "mta-sts",
    "error",
    /did not answer within 50 ms/,
  );
  const down = await run(
    {},
    {
      fetch: fakeFetch(() => {
        throw Object.assign(new TypeError("fetch failed https://SECRET.test"), {
          cause: { code: "ECONNREFUSED" },
        });
      }),
    },
  );
  has(down, "mta-sts", "error", /TypeError ECONNREFUSED/);
  assert.ok(!JSON.stringify(down.findings).includes("SECRET"));
  const priv = await run({ "A mta-sts.example.com": ["10.0.0.5"] });
  has(priv, "mta-sts", "warn", /private address/);
  assert.equal(priv.fetch.calls.length, 0);
  const gone = await run({ "A mta-sts.example.com": null });
  has(gone, "mta-sts", "error", /no address/);
  assert.equal(gone.fetch.calls.length, 0);
  has(
    await run({}, { fetch: fakeFetch(() => text(POLICY, 200, "text/html")) }),
    "mta-sts",
    "warn",
    /text\/plain/,
  );
});

test("the policy content: mx mismatch, mode, max_age, missing mx, repeated field", async () => {
  const policy = (body) => run({}, { fetch: fakeFetch(() => text(body)) });
  const mismatch = await run({
    "MX example.com": [
      { exchange: "mx1.example.com", priority: 10 },
      { exchange: "mx3.example.org", priority: 20 },
      { exchange: "a.b.example.com", priority: 30 },
    ],
  });
  has(mismatch, "mta-sts", "error", /mx3\.example\.org/);
  // "*.example.com" matches one left-most label only.
  has(mismatch, "mta-sts", "error", /a\.b\.example\.com/);
  const testing = await run(
    { "MX example.com": [{ exchange: "mx3.example.org", priority: 20 }] },
    { fetch: fakeFetch(() => text(POLICY.replace("enforce", "testing"))) },
  );
  has(testing, "mta-sts", "warn", /mx3\.example\.org/);
  has(testing, "mta-sts", "warn", /testing/);
  assert.equal(of(testing, "mta-sts", "error").length, 0);
  has(await policy(POLICY.replace("604800", "99999999999")), "mta-sts", "error", /max_age/);
  has(await policy(POLICY.replace("604800", "31557601")), "mta-sts", "error", /max_age/);
  has(await policy(POLICY.replace("enforce", "strict")), "mta-sts", "error", /mode/);
  has(await policy(POLICY.replace("STSv1", "STSv2")), "mta-sts", "error", /version/);
  has(await policy("version: STSv1\nmode: enforce\nmax_age: 86400\n"), "mta-sts", "error", /no mx/);
  none(await policy("version: STSv1\r\nmode: none\r\nmax_age: 86400\r\n"), "mta-sts", ["error"]);
  has(await policy(`${POLICY}mode: none\n`), "mta-sts", "warn", /more than once/);
});

// ── FR-014 TLS-RPT ──────────────────────────────────────────────────────────

test("TLS-RPT: none, two records, no rua, a bad URI", async () => {
  const tls = (...records) =>
    run({ "TXT _smtp._tls.example.com": records.length ? records : null });
  has(await tls(), "tls-rpt", "info", /no TLS-RPT/);
  none(await tls(), "tls-rpt");
  has(
    await tls("v=TLSRPTv1; rua=mailto:a@x.test", "v=TLSRPTv1; rua=mailto:b@x.test"),
    "tls-rpt",
    "error",
    /2 TLS-RPT records/,
  );
  has(await tls("v=TLSRPTv1;"), "tls-rpt", "error", /rua/);
  has(await tls("v=TLSRPTv1; rua=http://x.test/r"), "tls-rpt", "error", /mailto: or https:/);
  none(await tls("v=TLSRPTv1; rua=mailto:a@x.test,https://r.x.test/v1"), "tls-rpt");
});

// ── FR-015 BIMI ─────────────────────────────────────────────────────────────

test("BIMI is info only", async () => {
  const r = await run({
    "TXT default._bimi.example.com": ["v=BIMI1; l=https://example.com/logo.svg"],
    "TXT _dmarc.example.com": ["v=DMARC1; p=none; rua=mailto:d@example.com"],
  });
  has(r, "bimi", "info", /BIMI record/);
  has(r, "bimi", "info", /quarantine or reject/);
  none(r, "bimi");
  assert.equal(r.summary.bimi.record, true);
  has(await run(), "bimi", "info", /no BIMI/);
});

// ── FR-016 output ───────────────────────────────────────────────────────────

test("findings and summary have a fixed shape and order", async () => {
  const r = await run({
    "TXT example.com": ["v=spf1 ptr +all"],
    "TXT _dmarc.example.com": ["v=DMARC1; p=none"],
  });
  const rank = { error: 0, warn: 1, info: 2 };
  for (const f of r.findings) {
    assert.deepEqual(Object.keys(f).sort(), ["check", "level", "message", "source"]);
    assert.ok(f.source.startsWith("https://"), f.source);
    assert.ok(
      ["mx", "spf", "dkim", "dmarc", "senders", "mta-sts", "tls-rpt", "bimi"].includes(f.check),
    );
  }
  for (let i = 1; i < r.findings.length; i++)
    assert.ok(rank[r.findings[i - 1].level] <= rank[r.findings[i].level], "not sorted");
  assert.deepEqual(Object.keys(r.summary).sort(), [
    "bimi",
    "checkedAt",
    "counts",
    "dkim",
    "dmarc",
    "mtaSts",
    "mx",
    "spf",
    "tlsRpt",
  ]);
  assert.equal(
    r.summary.counts.error + r.summary.counts.warn + r.summary.counts.info,
    r.findings.length,
  );
});

test("long and hostile DNS text never reaches a message whole", async () => {
  const long = `v=spf1 ${"ip4:203.0.113.1 ".repeat(400)}-all`;
  assert.ok(long.length > MAX_RECORD_CHARS);
  const r = await run({ "TXT example.com": [long] });
  has(r, "spf", "error", /longer than 4096/);
  for (const f of r.findings) assert.ok(f.message.length < MAX_ECHO_CHARS + 400, f.message);
  const evil = await run({ "TXT example.com": [`v=spf1 \u001b[31mred‮${"x".repeat(300)} -all`] });
  for (const f of evil.findings) {
    const bad = [...f.message].filter((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c < 32 || c === 127 || c === 0x202e;
    });
    assert.deepEqual(bad, [], JSON.stringify(f.message));
    assert.ok(!f.message.includes("x".repeat(MAX_ECHO_CHARS + 1)));
  }
});

// ── FR-017 DNS time ─────────────────────────────────────────────────────────

test("a resolver that never answers times out", async () => {
  const hang = () => new Promise(() => {});
  const resolver = { resolveMx: hang, resolveTxt: hang, resolve4: hang, resolve6: hang };
  const t0 = Date.now();
  const r = await mailAudit({
    domain: "example.com",
    selectors: ["s"],
    resolver,
    fetch: fakeFetch(),
    dnsTimeoutMs: 30,
  });
  assert.ok(Date.now() - t0 < 5000);
  has(r, "mx", "warn", /ETIMEOUT/);
  assert.ok(r.findings.some((f) => f.check === "spf" && /ETIMEOUT/.test(f.message)));
});

// ── FR-018 parsers ──────────────────────────────────────────────────────────

test("parseSpf reads terms, qualifiers, targets and syntax errors", () => {
  const p = parseSpf(
    "v=spf1 include:_spf.example.net a:mail.example.com/24 mx ip4:203.0.113.0/24 ~all",
  );
  assert.equal(p.valid, true);
  assert.deepEqual(
    p.terms.map((t) => [t.qualifier, t.name, t.domain]),
    [
      ["+", "include", "_spf.example.net"],
      ["+", "a", "mail.example.com"],
      ["+", "mx", null],
      ["+", "ip4", null],
      ["~", "all", null],
    ],
  );
  assert.deepEqual(p.errors, []);
  assert.equal(parseSpf("v=spf10 -all").valid, false);
  assert.ok(parseSpf("v=spf1 include: -all").errors.length);
  assert.ok(parseSpf("v=spf1 exp=a exp=b").errors.some((e) => /more than once/.test(e)));
  const mod = parseSpf("v=spf1 redirect=_spf.example.com");
  assert.deepEqual(mod.terms[0], { kind: "modifier", name: "redirect", value: "_spf.example.com" });
});

test("parseDmarc, parseDkimKey, parseMtaSts, parseTlsRpt read their tags", () => {
  const d = parseDmarc(
    "v=DMARC1; p=Quarantine; sp=reject; rua=mailto:a@x.test,mailto:b@x.test; pct=20; adkim=s",
  );
  assert.equal(d.valid, true);
  assert.equal(d.p, "quarantine");
  assert.equal(d.sp, "reject");
  assert.deepEqual(d.rua, ["mailto:a@x.test", "mailto:b@x.test"]);
  assert.equal(d.pct, "20");
  assert.equal(d.adkim, "s");
  assert.equal(d.aspf, null);
  assert.equal(parseDmarc("p=none; v=DMARC1").valid, false);

  const k = parseDkimKey(`v=DKIM1; k=rsa; p=${KEY1024}`);
  assert.equal(k.valid, true);
  assert.equal(k.keyType, "rsa");
  assert.equal(k.bits, 1024);
  assert.equal(parseDkimKey("v=DKIM1; p=").revoked, true);

  assert.deepEqual(parseMtaSts("v=STSv1; id=20160831085700Z;"), {
    valid: true,
    id: "20160831085700Z",
    errors: [],
  });
  assert.equal(parseMtaSts("v=STSv1; id=bad-id").valid, false);

  const pol = parseMtaStsPolicy(
    "version: STSv1\r\nmode: testing\r\nmx: mail.example.com\r\nmx: *.example.net\r\nmax_age: 86400\r\nfoo: bar\r\n",
  );
  assert.equal(pol.version, "STSv1");
  assert.equal(pol.mode, "testing");
  assert.equal(pol.maxAge, 86400);
  assert.deepEqual(pol.mx, ["mail.example.com", "*.example.net"]);
  assert.deepEqual(pol.errors, []);

  const t = parseTlsRpt("v=TLSRPTv1; rua=mailto:a@x.test,https://r.x.test/");
  assert.equal(t.valid, true);
  assert.deepEqual(t.rua, ["mailto:a@x.test", "https://r.x.test/"]);
});

test("the parsers never throw and never pollute a prototype", () => {
  const parsers = [parseSpf, parseDmarc, parseDkimKey, parseMtaSts, parseMtaStsPolicy, parseTlsRpt];
  const random = Array.from({ length: 2000 }, (_, i) =>
    String.fromCharCode((i * 7919) % 65536),
  ).join("");
  const inputs = [
    "",
    "__proto__=x",
    "v=DMARC1; __proto__=x; constructor=y; p=reject",
    "v=DKIM1; __proto__=x; p=",
    "__proto__: x\nconstructor: y\nversion: STSv1",
    ";;;;=;=;",
    "a".repeat(1_000_000),
    `v=spf1 ${"include:a.test ".repeat(70_000)}`,
    random,
    // @ts-expect-error: not a string on purpose
    null,
    // @ts-expect-error: not a string on purpose
    42,
  ];
  for (const parse of parsers)
    for (const input of inputs) {
      const t0 = Date.now();
      const out = parse(input);
      assert.ok(Date.now() - t0 < 1000, `${parse.name} took too long`);
      assert.equal(Object.getPrototypeOf(out), Object.prototype);
      assert.ok(Array.isArray(out.errors), parse.name);
    }
  assert.equal(/** @type {any} */ ({}).x, undefined);
  assert.ok(parseDmarc("a".repeat(MAX_RECORD_CHARS + 1)).errors.some((e) => /longer than/.test(e)));
});

// ── Review notes applied at integration (wave 6) ────────────────────────────

test("review: rua counts only with a valid mailto: address or https: URI", async () => {
  const dmarc = (record) => run({ "TXT _dmarc.example.com": [record] });
  // No p and a rua that is not a reporting URI: no DMARC processing, so an error, not a warn.
  const junk = await dmarc("v=DMARC1; rua=junk");
  has(junk, "dmarc", "error", /no valid p= tag and no rua= with a valid mailto: or https: URI/);
  assert.equal(
    of(junk, "dmarc", "warn").some((f) => /act as if it said p=none/.test(f.message)),
    false,
  );
  assert.equal(junk.summary.dmarc.rua, false);
  has(junk, "senders", "warn", /DMARC record/);
  has(await dmarc("v=DMARC1; rua=mailto:"), "dmarc", "error", /no valid p=/);
  has(await dmarc("v=DMARC1; rua=http://r.example.com/dmarc"), "dmarc", "error", /no valid p=/);
  // A valid URI among junk is enough, and https: and the old !size suffix count.
  for (const rua of [
    "junk,mailto:d@example.com",
    "https://r.example.com/dmarc",
    "mailto:d@example.com!10m",
  ]) {
    const r = await dmarc(`v=DMARC1; rua=${rua}`);
    has(r, "dmarc", "warn", /act as if it said p=none/);
    assert.equal(of(r, "dmarc", "error").length, 0, rua);
    assert.equal(r.summary.dmarc.rua, true, rua);
  }
  // With a policy, a junk rua is reported as giving no reports.
  has(
    await dmarc("v=DMARC1; p=reject; rua=junk"),
    "dmarc",
    "warn",
    /rua=junk but no valid mailto: address or https: URI/,
  );
});

test("review: parseDmarc's own errors, such as a repeated tag, are findings", async () => {
  const r = await run({
    "TXT _dmarc.example.com": ["v=DMARC1; p=reject; p=none; rua=mailto:d@example.com"],
  });
  has(r, "dmarc", "warn", /"p" appears more than once/);
  assert.equal(r.summary.dmarc.p, "reject", "the first value is read");
});

test("review: DMARC and BIMI tag names are matched without case, values with case", async () => {
  const upper = await run({
    "TXT _dmarc.example.com": ["V=DMARC1; P=reject; RUA=mailto:d@example.com"],
  });
  none(upper, "dmarc");
  assert.equal(upper.summary.dmarc.p, "reject");
  // The value DMARC1 is case-sensitive (%s"DMARC1" in RFC 9989's ABNF).
  has(
    await run({ "TXT _dmarc.example.com": ["v=dmarc1; p=reject; rua=mailto:d@example.com"] }),
    "dmarc",
    "error",
    /no DMARC record/,
  );
  const bimi = await run({
    "TXT default._bimi.example.com": ["V=BIMI1; l=https://example.com/logo.svg"],
  });
  assert.equal(bimi.summary.bimi.record, true);
});

test("review: a null MX needs preference 0", async () => {
  const at10 = await run({ "MX example.com": [{ exchange: ".", priority: 10 }] });
  assert.equal(at10.summary.mx.nullMx, false);
  assert.equal(
    of(at10, "mx", "info").some((f) => /accepts no mail/.test(f.message)),
    false,
  );
  has(at10, "mx", "warn", /empty exchange \("\."\) at preference 10; that is not a null MX/);
  const empty10 = await run({ "MX example.com": [{ exchange: "", priority: 10 }] });
  has(empty10, "mx", "warn", /not a null MX/);
  // Next to a real host, a misplaced empty exchange is the same warning, not the null-MX error.
  const mixed = await run({
    "MX example.com": [
      { exchange: "", priority: 5 },
      { exchange: "mx1.example.com", priority: 10 },
    ],
  });
  has(mixed, "mx", "warn", /not a null MX/);
  assert.equal(of(mixed, "mx", "error").length, 0);
  assert.deepEqual(mixed.summary.mx.hosts, ["mx1.example.com"]);
  // Preference 0 is still a null MX.
  assert.equal(
    (await run({ "MX example.com": [{ exchange: ".", priority: 0 }] })).summary.mx.nullMx,
    true,
  );
});

test("review: no A/AAAA lookup means no MTA-STS fetch (fail closed)", async () => {
  for (const drop of [["resolve4", "resolve6"], ["resolve6"], ["resolve4"]]) {
    const resolver = fakeResolver(healthy());
    for (const m of drop) delete resolver[m];
    const fetch = fakeFetch();
    const r = await mailAudit({
      domain: "example.com",
      selectors: ["sel1"],
      resolver,
      fetch,
      now: NOW,
    });
    assert.equal(fetch.calls.length, 0, drop.join("+"));
    has(
      r,
      "mta-sts",
      "warn",
      /not fetched: .*addresses of mta-sts\.example\.com could not be checked/,
    );
    assert.equal(r.summary.mtaSts.policy, "not fetched");
  }
  // With both lookups the healthy domain's policy is fetched once.
  assert.equal((await run()).fetch.calls.length, 1);
});

test("review: the default policy fetch connects only to the addresses it checked (DNS rebinding)", async () => {
  // A rebinding resolver: public on the first A query, loopback after. The policy is served by a
  // local server through a forwarding transport, which records what the pinned fetch asked for.
  let aQueries = 0;
  const zone = {
    ...healthy(),
    "A mta-sts.example.com": () => (aQueries++ === 0 ? ["203.0.113.10"] : ["127.0.0.1"]),
    "AAAA mta-sts.example.com": ["2001:db8::10"],
  };
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(req.url === "/.well-known/mta-sts.txt" ? POLICY : "");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const seen = [];
  const answers = [];
  const transport = (options, onResponse) => {
    seen.push(options);
    const req = httpRequest(
      { host: "127.0.0.1", port, path: options.path, method: options.method, agent: false },
      onResponse,
    );
    options.lookup(options.hostname, { all: true }, (err, list) => answers.push(err ?? list));
    return req;
  };
  try {
    const resolver = fakeResolver(zone);
    const r = await mailAudit({ domain: "example.com", selectors: ["sel1"], resolver, transport });
    assert.equal(r.summary.mtaSts.policy, "ok", JSON.stringify(r.findings));
    assert.equal(r.summary.mtaSts.mode, "enforce");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].protocol, "https:");
    assert.equal(seen[0].hostname, "mta-sts.example.com");
    assert.equal(seen[0].servername, "mta-sts.example.com");
    assert.equal(seen[0].headers.host, "mta-sts.example.com");
    assert.equal(seen[0].path, "/.well-known/mta-sts.txt");
    assert.deepEqual(answers, [
      [
        { address: "203.0.113.10", family: 4 },
        { address: "2001:db8::10", family: 6 },
      ],
    ]);
    assert.equal(aQueries, 1, "no second lookup of the policy host");
    assert.deepEqual(
      resolver.calls.filter((c) => c.endsWith(" mta-sts.example.com")),
      ["A mta-sts.example.com", "AAAA mta-sts.example.com"],
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
  // An injected fetch is still used as it is; a fetch that is not a function is refused.
  assert.equal((await run({}, { transport })).fetch.calls.length, 1);
  assert.equal(seen.length, 1, "the transport is for the default fetch only");
  await assert.rejects(
    mailAudit({ domain: "example.com", resolver: fakeResolver(healthy()), fetch: 42 }),
    /no fetch function/,
  );
});

test("review: with a proxy configured the policy is not fetched, and the finding says why", async (t) => {
  // Hermetic: the machine's own proxy settings (any spelling) are saved, cleared for this test
  // and put back after it. A lower-case no_proxy, for one, would outrank the NO_PROXY set below.
  const PROXY_VARS = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
  ];
  const saved = new Map(PROXY_VARS.map((k) => [k, process.env[k]]));
  for (const k of PROXY_VARS) delete process.env[k];
  t.after(() => {
    for (const [k, v] of saved)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  process.env.HTTPS_PROXY = "http://user:s3cret@proxy.corp.example:3128";
  const seen = [];
  const transport = (options) => {
    seen.push(options);
    throw new Error("no request may be sent");
  };
  const resolver = fakeResolver(healthy());
  const r = await mailAudit({ domain: "example.com", selectors: ["sel1"], resolver, transport });
  assert.equal(seen.length, 0);
  assert.equal(r.summary.mtaSts.policy, "not fetched");
  assert.equal(r.summary.counts.error, 0, "the domain is not at fault");
  has(
    r,
    "mta-sts",
    "warn",
    // Windows env is case-insensitive, so the message may name both spellings of HTTPS_PROXY.
    /not fetched: HTTPS_PROXY\b.*\bset, and DNS pinning cannot apply through a proxy\. Unset HTTPS_PROXY\b.*for this command, or add mta-sts\.example\.com to NO_PROXY/,
  );
  assert.ok(!JSON.stringify(r.findings).includes("s3cret"), "a proxy value is never shown");
  // The host in NO_PROXY: fetched directly, pinned as before (the transport is reached).
  process.env.NO_PROXY = "mta-sts.example.com";
  const direct = await mailAudit({
    domain: "example.com",
    selectors: ["sel1"],
    resolver,
    transport,
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].hostname, "mta-sts.example.com");
  assert.equal(direct.summary.mtaSts.policy, "failed", "the stub transport refuses to send");
});

test("review: Google's TLS rule is quoted", async () => {
  has(
    await run(),
    "senders",
    "info",
    /Google also requires every sender to "Use a TLS connection for transmitting email\."/,
  );
});

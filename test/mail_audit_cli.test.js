// mail-audit through the command line. Input checks run end to end with spawnSync: each is refused
// before any DNS query, so no network is used. The audit itself runs in-process through the
// handler with an injected resolver, fetch and clock, so it is offline too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { commandLine } from "../src/brand.js";
import { handleMailAudit } from "../src/cli/mail_audit.js";
import { cliArgv } from "./_cli.js";

const run = (...args) =>
  spawnSync(process.execPath, [...cliArgv("mail-audit"), ...args], {
    encoding: "utf8",
    timeout: 20_000,
  });
/** The usage line as this package prints it, escaped for a RegExp. */
const USAGE_RE = new RegExp(
  `usage: ${commandLine("mail-audit").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} <domain>`,
);

/** A resolver over `zone` ("TYPE name" → answer); a missing name answers ENOTFOUND, a missing type ENODATA. */
function fakeResolver(zone) {
  const names = new Set(Object.keys(zone).map((k) => k.slice(k.indexOf(" ") + 1)));
  const answer = (type) => async (name) => {
    const v = zone[`${type} ${name}`];
    if (v === undefined)
      throw Object.assign(new Error("no answer"), {
        code: names.has(name) ? "ENODATA" : "ENOTFOUND",
      });
    return type === "TXT" ? v.map((r) => [r]) : v;
  };
  return {
    resolveTxt: answer("TXT"),
    resolveMx: answer("MX"),
    resolve4: answer("A"),
    resolve6: answer("AAAA"),
  };
}
const KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .publicKey.export({ type: "spki", format: "der" })
  .toString("base64");
const healthy = () => ({
  "MX example.com": [{ exchange: "mx1.example.com", priority: 10 }],
  "TXT example.com": ["v=spf1 ip4:203.0.113.0/24 -all"],
  "TXT sel1._domainkey.example.com": [`v=DKIM1; k=rsa; p=${KEY}`],
  "TXT _dmarc.example.com": ["v=DMARC1; p=reject; rua=mailto:dmarc@example.com"],
  "TXT _mta-sts.example.com": ["v=STSv1; id=20261130"],
  "A mta-sts.example.com": ["203.0.113.10"],
  "TXT _smtp._tls.example.com": ["v=TLSRPTv1; rua=mailto:tls@example.com"],
});
const POLICY = "version: STSv1\nmode: enforce\nmx: mx1.example.com\nmax_age: 604800\n";

/** Run the handler in-process with fakes; returns its printed lines and exit status. */
async function audit(args, zone = healthy()) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    return new Response(POLICY, { status: 200, headers: { "content-type": "text/plain" } });
  };
  const lines = [];
  const log = console.log;
  const before = process.exitCode;
  process.exitCode = 0;
  console.log = (...a) => lines.push(stripVTControlCharacters(a.join(" ")));
  try {
    await handleMailAudit(["mail-audit", ...args], {
      resolver: fakeResolver(zone),
      fetch,
      now: () => new Date("2026-11-30T00:00:00Z"),
    });
    return { out: lines.join("\n"), status: process.exitCode, calls };
  } finally {
    console.log = log;
    process.exitCode = before;
  }
}

test("a well set-up domain: the counts first, a row per record, exit 0", async () => {
  const r = await audit(["example.com", "--selector", "sel1"]);
  assert.equal(r.status, 0, r.out);
  const lines = r.out.split("\n");
  assert.match(lines[0], /^ {2}example\.com: 0 errors, 0 warnings, \d+ notes$/);
  assert.match(r.out, /MX +mx1\.example\.com/);
  assert.match(r.out, /SPF +0 of 10 DNS lookups, 0 void/);
  assert.match(r.out, /DKIM +sel1 ok \(rsa 2048\)/);
  assert.match(r.out, /DMARC +p=reject, reports on/);
  assert.match(r.out, /MTA-STS +mode enforce, policy ok/);
  assert.match(r.out, /Read from DNS and the MTA-STS policy file at 2026-11-30T00:00:00\.000Z/);
  assert.deepEqual(r.calls, ["https://mta-sts.example.com/.well-known/mta-sts.txt"]);
});

test("--json prints the audit's result; an error-level finding exits 1", async () => {
  const ok = await audit(["example.com", "--selector", "sel1", "--json"]);
  const json = JSON.parse(ok.out);
  assert.equal(json.domain, "example.com");
  assert.deepEqual(Object.keys(json), ["domain", "findings", "summary"]);
  assert.equal(json.summary.dkim[0].bits, 2048);
  const zone = { ...healthy(), "TXT example.com": ["v=spf1 +all"] };
  const bad = await audit(["example.com", "--json"], zone);
  assert.equal(bad.status, 1);
  assert.ok(JSON.parse(bad.out).findings.some((f) => f.level === "error" && f.check === "spf"));
  const text = await audit(["example.com"], zone);
  assert.equal(text.status, 1);
  assert.match(text.out, /errors:\n {4}✗ spf: /);
  assert.match(text.out, /DKIM +not checked \(no --selector\)/);
  assert.match(text.out, /https:\/\/www\.rfc-editor\.org\/rfc\/rfc7208\.html/);
});

test("several selectors, each checked", async () => {
  const r = await audit(["example.com", "--selector", "sel1", "--selector", "sel2", "--json"]);
  const dkim = JSON.parse(r.out).summary.dkim;
  assert.deepEqual(
    dkim.map((d) => [d.selector, d.status]),
    [
      ["sel1", "ok"],
      ["sel2", "missing"],
    ],
  );
  assert.equal(r.status, 1, "a missing DKIM key at a named selector is an error");
});

test("bad input is refused before any DNS query, with the usage line", () => {
  const refused = (r, re) => {
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, re);
    assert.match(r.stderr, USAGE_RE);
    assert.equal(r.stdout, "");
  };
  refused(run(), /needs a domain/);
  refused(run("example.com", "example.org"), /takes one domain/);
  for (const bad of [
    "https://example.com",
    "example.com:25",
    "user@example.com",
    "10.0.0.1",
    "localhost",
    "-x-.com",
  ])
    refused(run(bad), bad.startsWith("-") ? /unknown flag|host name/ : /must be a host name/);
  refused(run("example.com", "--selector", "bad_selector"), /DKIM selector/);
  refused(
    run("example.com", ...Array.from({ length: 11 }, (_, i) => ["--selector", `s${i}`]).flat()),
    /at most 10 DKIM selectors/,
  );
  refused(run("example.com", "--sel", "x"), /unknown flag --sel \(did you mean --selector\?\)/);
  refused(run("example.com", "--selector"), /--selector needs a value/);
});

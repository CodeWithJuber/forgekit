// discover-audit field data: the Chrome UX Report API, through an injected fetch only (never the
// network). The request shape, p75 ratings at the web.dev thresholds, the documented no-data
// answer, failures, and the API key kept out of every result and error.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CRUX_ENDPOINT, cruxFindings, cruxUrl, METRICS, rate } from "../src/discover_crux.js";

const KEY = "AIzaTEST-not-a-real-key-0123456789abcdef";
const METRIC_NAMES = [
  "largest_contentful_paint",
  "interaction_to_next_paint",
  "cumulative_layout_shift",
];

/** A fake fetch that records each call and answers with `reply(url, init)`. */
function fake(reply) {
  /** @type {{url: string, init: any}[]} */
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return reply(String(url), init);
  };
  return Object.assign(fn, { calls });
}
const answer = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
const record = (
  p75 = { lcp: 1800, inp: 120, cls: "0.05" },
  key = { origin: "https://example.com" },
) => {
  const metrics = {};
  for (const [id, name] of [
    ["lcp", "largest_contentful_paint"],
    ["inp", "interaction_to_next_paint"],
    ["cls", "cumulative_layout_shift"],
  ])
    if (p75[id] !== undefined)
      metrics[name] = {
        histogram: [{ start: 0, end: 1, density: 1 }],
        percentiles: { p75: p75[id] },
      };
  return {
    record: {
      key,
      metrics,
      collectionPeriod: {
        firstDate: { year: 2026, month: 10, day: 31 },
        lastDate: { year: 2026, month: 11, day: 27 },
      },
    },
  };
};
const NOT_FOUND = {
  error: { code: 404, message: "chrome ux report data not found", status: "NOT_FOUND" },
};
/** Everything a caller could print or log from a result or an error. */
const shown = (x) =>
  x instanceof Error ? `${x.message}\n${x.stack}\n${JSON.stringify(x)}` : JSON.stringify(x);
const noKey = (x) => assert.ok(!shown(x).includes(KEY), `the key leaked into: ${shown(x)}`);

test("the request: the documented endpoint, the key as a query parameter, origin or url in the body", async () => {
  const f = fake(() => answer(200, record()));
  const r = await cruxFindings({
    target: "https://example.com",
    formFactor: "phone",
    key: KEY,
    fetch: f,
  });
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  const u = new URL(url);
  assert.equal(`${u.origin}${u.pathname}`, CRUX_ENDPOINT);
  assert.equal(CRUX_ENDPOINT, "https://chromeuxreport.googleapis.com/v1/records:queryRecord");
  assert.equal(u.searchParams.get("key"), KEY);
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error", "a redirect is never followed");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body), {
    origin: "https://example.com",
    formFactor: "PHONE",
    metrics: METRIC_NAMES,
  });
  assert.ok(!init.body.includes(KEY), "the body carries no key");
  assert.equal(r.summary.scope, "origin");
  assert.equal(r.summary.status, "ok");

  const g = fake(() => answer(200, record()));
  const p = await cruxFindings({
    target: "https://example.com/pricing?plan=a#top",
    key: KEY,
    fetch: g,
  });
  assert.deepEqual(JSON.parse(g.calls[0].init.body), {
    url: "https://example.com/pricing?plan=a",
    metrics: METRIC_NAMES,
  });
  assert.equal(p.summary.scope, "url");
  assert.equal(p.summary.formFactor, null, "no form factor: all form factors");
});

test("ratings: good at the threshold, needs improvement past it, poor past the poor threshold", () => {
  const [lcp, inp, cls] = METRICS;
  assert.deepEqual(
    [lcp.good, lcp.poor, inp.good, inp.poor, cls.good, cls.poor],
    [2500, 4000, 200, 500, 0.1, 0.25],
  );
  const cases = [
    [lcp, 2500, "good"],
    [lcp, 2501, "needs improvement"],
    [lcp, 4000, "needs improvement"],
    [lcp, 4001, "poor"],
    [inp, 200, "good"],
    [inp, 201, "needs improvement"],
    [inp, 500, "needs improvement"],
    [inp, 501, "poor"],
    [cls, 0.1, "good"],
    [cls, 0.11, "needs improvement"],
    [cls, 0.25, "needs improvement"],
    [cls, 0.26, "poor"],
  ];
  for (const [m, v, want] of cases) assert.equal(rate(m, v), want, `${m.label} ${v}`);
});

test("field data: a metric that is not good is a warning; a good one is quiet; CLS arrives as a string", async () => {
  const f = fake(() => answer(200, record({ lcp: 2500, inp: 201, cls: "0.26" })));
  const r = await cruxFindings({
    target: "https://example.com",
    formFactor: "DESKTOP",
    key: KEY,
    fetch: f,
  });
  assert.deepEqual(r.summary.metrics, {
    lcp: { p75: 2500, rating: "good" },
    inp: { p75: 201, rating: "needs improvement" },
    cls: { p75: 0.26, rating: "poor" },
  });
  assert.deepEqual(r.summary.period, { first: "2026-10-31", last: "2026-11-27" });
  assert.equal(r.findings.length, 2);
  for (const f of r.findings) {
    assert.equal(f.level, "warn");
    assert.equal(f.pillar, "sxo");
    assert.equal(f.check, "field data");
  }
  const [inpF, clsF] = r.findings;
  assert.match(inpF.message, /^INP at the 75th percentile is 201 ms .*needs improvement/);
  assert.match(inpF.message, /good is 200 ms or less, poor is over 500 ms/);
  assert.equal(inpF.source, "https://web.dev/articles/inp");
  assert.match(clsF.message, /^CLS at the 75th percentile is 0\.26 .*poor/);
  assert.equal(clsF.source, "https://web.dev/articles/cls");
});

test("field data: a metric missing from the record is an info finding", async () => {
  const f = fake(() => answer(200, record({ lcp: 1200, cls: "0.00" })));
  const r = await cruxFindings({ target: "https://example.com", key: KEY, fetch: f });
  assert.equal(r.summary.metrics.inp, null);
  assert.equal(r.summary.metrics.cls.rating, "good");
  const [miss] = r.findings;
  assert.equal(r.findings.length, 1);
  assert.equal(miss.level, "info");
  assert.match(miss.message, /no INP data/);
});

test("no data: the documented 404 NOT_FOUND is an info finding, not an error", async () => {
  const f = fake(() => answer(404, NOT_FOUND));
  const r = await cruxFindings({ target: "https://tiny.example", key: KEY, fetch: f });
  assert.equal(r.summary.status, "no data");
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].level, "info");
  assert.equal(r.findings[0].pillar, "sxo");
  assert.match(r.findings[0].message, /no field data for https:\/\/tiny\.example/);
  assert.equal(r.findings[0].source, "https://developer.chrome.com/docs/crux/guides/crux-api");
});

test("failures: HTTP errors, a network failure, a timeout and a bad body are one error each", async () => {
  const run = async (reply, extra = {}) => {
    const r = await cruxFindings({
      target: "https://example.com",
      key: KEY,
      fetch: fake(reply),
      ...extra,
    });
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].level, "error");
    assert.equal(r.summary.status, "failed");
    noKey(r);
    return r.findings[0].message;
  };
  // The API echoing the key in its message must not carry it into the finding.
  const denied = await run(() =>
    answer(403, {
      error: { code: 403, message: `key ${KEY} is denied`, status: "PERMISSION_DENIED" },
    }),
  );
  assert.match(denied, /HTTP 403 \(PERMISSION_DENIED\)/);
  assert.match(
    await run(() => answer(429, { error: { status: "RESOURCE_EXHAUSTED" } })),
    /150 queries per minute/,
  );
  assert.match(await run(() => answer(404, "<html>not here</html>")), /HTTP 404/);
  assert.match(await run(() => answer(500, "")), /HTTP 500/);
  const down = await run((url) => {
    throw new TypeError(`fetch failed for ${url}`, {
      cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${url}`), { code: "ENOTFOUND" }),
    });
  });
  assert.match(down, /could not reach the Chrome UX Report API \(TypeError ENOTFOUND\)/);
  const slow = await run(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener("abort", () => reject(init.signal.reason)),
      ),
    { timeoutMs: 20 },
  );
  assert.match(slow, /did not answer within 20 ms/);
  assert.match(await run(() => answer(200, "<html>")), /not JSON/);
  assert.match(await run(() => answer(200, {})), /no record/);
});

test("the key never appears in a result, even when the target or the answer carries it", async () => {
  const echo = (url) => answer(200, record({ lcp: 9000, inp: 900, cls: "0.9" }, { url }));
  const r = await cruxFindings({
    target: `https://example.com/search?q=${KEY}`,
    key: KEY,
    fetch: fake(echo),
  });
  assert.equal(r.summary.scope, "url");
  assert.equal(r.findings.length, 3);
  noKey(r);
  assert.match(r.summary.target, /\[key\]/);
  noKey(
    await cruxFindings({
      target: "https://example.com",
      key: KEY,
      fetch: fake(() => answer(404, NOT_FOUND)),
    }),
  );
});

test("the key goes only to the documented host: any other endpoint is refused before fetch runs", async () => {
  for (const endpoint of [
    "https://evil.example/v1/records:queryRecord",
    "http://chromeuxreport.googleapis.com/v1/records:queryRecord",
    "https://chromeuxreport.googleapis.com.evil.example/v1/records:queryRecord",
    "https://chromeuxreport.googleapis.com:8443/v1/records:queryRecord",
    "https://user@chromeuxreport.googleapis.com/v1/records:queryRecord",
  ]) {
    const f = fake(() => answer(200, record()));
    await assert.rejects(
      cruxFindings({ target: "https://example.com", key: KEY, fetch: f, endpoint }),
      (err) => {
        assert.match(err.message, /sent only to https:\/\/chromeuxreport\.googleapis\.com/);
        noKey(err);
        return true;
      },
      endpoint,
    );
    assert.equal(f.calls.length, 0, `fetch ran for ${endpoint}`);
    assert.throws(
      () => cruxUrl(endpoint, KEY),
      (err) => {
        noKey(err);
        return true;
      },
    );
  }
  assert.equal(cruxUrl(CRUX_ENDPOINT, KEY).hostname, "chromeuxreport.googleapis.com");
});

test("bad input is refused before fetch runs, and the error never shows the key", async () => {
  const bad = [
    [{ target: "https://example.com" }, /API key/],
    [{ target: "https://example.com", key: "" }, /API key/],
    [{ target: "https://example.com", key: "short" }, /API key/],
    [{ target: "https://example.com", key: `${KEY} spaced` }, /API key/],
    [{ target: "not a url", key: KEY }, /not a URL/],
    [{ target: "ftp://example.com", key: KEY }, /http: or https:/],
    [{ target: "http://localhost:3000", key: KEY }, /public/],
    // A trailing dot names the same host and must not slip past the localhost check.
    [{ target: "http://localhost./", key: KEY }, /public/],
    [{ target: "http://intranet./", key: KEY }, /public/],
    [{ target: "http://intranet/", key: KEY }, /public/],
    [{ target: "http://10.0.0.5/", key: KEY }, /public/],
    [{ target: "http://[::1]/", key: KEY }, /public/],
    [{ target: "https://user:pw@example.com", key: KEY }, /user name or password/],
    [{ target: "https://example.com", key: KEY, formFactor: "watch" }, /PHONE, DESKTOP or TABLET/],
  ];
  for (const [input, want] of bad) {
    const f = fake(() => answer(200, record()));
    await assert.rejects(
      cruxFindings({ ...input, fetch: f }),
      (err) => {
        assert.match(err.message, want);
        noKey(err);
        return true;
      },
      JSON.stringify({ ...input, key: input.key ? "<set>" : input.key }),
    );
    assert.equal(f.calls.length, 0);
  }
});

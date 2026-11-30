// discover-audit field data (SXO): how fast real Chrome users found a site, from the Chrome UX
// Report (CrUX) API. One POST per call for an origin or a URL; the 75th percentile of LCP, INP
// and CLS is rated against web.dev's thresholds. The endpoint, the `key` query parameter, the
// body and the response fields are the ones developer.chrome.com documents (read on CHECKED).
// The API key belongs to the caller: it is sent only to the documented Google host, and no
// finding, summary or error ever carries it.
import { isIP } from "node:net";
import { isPrivateAddress } from "./discover_audit.js";

/** The date the sources below were read. */
export const CHECKED = "2026-11-30";
export const CRUX_HOST = "chromeuxreport.googleapis.com";
export const CRUX_ENDPOINT = `https://${CRUX_HOST}/v1/records:queryRecord`;
/** The documented form factors; none asks for all of them together. */
export const FORM_FACTORS = ["PHONE", "DESKTOP", "TABLET"];
/** Hand-set: how long to wait for the API before reporting a timeout. */
export const TIMEOUT_MS = 10_000;

const SRC = {
  api: "https://developer.chrome.com/docs/crux/api",
  guide: "https://developer.chrome.com/docs/crux/guides/crux-api",
};

/**
 * Good and poor thresholds at the 75th percentile. Good: https://web.dev/articles/vitals.
 * Poor: each metric's own web.dev page (LCP over 4.0 s, INP over 500 ms, CLS over 0.25).
 */
export const METRICS = [
  {
    id: "lcp",
    name: "largest_contentful_paint",
    label: "LCP",
    ms: true,
    good: 2500,
    poor: 4000,
    source: "https://web.dev/articles/lcp",
  },
  {
    id: "inp",
    name: "interaction_to_next_paint",
    label: "INP",
    ms: true,
    good: 200,
    poor: 500,
    source: "https://web.dev/articles/inp",
  },
  {
    id: "cls",
    name: "cumulative_layout_shift",
    label: "CLS",
    ms: false,
    good: 0.1,
    poor: 0.25,
    source: "https://web.dev/articles/cls",
  },
];

/** "good" at or below the good threshold, "poor" above the poor one, else "needs improvement". */
export function rate(metric, p75) {
  return p75 <= metric.good ? "good" : p75 <= metric.poor ? "needs improvement" : "poor";
}

/** The key may travel only over HTTPS, to the documented host, on its default port. */
const sendable = (u) =>
  u.protocol === "https:" && u.hostname === CRUX_HOST && !u.port && !u.username && !u.password;

/**
 * The request URL with the key, built only after the endpoint passed the host check.
 * @param {string} endpoint
 * @param {string} key
 */
export function cruxUrl(endpoint, key) {
  let u;
  try {
    u = new URL(String(endpoint));
  } catch (err) {
    throw new Error(`the Chrome UX Report endpoint is not a URL (${err?.name ?? "Error"})`);
  }
  if (!sendable(u))
    throw new Error(
      `the Chrome UX Report key is sent only to https://${CRUX_HOST}; refusing ${u.protocol}//${u.host}${u.username || u.password ? " with a user name" : ""}`,
    );
  u.searchParams.set("key", key);
  return u;
}

/** The body's url_pattern: a bare origin asks for origin data, anything else for that page. */
function targetOf(target) {
  let u;
  try {
    u = new URL(String(target ?? "").trim());
  } catch {
    // The text is not echoed: it is the caller's input, and it could hold anything.
    throw new Error("the target is not a URL; give one such as https://example.com");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new Error(`the target must be an http: or https: URL, not ${u.protocol}`);
  if (u.username || u.password)
    throw new Error("the target must not carry a user name or password; it is sent to Google");
  // A trailing dot names the same host ("localhost." is localhost), so it must not dodge the check.
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  // CrUX holds only public sites, and sending an internal host name to Google tells it nothing
  // useful while revealing the name.
  const local =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    (isIP(host) ? isPrivateAddress(host) : !host.includes("."));
  if (local) throw new Error(`field data exists only for public sites; ${host} is not public`);
  if (u.pathname === "/" && !u.search) return { scope: "origin", value: u.origin };
  return { scope: "url", value: `${u.origin}${u.pathname}${u.search}` };
}

/** A value from an answer or an exception, kept only when it is one plain word. */
const word = (x, re) => (typeof x === "string" && re.test(x) ? x : null);
const UPPER = /^[A-Z][A-Z0-9_]{1,40}$/;

/** An exception as its name and code, never its message, which may hold the request URL. */
function describe(err) {
  const name = word(err?.name, /^[A-Za-z]{1,40}$/) ?? "Error";
  const code = word(err?.cause?.code, UPPER) ?? word(err?.code, UPPER);
  return code ? `${name} ${code}` : name;
}

/** Every string in `value` with the key (raw or URL-encoded) replaced by [key]. */
function redact(value, key) {
  const forms = [...new Set([key, encodeURIComponent(key)])];
  const walk = (v) => {
    if (typeof v === "string") return forms.reduce((s, k) => s.split(k).join("[key]"), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

const day = (d) =>
  d && [d.year, d.month, d.day].every(Number.isInteger)
    ? `${String(d.year).padStart(4, "0")}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`
    : null;

/**
 * Field data for an origin or URL from the Chrome UX Report API.
 * @param {{target: string, formFactor?: string|null, key: string, fetch?: Function, endpoint?: string, timeoutMs?: number}} o
 */
export async function cruxFindings({
  target,
  formFactor = null,
  key,
  fetch: fetchFn = globalThis.fetch,
  endpoint = CRUX_ENDPOINT,
  timeoutMs = TIMEOUT_MS,
}) {
  // A Google API key is 39 printable characters; the range only rules out an empty or mangled
  // value (and makes redaction safe: a one-letter key would blank every message).
  if (typeof key !== "string" || !/^[\x21-\x7e]{8,256}$/.test(key))
    throw new Error(
      "a Chrome UX Report API key is needed: 8 to 256 printable characters, no spaces",
    );
  const ff = formFactor == null || formFactor === "" ? null : String(formFactor).toUpperCase();
  if (ff !== null && !FORM_FACTORS.includes(ff))
    throw new Error("formFactor is PHONE, DESKTOP or TABLET, or none for all form factors");
  if (typeof fetchFn !== "function") throw new Error("no fetch function to call the API with");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error("timeoutMs is a number of milliseconds above 0");
  let t;
  try {
    t = targetOf(target);
  } catch (err) {
    throw new Error(redact(err.message, key));
  }
  const url = cruxUrl(endpoint, key);

  const device =
    ff === null
      ? " (all form factors)"
      : ` on ${{ PHONE: "phones", DESKTOP: "desktops", TABLET: "tablets" }[ff]}`;
  /** @type {{level: "error"|"warn"|"info", check: string, message: string, source: string, pillar: "sxo"}[]} */
  const findings = [];
  const add = (level, message, source) =>
    findings.push({ level, check: "field data", message, source, pillar: "sxo" });
  const summary = {
    target: t.value,
    scope: t.scope,
    formFactor: ff,
    status: "ok",
    metrics: { lcp: null, inp: null, cls: null },
    period: null,
  };
  const done = () => redact({ findings, summary }, key);
  const failed = (message) => {
    summary.status = "failed";
    add("error", message, SRC.api);
    return done();
  };

  const body = JSON.stringify({
    [t.scope]: t.value,
    ...(ff ? { formFactor: ff } : {}),
    metrics: METRICS.map((m) => m.name),
  });
  // Checked again on the exact string handed to fetch, so no later edit can send the key
  // elsewhere. Redirects are refused, so the request cannot land on another host either.
  const href = url.href;
  if (!sendable(new URL(href))) throw new Error(`refusing to send the key outside ${CRUX_HOST}`);
  // A plain timer, not AbortSignal.timeout(): that one's timer is unref'd, so a request that
  // holds no socket open (a stalled fetch, an injected one) let the process exit before the
  // timeout fired and the call never settled. This timer keeps it alive and is always cleared.
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(
    () => controller.abort(new DOMException("timed out", "TimeoutError")),
    timeoutMs,
  );
  const timedOut = (err) =>
    err?.name === "TimeoutError" || (signal.aborted && signal.reason?.name === "TimeoutError");
  let res;
  let text;
  try {
    res = await fetchFn(href, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    });
    text = await res.text();
  } catch (err) {
    return failed(
      timedOut(err)
        ? `the Chrome UX Report API did not answer within ${timeoutMs} ms`
        : `could not reach the Chrome UX Report API (${describe(err)})`,
    );
  } finally {
    clearTimeout(timer);
  }
  const status = Number(res?.status);
  let json = null;
  let parsed = true;
  try {
    json = JSON.parse(String(text));
  } catch {
    parsed = false;
  }
  const apiStatus = word(json?.error?.status, UPPER);

  // The documented answer when CrUX has no data: HTTP 404, error.status NOT_FOUND.
  if (status === 404 && apiStatus === "NOT_FOUND") {
    summary.status = "no data";
    add(
      "info",
      `the Chrome UX Report has no field data for ${t.value}${device} (the API answered 404 NOT_FOUND), so there is nothing to rate.`,
      SRC.guide,
    );
    return done();
  }
  if (!(status >= 200 && status < 300)) {
    const hint =
      status === 429
        ? "; it allows 150 queries per minute per Google Cloud project"
        : status === 400 || status === 401 || status === 403
          ? "; check the API key"
          : "";
    return failed(
      `the Chrome UX Report API answered HTTP ${Number.isFinite(status) ? status : "?"}${apiStatus ? ` (${apiStatus})` : ""}${hint}`,
    );
  }
  if (!parsed)
    return failed(`the Chrome UX Report API answered HTTP ${status} with a body that is not JSON`);
  const rec = json?.record;
  if (!rec || typeof rec !== "object")
    return failed("the Chrome UX Report API answer has no record");

  const metrics = rec.metrics && typeof rec.metrics === "object" ? rec.metrics : {};
  const show = (m, v) => (m.ms ? `${v} ms` : String(v));
  for (const m of METRICS) {
    // p75 is an integer, or a string for CLS ("2 decimal place double encoded as string").
    const raw = metrics[m.name]?.percentiles?.p75;
    const v =
      typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
        ? Number(raw)
        : Number.NaN;
    if (!Number.isFinite(v)) {
      add(
        "info",
        `no ${m.label} data in the Chrome UX Report record for ${t.value}${device}.`,
        SRC.api,
      );
      continue;
    }
    const rating = rate(m, v);
    summary.metrics[m.id] = { p75: v, rating };
    if (rating !== "good")
      add(
        "warn",
        `${m.label} at the 75th percentile is ${show(m, v)} for ${t.value}${device}: ${rating} (good is ${show(m, m.good)} or less, poor is over ${show(m, m.poor)}).`,
        m.source,
      );
  }
  // The API page's prose names endDate while its JSON example uses lastDate; read both.
  const cp = rec.collectionPeriod;
  const first = day(cp?.firstDate);
  const last = day(cp?.lastDate ?? cp?.endDate);
  summary.period = first || last ? { first, last } : null;
  const order = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level]);
  return done();
}

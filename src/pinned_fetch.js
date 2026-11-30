// A fetch that connects only to addresses it has checked, for hosts that come from input (crawl
// links, a domain's MTA-STS policy host). fetch() resolves a name itself when it connects, so a
// check made before it can be raced: a rebinding DNS server answers a public address to the
// check and a private one to the connection. Here each request resolves the name once, refuses
// it when any answer is refused, and hands node:http / node:https a `lookup` that can answer
// only those addresses. The original name stays the Host header, the TLS server name (SNI) and
// the name the certificate is checked against. Every redirect hop is checked the same way.
// The resolver and the transport are injected in tests, so the tests run offline.
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { pipeline, Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isPrivateAddress } from "./discover_audit.js";

/**
 * Redirects followed in "follow" mode. Fetch Standard §4.5 HTTP-redirect fetch, step 7: "If
 * request's redirect count is 20, then return a network error."
 * https://fetch.spec.whatwg.org/#http-redirect-fetch (read 2026-11-30).
 */
export const MAX_REDIRECTS = 20;

/** The `code` of the error a refused address rejects with. */
export const ADDRESS_REFUSED = "ERR_ADDRESS_REFUSED";

/**
 * Request headers dropped when a followed redirect changes origin. The Fetch Standard drops
 * Authorization (§4.5 step 13, read 2026-11-30); Cookie and Proxy-Authorization carry
 * credentials the same way. Hand-set list.
 */
const CROSS_ORIGIN_DROP = ["authorization", "cookie", "proxy-authorization"];

/**
 * Sent when the caller sets none: what Node's own fetch sends (observed with Node v24.22.3
 * against a local server, 2026-11-30). Without Accept-Encoding a server may use any coding
 * (RFC 9110 §12.5.3), so naming the decoded ones keeps the answer readable.
 */
const DEFAULT_HEADERS = { accept: "*/*", "user-agent": "node", "accept-encoding": "gzip, deflate" };

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NULL_BODY = new Set([204, 205, 304]);
const DECODERS = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

/** @param {string} host */
const defaultResolve = (host) => dnsLookup(host, { all: true });

/** @param {any} options @param {(res: any) => void} onResponse */
const defaultTransport = (options, onResponse) =>
  (options.protocol === "https:" ? httpsRequest : httpRequest)(options, onResponse);

const refusal = (message) => Object.assign(new TypeError(message), { code: ADDRESS_REFUSED });
const networkError = (cause) => new TypeError("fetch failed", { cause });

/** An http(s) URL without credentials, or a TypeError. */
function parseUrl(text, base) {
  let u;
  try {
    u = new URL(text, base);
  } catch (err) {
    throw new TypeError("not a valid URL", { cause: err });
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new TypeError(`only http and https URLs are fetched, not ${u.protocol}`);
  if (u.username || u.password) throw new TypeError("a URL with credentials is not fetched");
  return u;
}

/**
 * The checked addresses of `host` (no brackets): one resolution, every answer an IP address and
 * none refused. An IP literal is checked as it is, without DNS.
 * @returns {Promise<{address: string, family: number}[]>}
 */
async function checkedAddresses(host, resolve, refuse) {
  const literal = isIP(host) !== 0;
  let answers;
  if (literal) answers = [{ address: host }];
  else {
    try {
      answers = await resolve(host);
    } catch (err) {
      throw networkError(err);
    }
  }
  if (!Array.isArray(answers) || answers.length === 0)
    throw networkError(Object.assign(new Error(`${host} has no address`), { code: "ENOTFOUND" }));
  const out = [];
  for (const answer of answers) {
    const address = typeof answer === "string" ? answer : answer?.address;
    const family = typeof address === "string" ? isIP(address) : 0;
    // Fail closed: an answer that is not an address cannot be checked.
    if (!family) throw refusal(`refused: ${host} answered something that is not an IP address`);
    if (refuse(address))
      throw refusal(
        `refused: ${host} ${literal ? "is" : "resolves to"} a private or reserved address (${address})`,
      );
    out.push({ address, family });
  }
  return out;
}

/**
 * A dns.lookup-shaped function that answers only `addrs`, and only for `host`. Node asks with
 * `all: true` when autoSelectFamily is on (the default since Node 20) and then tries each
 * address; https://nodejs.org/api/net.html#socketconnectoptions-connectlistener (read 2026-11-30).
 */
function pinnedLookup(host, addrs) {
  return (name, options, callback) => {
    const cb = typeof options === "function" ? options : callback;
    const o = typeof options === "object" && options !== null ? options : {};
    const raw = typeof options === "number" ? options : o.family;
    const family = raw === "IPv4" ? 4 : raw === "IPv6" ? 6 : raw;
    let list = name === host ? addrs : [];
    if (family === 4 || family === 6) list = list.filter((a) => a.family === family);
    process.nextTick(() => {
      if (!list.length)
        cb(Object.assign(new Error(`no checked address for ${name}`), { code: "ENOTFOUND" }));
      else if (o.all)
        cb(
          null,
          list.map((a) => ({ address: a.address, family: a.family })),
        );
      else cb(null, list[0].address, list[0].family);
    });
  };
}

/** The body with its content codings undone, or as it came when one is unknown. */
function decoded(message, coding) {
  const codings = String(coding ?? "")
    .toLowerCase()
    .split(",")
    .map((c) => c.trim())
    .filter((c) => c && c !== "identity");
  if (!codings.length || !codings.every((c) => Object.hasOwn(DECODERS, c))) return message;
  /** @type {any[]} */
  const stages = codings.reverse().map((c) => DECODERS[c]());
  // An error in any stage destroys the last one, which errors the body the caller reads.
  return /** @type {any} */ (pipeline)(message, ...stages, () => {});
}

/** The node:http response as a WHATWG Response. */
function toResponse(message, url, method) {
  const status = message.statusCode;
  if (!Number.isInteger(status) || status < 200 || status > 599)
    throw new TypeError(`invalid HTTP status ${status}`);
  const headers = new Headers();
  const raw = Array.isArray(message.rawHeaders)
    ? message.rawHeaders
    : Object.entries(message.headers ?? {}).flatMap(([k, v]) =>
        Array.isArray(v) ? v.flatMap((x) => [k, x]) : [k, v],
      );
  for (let i = 0; i + 1 < raw.length; i += 2) headers.append(raw[i], String(raw[i + 1]));
  const empty = method === "HEAD" || NULL_BODY.has(status);
  if (empty) message.resume();
  /** @type {any} */
  const body = empty ? null : Readable.toWeb(decoded(message, headers.get("content-encoding")));
  const response = new Response(body, {
    status,
    statusText: message.statusMessage ?? "",
    headers,
  });
  Object.defineProperty(response, "url", { value: url.href });
  return response;
}

/** Abort waiting on `promise` when `signal` aborts. */
function untilAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** One request to the checked addresses of `url`'s host. */
function send(url, method, headers, host, addrs, signal, transport) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const tls = url.protocol === "https:";
    const outgoing = Object.fromEntries(headers);
    outgoing.host = url.host;
    /** @type {any} */
    const options = {
      protocol: url.protocol,
      hostname: host,
      port: url.port ? Number(url.port) : tls ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method,
      headers: outgoing,
      // A pooled socket may have been opened by another caller to an unchecked address.
      agent: false,
      lookup: pinnedLookup(host, addrs),
    };
    // RFC 6066 §3: "Literal IPv4 and IPv6 addresses are not permitted in "HostName"."
    // https://www.rfc-editor.org/rfc/rfc6066.html (read 2026-11-30). Node checks the certificate
    // against servername when it is set (https://nodejs.org/api/tls.html, read 2026-11-30).
    if (tls && !isIP(host)) options.servername = host;
    let settled = false;
    let message = null;
    let req = null;
    const release = () => signal?.removeEventListener("abort", onAbort);
    const fail = (err) => {
      release();
      if (settled) return;
      settled = true;
      reject(err);
    };
    function onAbort() {
      req?.destroy(signal.reason);
      message?.destroy(signal.reason);
      fail(signal.reason);
    }
    try {
      req = transport(options, (res) => {
        message = res;
        res.once("close", release);
        let response;
        try {
          response = toResponse(res, url, method);
        } catch (err) {
          res.destroy();
          return fail(err);
        }
        settled = true;
        resolve(response);
      });
    } catch (err) {
      return fail(networkError(err));
    }
    req.on("error", (err) => fail(networkError(err)));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.end();
  });
}

/**
 * A fetch-shaped function `(url, init) => Promise<Response>` that connects only to checked
 * addresses. `init` takes `method` (GET or HEAD), `headers`, `redirect` ("follow", "manual" or
 * "error") and `signal`; there is no request body.
 * @param {{resolve?: (host: string) => Promise<any>, refuse?: (ip: string) => boolean,
 *   transport?: (options: any, onResponse: (res: any) => void) => any}} [deps]
 *   `resolve` answers `[{address}]` (default `dns.lookup` with `all: true`); `refuse` says
 *   which addresses are never connected to (default: private and reserved space); `transport`
 *   is `http.request`-shaped (default: node:http or node:https by protocol).
 */
export function createPinnedFetch({
  resolve = defaultResolve,
  refuse = isPrivateAddress,
  transport = defaultTransport,
} = {}) {
  /**
   * @param {string|URL} input
   * @param {{method?: string, headers?: any, body?: any, redirect?: string, signal?: AbortSignal|null}} [init]
   * @returns {Promise<Response>}
   */
  return async function pinnedFetch(input, init = {}) {
    const method = String(init.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD")
      throw new TypeError(`the pinned fetch sends GET and HEAD only, not ${method}`);
    if (init.body !== undefined && init.body !== null)
      throw new TypeError("the pinned fetch sends no request body");
    const mode = init.redirect ?? "follow";
    if (mode !== "follow" && mode !== "manual" && mode !== "error")
      throw new TypeError(`unknown redirect mode ${mode}`);
    const signal = init.signal ?? null;
    const headers = new Headers(init.headers ?? undefined);
    for (const [k, v] of Object.entries(DEFAULT_HEADERS)) if (!headers.has(k)) headers.set(k, v);
    let url = parseUrl(String(input));
    for (let hops = 0; ; hops++) {
      signal?.throwIfAborted();
      const host = url.hostname.replace(/^\[|\]$/g, "");
      const addrs = await untilAborted(checkedAddresses(host, resolve, refuse), signal);
      const res = await send(url, method, headers, host, addrs, signal, transport);
      const location = res.headers.get("location");
      if (mode === "manual" || !REDIRECTS.has(res.status) || location === null) return res;
      // Releasing the body may reject once it is already closed; that is not a failure here.
      await res.body?.cancel().then(undefined, (err) => err);
      if (mode === "error") throw new TypeError(`${url.origin} answered with a redirect`);
      if (hops >= MAX_REDIRECTS) throw new TypeError(`more than ${MAX_REDIRECTS} redirects`);
      const next = parseUrl(location, url);
      if (next.origin !== url.origin) for (const h of CROSS_ORIGIN_DROP) headers.delete(h);
      url = next;
    }
  };
}

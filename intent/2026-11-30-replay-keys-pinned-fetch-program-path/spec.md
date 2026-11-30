# Spec: Replay keys, DNS-pinned fetch, harness program path

## Requirements

- **FR-001**: `unflatten()` in `src/replay/tokens.js` never changes any prototype. After
  `unflatten(flatten(JSON.parse('{"__proto__":{"forgeReviewPolluted":"yes"}}')))`,
  `({}).forgeReviewPolluted` is `undefined`, in a fresh process. The same holds for paths that
  go through `constructor` and `prototype`. Measured by `test/replay_tokens_safety.test.js`.
- **FR-002**: `unflatten(flatten(x))` deep-equals `x` for JSON values whose keys include
  `__proto__`, `constructor` and `prototype`: such a key comes back as an own, enumerable data
  property, exactly as `JSON.parse` makes it. Existing replay behaviour is unchanged. Measured
  by `test/replay_tokens_safety.test.js` and `test/replay.test.js`.
- **FR-003**: A new module `src/pinned_fetch.js` exports `createPinnedFetch({resolve, refuse,
  transport})`, which returns a fetch-shaped function `(url, init) => Promise<Response>`. Per
  request it resolves the host once (an IP literal is not resolved), refuses the request when
  any answer is refused by `refuse` (default: `isPrivateAddress` from `src/discover_audit.js`,
  the repository's existing classifier) or is not an IP address, and connects with
  `node:http` / `node:https` `request` and a `lookup` that returns only those checked
  addresses. A refusal rejects with code `ERR_ADDRESS_REFUSED` and opens no connection.
  Measured by `test/pinned_fetch.test.js`.
- **FR-004**: A resolver that answers a public address on its first call and `127.0.0.1` on
  its second never lets a request reach a local server: the connection uses the first answer,
  and the resolver is called once per request. Measured by `test/pinned_fetch.test.js`
  (recording transport and real sockets) and `test/crawl.test.js` (real local server).
- **FR-005**: The original host name is the `Host` header (with the port when it is not the
  default), the TLS SNI `servername` (not set for an IP literal, RFC 6066 §3) and the name the
  certificate is checked against; certificate checks are never turned off. Measured by a
  recording transport and by reading the TLS ClientHello on a local TCP server.
- **FR-006**: Redirects: `redirect: "manual"` returns the 3xx response; `"error"` rejects;
  `"follow"` (the default) checks every hop again (resolve, refuse, pin), follows at most
  `MAX_REDIRECTS` (20) hops, refuses a non-http(s) target, and drops `authorization`, `cookie`
  and `proxy-authorization` when the origin changes. A redirect to a private address is
  refused. Measured by `test/pinned_fetch.test.js`.
- **FR-007**: The pinned fetch behaves like `fetch()` for the callers' use: GET and HEAD only,
  no request body; `signal` aborts the lookup, the request and the body; status, status text,
  headers and a streamed body; gzip, deflate and br content codings decoded (no body for HEAD,
  204, 205 and 304); the same default `accept`, `user-agent` and `accept-encoding` request
  headers Node's fetch sends when the caller sets none; network errors reject as
  `TypeError("fetch failed")` with the system error as `cause`. Measured by
  `test/pinned_fetch.test.js`.
- **FR-008**: `crawl()` uses the pinned fetch when no `fetchImpl` is given, resolving through
  `opts.lookup` when given, else `dns.lookup`. A crawl started on a public host refuses private
  addresses at connection time too; a crawl started on a private host stays unlimited.
  `fetchImpl` and `lookup` keep their current meaning. Measured by `test/crawl.test.js` (the
  existing end-to-end tests now run through the pinned fetch, plus a rebinding test and a
  pinning test).
- **FR-009**: `mailAudit()` fetches the MTA-STS policy through the pinned fetch when no
  `fetch` is given, pinned to exactly the A/AAAA addresses it already checked through its
  resolver, so `getaddrinfo` is never asked again. An injected `fetch` is used as before. A new
  `transport` option (for tests) is passed to the pinned fetch. Measured by
  `test/mail_audit.test.js`.
- **FR-010**: `installedHarnessProgram()` returns the PATH entry (for example `/usr/bin/git`,
  which may be a link) instead of its real path, after checking that neither the entry, its
  directory nor its real target is inside a workspace and that the target is an executable
  file. A dispatcher that fails unless invoked as `git`, linked as `git` on a temporary PATH,
  then runs. Measured by `test/harness_program_path.test.js` (skipped on Windows, where the
  test cannot make a shebang script runnable through a link).

- **FR-011**: When a proxy is configured for a request — `NODE_USE_ENV_PROXY` set to any value
  but empty, `0`, `false`, `no` or `off`, or `HTTPS_PROXY`/`https_proxy` (https URLs) or
  `HTTP_PROXY`/`http_proxy` (http URLs) non-empty — and the host is not excluded by `NO_PROXY`
  (`no_proxy` wins when both are set), the pinned fetch refuses it before any DNS lookup or
  connection with a TypeError whose `code` is `ERR_PROXY_UNSUPPORTED` and whose `variables`
  lists the variable names. The message says DNS pinning cannot apply through a proxy and how
  to proceed (unset the variables for this command, or add the host to `NO_PROXY`). It never
  falls back to an unpinned fetch and never prints a variable's value. Every redirect hop is
  judged again. `NO_PROXY`: comma-separated, case-insensitive; `*` matches all; a name matches
  itself and its subdomains (`.name` and `*.name` alike); an IP matches only itself; `name:port`
  matches only that port. `crawl()` reports the refusal in `failed[]`; `mailAudit()` reports a
  warning (not an error: the domain is not at fault) and leaves the policy "not fetched".
  Measured by `test/pinned_fetch.test.js`, `test/crawl.test.js` and `test/mail_audit.test.js`.
- **FR-012**: The pinned fetch has no built-in timeout; its module header says callers must pass
  an `AbortSignal`, which covers the lookup, the connection and the body (crawl and mail-audit
  do). Measured by the abort tests in `test/pinned_fetch.test.js`.

## Design

**FR-001/002.** Assign with `Object.defineProperty(obj, key, {value, writable: true,
enumerable: true, configurable: true})` and test for an existing container with
`Object.hasOwn`, so an inherited `__proto__` or `constructor` is never walked into. Containers
stay plain objects and arrays. Rejected alternatives: throwing on prototype keys would make
`instantiate()` (and through it the replay engine) throw on a recorded argument `JSON.parse`
accepts, and `src/replay/induce.js` is outside this unit; null-prototype containers would make
the instantiated arguments differ from the recorded ones under `assert.deepStrictEqual` and
break callers that use `Object.prototype` methods on them. With own-property definition the
round trip is lossless and no caller needs to handle a new error.

**FR-003..007.** `createPinnedFetch` resolves with `dns.promises.lookup(host, {all: true})` by
default. It calls `transport(options, onResponse)` (default: `node:http` or `node:https`
`request`) with `hostname` set to the original name, `headers.host` set to `url.host`,
`servername` set to the name for https (unless an IP literal), `agent: false` (no reuse of a
socket opened by someone else) and `lookup` answering only the checked addresses (all of them
when Node asks with `all: true`, which it does when `autoSelectFamily` is on, the default since
Node 20; the first otherwise; filtered by `family` when one is asked for). Node checks the
certificate against `servername` when set (tls docs). The response becomes a WHATWG `Response`
from `Readable.toWeb` of the (decoded) message, with `url` set to the final URL.

**FR-008.** `crawl()` builds its pinned fetch after it knows whether the start host is private:
`refuse` is `() => false` for a private start, else the default classifier. Its own
`privateAddress` pre-check and `skipped.private` counting are unchanged; the connection-time
check uses `isPrivateAddress`, which covers everything `privateAddress` does plus NAT64, 6to4,
192.0.0.0/16, 198.18.0.0/15 and unreadable answers, so a host that passes the pre-check but
fails the connection check is recorded as a failed request with a "refused" message.

**FR-009.** `checkMtaSts()` passes the pinned fetch a resolver that returns the addresses it
already checked. The source comment that named the DNS-rebinding gap is replaced; the review
test that pinned that comment is replaced by a behavioural test of the pinning.

**FR-010.** Return `candidate` instead of `binary`. The realpath checks stay as they are.

## Sources (read 2026-11-30)

- Node.js `http.request` options `hostname`, `lookup`, `setHost`, and `agent: false` ("Use
  `agent: false` to avoid connection reuse"): https://nodejs.org/api/http.html (v26.13.1 docs).
- Node.js `socket.connect` `autoSelectFamily`: "The `all` option passed to lookup is set to
  `true`"; default true since v20.0.0: https://nodejs.org/api/net.html.
- Node.js `tls.connect` `servername` ("must be a host name, and not an IP address") and
  `checkServerIdentity` (checks "the provided `servername` when explicitly set"):
  https://nodejs.org/api/tls.html.
- RFC 6066 §3: "Literal IPv4 and IPv6 addresses are not permitted in "HostName"."
  https://www.rfc-editor.org/rfc/rfc6066.html.
- Fetch Standard §4.5 HTTP-redirect fetch, step 7 "If request's redirect count is 20, then
  return a network error." and step 13 (Authorization removed on a cross-origin redirect):
  https://fetch.spec.whatwg.org/ (Last Updated 30 November 2026).
- RFC 9110 §12.5.3: "If no Accept-Encoding header field is in the request, any content coding
  is considered acceptable by the user agent." https://www.rfc-editor.org/rfc/rfc9110.html.
- Node.js "Built-in Proxy Support" (`HTTP_PROXY`/`http_proxy`, `HTTPS_PROXY`/`https_proxy`,
  `NO_PROXY`/`no_proxy`, lower case wins; `NODE_USE_ENV_PROXY=1`; `NO_PROXY` entries `*`,
  `example.com` "Exact host name match", `.example.com`, `*.example.com`, IP, IP range,
  `example.com:8080`): https://nodejs.org/api/http.html (v26.13.1 docs).
- curl `CURLOPT_NOPROXY` (same format as `NO_PROXY`): "Each name in this list is matched as
  either a domain which contains the hostname, or the hostname itself"; a single `*` matches all
  hosts; IPv6 without brackets; CIDR since 7.86.0: https://curl.se/libcurl/c/CURLOPT_NOPROXY.html.
  Where Node and curl differ (a plain `name`: exact in Node, subdomains too in curl), curl's
  wider reading is used. CIDR blocks and address ranges are not read and match nothing, so such
  a host is refused rather than sent direct by mistake.
- Node's fetch default request headers (`accept: */*`, `user-agent: node`,
  `accept-encoding: gzip, deflate`): observed with Node v24.22.3 against a local server on
  2026-11-30, not from a document.

## Areas of concern

- A host whose answers mix public and private addresses is refused, as both callers do today.
- `agent: false` means no keep-alive between crawl requests to one host: a new TCP and TLS
  connection per request. The crawler is rate-limited per host, so the cost is small; reusing a
  pooled socket that another caller opened to an unchecked address would defeat the pin.
- Python: returning the PATH entry means a `python3` that is a link inside a virtual
  environment outside the workspace now runs as that environment's interpreter, which is what
  typing `python3` would do; before, the base interpreter ran. Workspace venvs stay excluded.
- Time-of-check to time-of-use: the PATH entry is spawned by name, so its link could be
  changed after the check; the same was true of the real target before, and both live outside
  the workspace.
- The real-socket SNI test reads the ClientHello only; a full certificate check needs a
  certificate the test cannot make without a dependency, so the option checks are asserted on
  the transport instead.
- `mailAudit` gains a `transport` option; the CLI never passes it.
- An HTTP proxy cannot carry a pinned request (the proxy resolves the name itself). A request
  a configured proxy would carry is refused with `ERR_PROXY_UNSUPPORTED` (FR-011), not sent
  direct and not sent unpinned. `NODE_USE_ENV_PROXY` alone (no proxy URL) also refuses, as the
  review asked; Node itself would then connect direct. `ALL_PROXY` is not read (Node does not).
- On Windows `process.env` is case-insensitive, so the message may name both spellings of one
  variable.

## Clarifications

- 2026-11-30: Q Throw on prototype keys or keep them? → A Keep them as own properties
  (lossless, no new error path); see Design.
- 2026-11-30 (review follow-up): Q What happens when a proxy is configured? → A Refuse with
  `ERR_PROXY_UNSUPPORTED` and say how to proceed; never fall back. Q Socket idle timeout or a
  documented AbortSignal? → A Documented AbortSignal (FR-012); both callers pass one.
- 2026-11-30: Q Which address classifier? → A `isPrivateAddress` in `src/discover_audit.js`
  (already used by `src/mail_audit.js`, fails closed on unreadable input); `crawl()` keeps
  `privateAddress` for its pre-check.

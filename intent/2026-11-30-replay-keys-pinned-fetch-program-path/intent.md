---
title: Replay keys, DNS-pinned fetch, harness program path
source: review
status: draft
date: 2026-11-30
---

# Replay keys, DNS-pinned fetch, harness program path

## Problem
Three findings from the 2026-11-30 external reviews, each checked against master 9dc5603:

1. `unflatten()` in `src/replay/tokens.js` walks and assigns path keys with plain property
   access. A recorded tool argument such as `{"__proto__": {"x": "yes"}}` (what `JSON.parse`
   gives) walks into `Object.prototype` and pollutes every object in the process; a
   `constructor` / `prototype` path does the same.
2. `crawl()` in `src/crawl.js` and the MTA-STS policy fetch in `src/mail_audit.js` resolve a
   host, refuse private addresses, then call `fetch()`, which resolves the name again. A
   rebinding DNS server can answer a public address to the check and a private one to the
   connection. `src/mail_audit.js` says so in a comment.
3. `installedHarnessProgram()` in `src/harness_python.js` returns the real path of the program
   found on PATH. When `git` is a link to a multi-call wrapper that dispatches on the name it
   was invoked by, the spawned wrapper sees its own file name and fails ("git: 'hatch-git' is
   not a git command"), which breaks `src/harness_spend.js` and `src/source_local.js`.

## Proposed outcome
1. `unflatten(flatten(x))` equals `x` for any JSON value, prototype keys included, and never
   changes a prototype.
2. A request that `crawl()` or the MTA-STS check makes connects only to an address that was
   checked for that request; a second DNS answer is never used. Redirect hops are checked again.
3. The harness spawns the PATH entry itself (the link), after the same workspace checks on its
   real target, so a multi-call `git` keeps its name.

## Affected users and systems
Users of the replay engine (`src/replay/`), `forge crawl`, `forge mail-audit` and the harness
features that spawn git or Python (`harness_spend`, `source_local`, `harness_verify`, cloud).
Code: `src/replay/tokens.js`, new `src/pinned_fetch.js`, `src/crawl.js`, `src/mail_audit.js`,
`src/harness_python.js`.

## Constraints
Zero runtime dependencies (Node built-ins only), ESM. Offline tests. Keep `crawl()`'s
`fetchImpl` and `lookup` options and `mailAudit()`'s `fetch` and `resolver` options working
as they do today. Keep body-size caps, timeouts and content-type handling unchanged.

## Open questions
none

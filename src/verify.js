// forge verify — the independent verification layer. Deterministic-first and
// cross-tool: it trusts the project's OWN tests (never a benchmark number) and
// reuses `atlas` to flag calls to symbols that exist nowhere in the codebase
// (a cheap, zero-LLM hallucination signal). It emits a provenance stamp so a
// reviewer reads WHAT was checked, not the authoring transcript.
import { execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { arch, availableParallelism, platform } from "node:os";
import { extname, join, posix } from "node:path";
import { build as buildAtlas, CODE_EXTS, has, isStale, load as loadAtlas } from "./atlas.js";
import { BRAND } from "./brand.js";
import { computeCodeState, git, verifyConfig } from "./code_state.js";
import { duplicateGate } from "./duplicate_gate.js";
import { evidenceKey, evidenceMac } from "./evidence_mac.js";
import {
  analyzeRecursiveTestRun,
  detectRunners,
  detectStack,
  matchesWorkspaceGlob,
  reachesWorkspace,
  scriptShellProblem,
} from "./stack.js";
import { assessTestIntegrity } from "./test_integrity.js";
import { stripXmlComments } from "./xml.js";

// The code-state fingerprint and the evidence MAC live in their own modules so the capture
// hook's session trail can use them without loading this file; every name moved there is
// still exported from here, as the same object.
export {
  BUILTIN_GENERATED,
  CODE_STATE_SCHEME,
  computeCodeState,
  verifyConfig,
  withVerificationGit,
} from "./code_state.js";
export { evidenceKey, evidenceMac } from "./evidence_mac.js";
// Shared call-site extractor — one source of truth with atlas.js (they used to duplicate this).
export { extractCalledSymbols } from "./extract.js";

import { extractCalledSymbols, importedBindings } from "./extract.js";

/** Pure: which called symbols are defined nowhere in the atlas (possible hallucinations). */
export function findUnknownSymbols(atlas, symbols) {
  return symbols.filter((s) => !has(atlas, s));
}

/** A whole-line comment (`//`, `/*`, ` * `, `#`): prose like "one comparator (see …)" is not a call. */
const isCommentLine = (line) => /^\s*(?:\/\/|\/\*|\*|#)/.test(line);

/** A path the symbol rules parse (src/atlas.js CODE_EXTS), so its text can contain calls. */
const isCodePath = (path) => CODE_EXTS.has(extname(path));

/**
 * The added text of source files only: `+` lines of a `--unified=0` diff whose file is code,
 * plus the bodies of untracked code files. Pure on the diff; reads untracked files.
 * @param {string} diff @param {string[]} untracked @param {string} root
 */
export function codeAdditions(diff, untracked, root) {
  const out = [];
  let code = false;
  // `+++ ` is a header only between `diff --git` and the first hunk: an added source line that
  // itself starts with "++ " also begins with `+++ ` inside a hunk.
  let header = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) header = true;
    else if (line.startsWith("@@")) header = false;
    else if (header && line.startsWith("+++ ")) {
      // A path with unusual characters is C-quoted (`+++ "b/na\303\257ve.js"`); only its
      // extension matters here, so the quotes and the destination prefix are dropped.
      const path = line
        .slice(4)
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .replace(/^b\//, "");
      code = path !== "/dev/null" && isCodePath(path);
    } else if (!header && code && line.startsWith("+") && !isCommentLine(line.slice(1)))
      out.push(line.slice(1));
  }
  for (const f of untracked) {
    if (!isCodePath(f)) continue;
    try {
      const body = readFileSync(join(root, f), "utf8").split("\n");
      out.push(body.filter((l) => !isCommentLine(l)).join("\n"));
    } catch {}
  }
  return out.join("\n");
}

/** The MAC a `verify` provenance stamp must carry to count as test evidence. It covers the
 *  verdict, the code state it is bound to (fingerprint scheme included, so a stamp minted
 *  under an older, weaker fingerprint no longer verifies) and the verifier run id. */
export const provenanceMac = (prov) =>
  evidenceMac([
    "verify",
    prov?.codeState?.scheme ?? "",
    prov?.tests?.status,
    prov?.codeState?.dirtyHash,
    prov?.codeState?.head,
    prov?.event?.runId ?? "",
  ]);

/**
 * A short public name for this profile's evidence key: an HMAC of a fixed label, so it
 * reveals nothing about the key. A receipt carries it next to its signature, which lets a
 * reviewer on another profile or machine tell "signed by a key I don't hold" from "modified
 * after minting". It is outside the MAC on purpose: it only changes the explanation, and a
 * forged one can at most turn REFUTED into UNVERIFIABLE, which is never accepted either.
 * @returns {string|null}
 */
export function signerId() {
  const key = evidenceKey();
  if (!key) return null;
  return createHmac("sha256", key).update("forge-evidence-signer-id").digest("hex").slice(0, 16);
}

/** Sign a provenance object in place (no-op when no key is available). */
export function signProvenance(prov) {
  const mac = provenanceMac(prov);
  if (mac) {
    prov.signature = mac;
    const signer = signerId();
    if (signer) prov.signer = signer;
  }
  return prov;
}

/**
 * Check someone else's verification claim: `forge verify --claim <receipt.json>`,
 * where the receipt is `forge verify --json` output. No re-run is needed when the
 * tree is unchanged — the MAC'd, fingerprint-bound stamp IS the evidence. A changed
 * tree cannot be confirmed or refuted from the receipt; it is STALE and must be
 * re-verified. The MAC key is per user, so a receipt from another profile or machine cannot
 * be checked here: when it names a signer that is not this profile's, it is UNVERIFIABLE
 * with that reason; a receipt with no signer name that fails the MAC is still REFUTED.
 * @param {any} receipt parsed `forge verify --json` output
 * @param {{cwd?: string}} [opts]
 * @returns {{verdict: "CONFIRMED"|"STALE"|"REFUTED"|"UNVERIFIABLE"|"INVALID", signature: "VALID"|"INVALID"|"UNAVAILABLE", tree: "MATCHED"|"CHANGED"|"UNKNOWN", claim: object|null, reason: string}}
 */
export function verifyClaim(receipt, { cwd = process.cwd() } = {}) {
  const prov = receipt?.provenance;
  /** @returns {{verdict: "CONFIRMED"|"STALE"|"REFUTED"|"UNVERIFIABLE"|"INVALID", signature: "VALID"|"INVALID"|"UNAVAILABLE", tree: "MATCHED"|"CHANGED"|"UNKNOWN", claim: object|null, reason: string}} */
  const noReceipt = (reason) => ({
    verdict: /** @type {const} */ ("INVALID"),
    signature: /** @type {const} */ ("INVALID"),
    tree: /** @type {const} */ ("UNKNOWN"),
    claim: null,
    reason,
  });
  if (!prov || typeof prov !== "object")
    return noReceipt("not a forge verify receipt: no provenance object");
  if (!prov.codeState || typeof prov.codeState !== "object")
    return noReceipt("not a forge verify receipt: no provenance.codeState fingerprint");
  if (typeof prov.signature !== "string" || !prov.signature)
    return noReceipt(
      "receipt carries no signature — it was hand-written, not minted by forge verify",
    );

  // 1. Authenticity: recompute the MAC over the receipt's own fields.
  /** @type {"VALID"|"INVALID"|"UNAVAILABLE"} */
  let signature = "INVALID";
  const key = evidenceKey();
  if (!key) {
    signature = "UNAVAILABLE";
  } else {
    const mac = provenanceMac(prov);
    try {
      if (
        mac &&
        mac.length === prov.signature.length &&
        timingSafeEqual(Buffer.from(mac, "utf8"), Buffer.from(prov.signature, "utf8"))
      ) {
        signature = "VALID";
      }
    } catch {
      signature = "INVALID";
    }
  }

  // 2. Freshness: does the current tree still match the fingerprinted one?
  const now = computeCodeState(cwd);
  const cs = prov.codeState;
  const tree =
    now.scheme === cs.scheme && now.head === cs.head && now.dirtyHash === cs.dirtyHash
      ? "MATCHED"
      : "CHANGED";

  const claim = {
    tests: prov.tests?.status ?? receipt?.tests?.status ?? "unknown",
    ok: receipt?.ok ?? null,
    runId: prov.event?.runId ?? null,
    finishedAt: prov.event?.finishedAt ?? null,
    verifierVersion: prov.event?.verifierVersion ?? null,
  };
  const where = claim.runId
    ? `run ${claim.runId}${claim.finishedAt ? ` (${claim.finishedAt})` : ""}`
    : "the receipt";

  // A receipt that names a signer other than this profile's key was minted elsewhere: this
  // machine cannot check that signature at all, which is not evidence against the claim.
  const local = signature === "INVALID" ? signerId() : null;
  const foreign =
    signature === "INVALID" &&
    typeof prov.signer === "string" &&
    /^[0-9a-f]{16}$/.test(prov.signer) &&
    local !== null &&
    prov.signer !== local;
  if (foreign) signature = "UNAVAILABLE";
  if (signature === "INVALID")
    return {
      verdict: "REFUTED",
      signature,
      tree,
      claim,
      reason: `signature does not verify — ${where} was modified after minting, or minted by a profile or machine whose receipts do not name their signer (the evidence key is per user). If it came from someone else, run \`forge verify\` here to check the tree yourself`,
    };
  if (tree === "CHANGED")
    return {
      verdict: "STALE",
      signature,
      tree,
      claim,
      reason: `tree changed since ${where} — the claim cannot be confirmed or refuted from this receipt; re-run \`forge verify\``,
    };
  if (foreign)
    return {
      verdict: "UNVERIFIABLE",
      signature,
      tree,
      claim,
      reason: `unknown signer on this machine — ${where} was signed by key ${prov.signer} and this profile signs as ${local}, so its signature cannot be checked here. The tree matches; run \`forge verify\` here to check it locally`,
    };
  if (signature === "UNAVAILABLE")
    return {
      verdict: "UNVERIFIABLE",
      signature,
      tree,
      claim,
      reason: `tree matches ${where}, but no local evidence key exists to check the signature — treat as unconfirmed`,
    };
  return {
    verdict: "CONFIRMED",
    signature,
    tree,
    claim,
    reason: `tree matches ${where}; signature valid; claimed tests status: ${claim.tests}`,
  };
}

// Run the project's OWN tests, driven off the stack detector (never a benchmark). The verdict
// is an honest four-state `status`:
//   PASS           — a real verifier ran and passed
//   FAIL           — a real verifier ran and failed
//   NOT_CONFIGURED — no test runner exists for this repo (nothing ran → NEVER ok)
//   INCOMPLETE     — a runner was expected but couldn't complete (timeout, executor binary
//                    missing, or no built-in executor for the detected command)
// The DETECTED runner is what actually executes (a pnpm/yarn/bun repo runs its own package
// manager, never a hardcoded `npm`), via the executor whitelist below — shell-free spawn of
// a known bin only, never npx (it can download arbitrary packages).
// `ran`/`passed` are kept for back-compat (consensus.js reads them). Bounded by a timeout
// (FORGE_VERIFY_TIMEOUT_MS, default 10 min) so a hanging test can't hang the gate.
/**
 * One executed (or attempted) suite's per-suite detail (HI-01/ME-02).
 * @typedef {object} SuiteResult
 * @property {string} label            human-readable runner command
 * @property {"PASS"|"FAIL"|"INCOMPLETE"} status
 * @property {string} [cwd]            where it ran, relative to the verified root ("." = root)
 * @property {string[]} [covers]       the package dirs this suite's verdict speaks for
 * @property {number|null} [exitCode]  process exit code (0 pass, non-zero fail, null if it never ran)
 * @property {string} [code]           spawn error code (ENOENT/EACCES/ENOEXEC/…) when it did not execute
 * @property {string} [signal]         terminating signal, if any
 * @property {boolean} [timedOut]      true when the suite was killed for exceeding the timeout
 * @property {string} [output]         tail of the suite's own output (failures)
 * @property {number} [durationMs]      observed elapsed milliseconds for an actual attempt
 * @property {ReturnType<typeof observedTestCounts>} [reportedCounts] counts printed by a recognized runner, or null
 * @property {{name: string, status: string}[]} [modules] per-module results a Maven or Gradle build printed, or per-package results of `go test`
 * @property {{count: number, names: string[]}} [failedTests] the `--- FAIL:` tests of a Go run (names capped at GO_FAILED_TEST_NAMES_CAP)
 */
/**
 * Which package dirs needed a verdict, and which got one (review F08). `required` is "." (the
 * root, when it declares a suite) plus every nested package that declares its own suite and is
 * not excluded; `covered` ran to a verdict (PASS/FAIL) by some suite; `uncovered` did not.
 * @typedef {object} SuiteCoverage
 * @property {string[]} required
 * @property {string[]} covered
 * @property {string[]} uncovered
 * @property {{path: string, reason: string}[]} excluded
 * @property {boolean} rootCoversWorkspaces  the root command runs every declared workspace
 * @property {Record<string, "measured"|"inferred"|"declared">} [basis]  what each required
 *   package's verdict rests on, weakest link: a suite ran there (measured), the root command
 *   was recognized as a recursive run reaching it (inferred), or `verify.workspaces: "root"`
 *   says so (declared)
 * @property {{tool: string, command: string}} [rootRun]  the recognized recursive root command
 * @property {{tool: string, command: string, reason: string}} [rootRunRefused]  a recognized
 *   recursive root command that is NOT credited (configuration or a cache narrows it, or the
 *   root suite does not run the script) — its members were measured instead
 * @property {string} [declared]             the declaration behind "declared" coverage
 * @property {boolean} [truncated]           the package scan was a sample (non-git fallback)
 */
/**
 * @typedef {object} VerifyTests
 * @property {boolean} ran
 * @property {boolean} [passed]
 * @property {"PASS"|"FAIL"|"INCOMPLETE"|"NOT_CONFIGURED"|"SUSPECT"} status
 * @property {string} [runner]
 * @property {boolean} [timedOut]
 * @property {string[]} [detected]
 * @property {SuiteResult[]} [executed]   every suite forge actually spawned, with its per-suite verdict
 * @property {string[]} [notExecuted]     labels of detected suites forge has no built-in executor for
 * @property {SuiteCoverage} [coverage]   which packages the verdict actually covers
 * @property {boolean} [mutated]          the code state changed while the suites ran (review F10)
 * @property {string[]} [unbound]         code the fingerprint could not bind — never a PASS (N05)
 * @property {string} [output]
 * @property {{reason: string, detail: string, fix: string}} [notConfigured]
 *   granular NOT_CONFIGURED (item 41): which subsystem is missing + the exact fix,
 *   instead of one coarse bucket
 */
// Bins forge is willing to execute directly. Everything else stays report-only.
const EXECUTORS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "pytest",
  "mvn",
  "./mvnw",
  "gradle",
  "./gradlew",
  "go",
]);
// Maven and Gradle, with or without the project's wrapper.
const JVM_BINS = new Set(["mvn", "./mvnw", "gradle", "./gradlew"]);
/** @param {{bin?: string}|undefined} r */
const isJvmRunner = (r) => JVM_BINS.has(r?.bin ?? "");
// A build's whole test output stays readable: Maven and Gradle print far past the 1 MiB
// execFileSync default, which turned a finished run into an ENOBUFS non-verdict.
const SUITE_MAX_BUFFER = 64 * 1024 * 1024;
// Fallback when a detectStack result has no `testRunners` field (older shape):
// rebuild descriptors from the command strings.
/** @param {string[]} cmds @returns {import("./stack.js").TestRunner[]} */
function parseRunnerStrings(cmds) {
  return cmds.map((c) => {
    const cmd = c.trim();
    const pm = /(^|\s)(npm|pnpm|yarn|bun)\s+test\b/.exec(cmd);
    if (pm) return { bin: pm[2], args: ["test"], label: `${pm[2]} test` };
    if (/\bpytest\b/.test(cmd)) return { bin: "pytest", args: ["-q"], label: "pytest -q" };
    return { label: cmd };
  });
}
// A `test` script that can never fail is not a verifier (review B7): `node --test || true`
// exits 0 whatever the tests do, so `forge verify` reported PASS and the Stop gate accepted
// it as evidence. Detect the failure-masking shapes and report INCOMPLETE — "the runner
// cannot produce a verdict" — instead of a PASS that proves nothing.
const MASKS_FAILURE = /(\|\||;)\s*(true\b|:\s*$|:\s|exit\s+0\b)|\|\|\s*echo\b|--passWithNoTests\b/;

/** The repo's `scripts.test` when it masks failure, else null. Pure w.r.t. the tree.
 *  @param {string} cwd @returns {string|null} */
export function maskedTestScript(cwd) {
  try {
    const script = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"))?.scripts?.test;
    return typeof script === "string" && MASKS_FAILURE.test(script) ? script : null;
  } catch {
    return null;
  }
}

/** Is this descriptor one forge can execute directly (whitelisted bin, and a
 *  package.json present for the package-manager runners)? Pure. */
function isExecutable(r, cwd) {
  if (!r?.bin || !EXECUTORS.has(r.bin)) return false;
  if (isJvmRunner(r))
    // On Windows the wrappers and the PATH installs are .cmd/.bat scripts, which Node runs
    // only through a shell, and verify never spawns one: those suites stay report-only there.
    return (
      process.platform !== "win32" &&
      ["pom.xml", "build.gradle", "build.gradle.kts"].some((f) => existsSync(join(cwd, f)))
    );
  // `go test ./...` runs in the module root, the directory that holds go.mod. go.exe needs no
  // shell, so this executor works on Windows too.
  if (r.bin === "go") return existsSync(join(cwd, "go.mod"));
  return r.bin === "pytest" || existsSync(join(cwd, "package.json"));
}

/**
 * Most failed Go test names kept for one suite (the count is always exact). Hand-set: enough
 * to name what broke in a reviewer's view, small enough that a mass failure stays readable.
 */
export const GO_FAILED_TEST_NAMES_CAP = 50;

// Go's own result lines, from its format strings (read 2026-11-30):
// cmd/go/internal/test/test.go — "ok  \t%s\t%s%s%s\n", "%sFAIL\t%s\t%s\n",
// "FAIL\t%s [build failed]\n", "FAIL\t%s [setup failed]\n", "?   \t%s\t[no test files]\n";
// testing/testing.go — "--- %s: %s (%s)\n", a subtest indented four spaces per level, and
// without -v only the FAIL lines are printed.
// https://raw.githubusercontent.com/golang/go/master/src/cmd/go/internal/test/test.go
// https://raw.githubusercontent.com/golang/go/master/src/testing/testing.go
const GO_OK = /^ok {2}\t(\S+)\t/;
const GO_FAIL = /^FAIL\t(\S+)(?:\t| \[(?:build|setup) failed\]$)/;
const GO_NO_TESTS = /^\? {3}\t(\S+)\t\[no test files\]$/;
// Matched after the indentation is skipped by hand: a quantified group over millions of spaces
// overflows the regex engine's backtrack stack.
const GO_TEST_FAIL = /^--- FAIL: (\S+) \(/;

/**
 * Per-package results and failed test names from `go test` output, so a reviewer sees which
 * package passed, failed or had no tests. Go prints no test total without -v, so no counts are
 * claimed (a partial count would read as complete). Pure, line by line — linear in the output.
 * `null` when no line has Go's own shape.
 * @param {unknown} stdout
 * @returns {{modules: {name: string, status: string}[], failedTests: {count: number, names: string[]}}|null}
 */
export function observedGoResult(stdout) {
  if (typeof stdout !== "string") return null;
  const modules = [];
  const names = [];
  let count = 0;
  for (const raw of stdout.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const pkg = GO_OK.exec(line) ?? GO_FAIL.exec(line) ?? GO_NO_TESTS.exec(line);
    if (pkg) {
      const status = line.startsWith("ok") ? "PASS" : line.startsWith("FAIL") ? "FAIL" : "NO-TESTS";
      modules.push({ name: pkg[1], status });
      continue;
    }
    let indent = 0;
    while (line.charCodeAt(indent) === 32) indent += 1;
    const failed = indent % 4 === 0 ? GO_TEST_FAIL.exec(line.slice(indent)) : null;
    if (failed) {
      count += 1;
      if (names.length < GO_FAILED_TEST_NAMES_CAP) names.push(failed[1]);
    }
  }
  return modules.length || count ? { modules, failedTests: { count, names } } : null;
}

/**
 * Per-module results and test counts from a Maven or Gradle run, so a reviewer sees which
 * module passed, failed or was skipped instead of one verdict for the whole build. Maven:
 * the Surefire summary lines (`Tests run: N, Failures: F, Errors: E, Skipped: S`, one per
 * module) and the reactor summary. Gradle (`--console=plain`): one `> Task :path:test` line
 * per project. Pure; `null` when nothing recognizable was printed.
 * @param {unknown} stdout @param {string} bin
 * @returns {{counts: {total:number, pass:number, fail:number, cancelled:number, skipped:number, todo:number}|null, modules: {name:string, status:string}[]}|null}
 */
export function observedJvmResult(stdout, bin) {
  if (typeof stdout !== "string") return null;
  const text = stdout.replaceAll("\r\n", "\n");
  const modules = [];
  let counts = null;
  if (bin === "mvn" || bin === "./mvnw") {
    let total = 0;
    let fail = 0;
    let skipped = 0;
    let seen = false;
    for (const m of text.matchAll(
      /^\[(?:INFO|WARNING|ERROR)\] Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)\s*$/gm,
    )) {
      seen = true;
      total += Number(m[1]);
      fail += Number(m[2]) + Number(m[3]);
      skipped += Number(m[4]);
    }
    if (seen)
      counts = { total, pass: total - fail - skipped, fail, cancelled: 0, skipped, todo: 0 };
    const at = text.indexOf("Reactor Summary");
    if (at >= 0) {
      const status = { SUCCESS: "PASS", FAILURE: "FAIL", SKIPPED: "SKIPPED" };
      for (const m of text
        .slice(at)
        .matchAll(/^\[INFO\] (\S.*?) \.{2,} ?(SUCCESS|FAILURE|SKIPPED)\b/gm))
        modules.push({ name: m[1].trim(), status: status[/** @type {"SUCCESS"} */ (m[2])] });
    }
  } else {
    const status = {
      FAILED: "FAIL",
      "UP-TO-DATE": "UP-TO-DATE",
      "FROM-CACHE": "UP-TO-DATE",
      "NO-SOURCE": "NO-TESTS",
      SKIPPED: "SKIPPED",
    };
    for (const m of text.matchAll(
      /^> Task (:(?:[\w.-]+:)*)test(?: (FAILED|UP-TO-DATE|FROM-CACHE|NO-SOURCE|SKIPPED))?\s*$/gm,
    )) {
      const name = m[1] === ":" ? "." : m[1].slice(1, -1).replaceAll(":", "/");
      modules.push({ name, status: m[2] ? status[/** @type {"FAILED"} */ (m[2])] : "PASS" });
    }
  }
  return counts || modules.length ? { counts, modules } : null;
}

/**
 * The module directories a Maven or Gradle root build runs itself: `<module>` entries of
 * the root pom (recursively, outside `<profiles>`, which may be inactive) and the projects
 * `include`d by settings.gradle(.kts). A root `mvn test` or `gradle test` covers these, so
 * verify does not run them again one by one, which fails on unbuilt sibling modules.
 * @param {string} root
 * @returns {Set<string>} posix paths relative to root
 */
export function jvmBuildModules(root) {
  const out = new Set();
  const read = (rel) => {
    try {
      return readFileSync(join(root, rel), "utf8");
    } catch {
      return null;
    }
  };
  const walk = (dir, depth) => {
    const pom = read(dir === "." ? "pom.xml" : `${dir}/pom.xml`);
    if (!pom || depth > 8) return;
    // Comments are removed the way an XML parser reads them (src/xml.js): a single regex
    // pass misreads `<!--` inside CDATA and can hide a real <module> that follows it.
    const body = stripXmlComments(pom).replace(/<profiles>[\s\S]*?<\/profiles>/g, "");
    for (const block of body.matchAll(/<modules>([\s\S]*?)<\/modules>/g))
      for (const m of block[1].matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)) {
        let rel = posix.normalize(posix.join(dir, m[1].replaceAll("\\", "/")));
        if (rel.endsWith(".xml")) rel = posix.dirname(rel);
        rel = rel.replace(/\/$/, "");
        if (!rel || rel === "." || rel.startsWith("..") || out.has(rel)) continue;
        out.add(rel);
        walk(rel, depth + 1);
      }
  };
  walk(".", 0);
  for (const name of ["settings.gradle", "settings.gradle.kts"]) {
    const text = read(name);
    if (!text) continue;
    const body = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const lists = [
      ...[...body.matchAll(/\binclude\s*\(([\s\S]*?)\)/g)].map((m) => m[1]),
      ...[...body.matchAll(/^\s*include\s+([^\n(]+)$/gm)].map((m) => m[1]),
    ];
    for (const list of lists)
      for (const q of list.matchAll(/["']([^"']+)["']/g)) {
        const rel = q[1].replace(/^:/, "").replaceAll(":", "/");
        if (rel && !rel.startsWith("..")) out.add(rel);
      }
  }
  return out;
}

/**
 * Node's test runner emits this ordered summary in TAP and spec reporters. Only
 * complete, consistent counts are reportable. A successful exit alone supplies
 * no count, and other runner formats keep their count field empty.
 */
function observedTestCounts(stdout) {
  if (typeof stdout !== "string") return null;
  const tail = stdout.slice(-4096).replaceAll("\r\n", "\n").trimEnd();
  const match =
    /^(?:#|ℹ) tests (\d+)\n(?:#|ℹ) suites \d+\n(?:#|ℹ) pass (\d+)\n(?:#|ℹ) fail (\d+)\n(?:#|ℹ) cancelled (\d+)\n(?:#|ℹ) skipped (\d+)\n(?:#|ℹ) todo (\d+)\n(?:#|ℹ) duration_ms [\d.]+$/m.exec(
      tail,
    );
  if (!match || match.index + match[0].length !== tail.length) return null;
  const [total, pass, fail, cancelled, skipped, todo] = match.slice(1).map(Number);
  if (
    ![total, pass, fail, cancelled, skipped, todo].every(Number.isSafeInteger) ||
    total !== pass + fail + cancelled + skipped + todo
  )
    return null;
  return { total, pass, fail, cancelled, skipped, todo };
}

/**
 * Classify ONE suite's spawn failure — pure, so every branch is testable without a real
 * signal (POSIX-only fixtures made the ME-02 case untestable on Windows, where a shebang
 * script cannot self-kill and simply exits with a real code). Only a completed run with a
 * real exit code is a FAIL; anything that never reached a verdict is INCOMPLETE.
 * @param {{code?: string, status?: number|null, signal?: string|null, stdout?: unknown, message?: string}} e
 * @param {{label: string, bin?: string, timeout: number}} ctx
 * @returns {SuiteResult}
 */
export function classifySuiteFailure(e, { label, bin, timeout }) {
  if (e.code === "ENOENT") {
    // The detected runner's binary isn't installed here — nothing ran, and silently
    // substituting another package manager would verify the wrong thing.
    return {
      label,
      status: "INCOMPLETE",
      exitCode: null,
      code: "ENOENT",
      output: `executor unavailable (${bin ?? label} not on PATH)`,
    };
  }
  if (e.code === "ETIMEDOUT" || e.signal === "SIGTERM") {
    // Killed for running too long — it started but never reached a verdict.
    // Named as a HANG (item 7): the suite label and budget travel with the verdict
    // so a stuck run reports WHERE it stopped, not just that it stopped.
    return {
      label,
      status: "INCOMPLETE",
      exitCode: null,
      timedOut: true,
      signal: e.signal ?? undefined,
      output: `HUNG: "${label}" produced no verdict in ${timeout}ms — killed`,
    };
  }
  if (typeof e.status === "number") {
    // A real, completed run that exited non-zero — the ONLY true FAIL.
    return {
      label,
      status: "FAIL",
      exitCode: e.status,
      output: String(e.stdout || e.message || "").slice(-600),
    };
  }
  // EACCES / ENOEXEC / other spawn failure / signal termination: the suite did NOT
  // execute, so this is INCOMPLETE, never FAIL (ME-02).
  return {
    label,
    status: "INCOMPLETE",
    exitCode: null,
    code: e.code,
    signal: e.signal ?? undefined,
    output: `did not execute (${e.code || e.signal || "spawn error"})`,
  };
}

// Where nested packages hide that are NOT the project's own suites: test fixtures, recorded
// data, mocks. A declared workspace member is required even if its path matches.
const FIXTURE_SEGMENTS = new Set([
  "fixtures",
  "__fixtures__",
  "fixture",
  "testdata",
  "test-fixtures",
  "__mocks__",
]);
// Never required: vendored or generated trees (mirrors the stack walker's skip list).
const NON_SOURCE_SEGMENTS = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  "coverage",
]);
const PACKAGE_MANIFESTS = [
  "package.json",
  "pyproject.toml",
  "setup.py",
  "pytest.ini",
  "go.mod",
  "Cargo.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Gemfile",
  "composer.json",
];

/**
 * Every nested package dir (relative, POSIX) under `root`. In a git work tree this is COMPLETE:
 * git lists every tracked or untracked-but-not-ignored manifest, so no package is missed by a
 * scan budget. Outside git it falls back to the stack detector's bounded walk, and says so.
 * @param {string} root
 * @param {ReturnType<typeof detectStack>} stack
 * @returns {{roots: string[], truncated: boolean}}
 */
function nestedPackages(root, stack) {
  const inGit = git(["rev-parse", "--is-inside-work-tree"], root).trim() === "true";
  const listed = inGit
    ? git(
        [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
          "--",
          ...PACKAGE_MANIFESTS.map((m) => `:(glob)**/${m}`),
        ],
        root,
      )
    : "";
  // In a git work tree the listing is authoritative even when it is empty (no nested
  // manifests); only outside git does the bounded walk stand in.
  if (inGit) {
    const roots = new Set();
    for (const f of listed.split("\0")) {
      const i = f.lastIndexOf("/");
      if (i <= 0) continue; // a root manifest is the root package, not a nested one
      const dir = f.slice(0, i);
      if (dir.split("/").some((seg) => seg.startsWith(".") || NON_SOURCE_SEGMENTS.has(seg)))
        continue;
      roots.add(dir);
    }
    return { roots: [...roots].sort(), truncated: false };
  }
  return {
    roots: [...(stack?.packageRoots ?? [])],
    truncated: stack?.packageRootsTruncated === true,
  };
}

// The package managers whose `<pm> test` runner is a package's own `scripts.test` — the one
// suite a recursive workspace run executes for it (a pytest or go suite beside it is not).
const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
// A runner that executes the package's `scripts.test` — `bun test` is Bun's own runner and
// does not; `bun run test` does.
const isScriptRunner = (r) =>
  SCRIPT_RUNNERS.has(r?.bin) &&
  (r.bin === "bun" ? r.args?.[0] === "run" && r.args?.[1] === "test" : r.args?.[0] === "test");
// Weakest link first: what a package's verdict ultimately rests on (review N03, suggestion 4).
const BASIS_ORDER = ["declared", "inferred", "measured"];

/**
 * The verification plan (review F08/F09/N03): which suites run where, and which package dirs
 * each verdict speaks for. A PASS may only be claimed for what a suite actually covered.
 *   - The root's declared suites run at the root and cover ".".
 *   - A nested package that declares its own suite (an explicit `scripts.test`, a pytest
 *     config, go.mod…) is REQUIRED, unless excluded by `verify.exclude` or by living under
 *     a fixture/test-data directory (a declared workspace member is never excluded that way).
 *   - Its `scripts.test` suite is covered by the root run only when the root `test` script is
 *     an ESTABLISHED recursive run (stack.recursiveTestRun: a recognized, unfiltered
 *     invocation whose failure reaches the script's exit status) and the package is a member
 *     of the workspace list THAT tool iterates; every package's suites are covered when the
 *     repo declares `verify.workspaces: "root"`. Any other suite of the package — and every
 *     suite of a package the run does not reach — runs in the package's own directory.
 * `coverage.basis` says what each required package's verdict rests on, weakest link first:
 * "declared" (the repo's `verify.workspaces: "root"` statement), "inferred" (the recognized
 * recursive command in `coverage.rootRun`), or "measured" (a suite ran in that package and its
 * exit code was read). Runners found only as dependencies are inventory, never obligations.
 * @param {string} root
 * @param {{stack?: any, config?: ReturnType<typeof verifyConfig>}} [opts]
 */
export function planSuites(root, { stack = detectStack(root), config = verifyConfig(root) } = {}) {
  const detected = [...(stack?.testCommands ?? [])];
  const rootRunners = stack?.testRunners?.length
    ? stack.testRunners
    : parseRunnerStrings(stack?.testCommands ?? []);
  const workspaces = stack?.workspaces ?? [];
  // A recursive root script only covers a package when the ROOT suite actually executes that
  // script (review N03 round 2: a root `bun test` ran Bun's runner, never `npm test -ws`).
  const analysis = analyzeRecursiveTestRun(root);
  const established = analysis && !("refused" in analysis) ? analysis : null;
  const run = established && rootRunners.some(isScriptRunner) ? established : null;
  const declaredRoot = config.workspaces === "root";
  /** @type {{cwd: string, runner: any, label: string, covers: string[]}[]} */
  const nested = [];
  /** @type {{path: string, reason: string}[]} */
  const excluded = [];
  const required = rootRunners.length ? ["."] : [];
  /** @type {Record<string, "measured"|"inferred"|"declared">} */
  const basis = rootRunners.length ? { ".": "measured" } : {};
  const rootCovers = ["."];
  // A Maven reactor or a Gradle multi-project build runs its modules from the root.
  const jvmModules = rootRunners.some(isJvmRunner) ? jvmBuildModules(root) : new Set();
  const jvmCovers = ["."];
  const scan = nestedPackages(root, stack);
  for (const pkg of scan.roots) {
    const member = workspaces.some((g) => matchesWorkspaceGlob(g, pkg));
    if (config.exclude.some((g) => matchesWorkspaceGlob(g, pkg) || pkg.startsWith(`${g}/`))) {
      excluded.push({ path: pkg, reason: "verify.exclude" });
      continue;
    }
    if (!member && pkg.split("/").some((seg) => FIXTURE_SEGMENTS.has(seg))) {
      excluded.push({ path: pkg, reason: "fixture/test-data directory" });
      continue;
    }
    let runners = [];
    try {
      runners = detectRunners(join(root, pkg), { pmRoot: root });
    } catch {}
    if (!runners.length) continue; // declares no suite — nothing is owed for it
    required.push(pkg);
    if (jvmModules.has(pkg) && runners.every(isJvmRunner)) {
      jvmCovers.push(pkg);
      basis[pkg] = "inferred";
      continue;
    }
    // Reached: a member the tool iterates AND runs, whose own script does not mask a failure
    // (`… || true` passes under the root run too — it is run on its own and reported).
    const reached = !!run && reachesWorkspace(root, run, pkg) && !maskedTestScript(join(root, pkg));
    const bases = new Set();
    for (const r of runners) {
      if (declaredRoot) bases.add("declared");
      else if (reached && isScriptRunner(r)) bases.add("inferred");
      else {
        bases.add("measured");
        detected.push(`${r.label} (${pkg})`);
        nested.push({ cwd: pkg, runner: r, label: `${r.label} (${pkg})`, covers: [pkg] });
        continue;
      }
      if (!rootCovers.includes(pkg)) rootCovers.push(pkg);
    }
    basis[pkg] = /** @type {"measured"|"inferred"|"declared"} */ (
      BASIS_ORDER.find((b) => bases.has(b))
    );
  }
  const rootSuites = rootRunners.map((r) => ({
    cwd: ".",
    runner: r,
    label: r?.label ?? String(r?.bin ?? "unknown"),
    covers: isJvmRunner(r) ? jvmCovers : rootCovers,
  }));
  return {
    suites: [...rootSuites, ...nested],
    detected: [...new Set(detected)],
    coverage: {
      required,
      excluded,
      rootCoversWorkspaces: !!run || declaredRoot,
      basis,
      ...(run ? { rootRun: { tool: run.tool, command: run.command } } : {}),
      ...(analysis && "refused" in analysis
        ? {
            rootRunRefused: {
              tool: analysis.tool,
              command: analysis.command,
              reason: analysis.refused,
            },
          }
        : established && !run
          ? {
              rootRunRefused: {
                tool: established.tool,
                command: established.command,
                reason: "the root suite does not run the package's test script",
              },
            }
          : {}),
      ...(declaredRoot ? { declared: "verify.workspaces=root" } : {}),
      ...(scan.truncated ? { truncated: true } : {}),
    },
  };
}

/**
 * Granular NOT_CONFIGURED (item 41): the old single bucket covered "never
 * initialized" through "one tool missing". Probe the tree and name the subsystem
 * plus the exact fix, so the 60-second quickstart walks to PASS in one loop.
 * @param {string} cwd
 * @returns {{reason: string, detail: string, fix: string}}
 */
function describeNotConfigured(cwd) {
  const readJson = (name) => {
    try {
      return JSON.parse(readFileSync(join(cwd, name), "utf8"));
    } catch {
      return null;
    }
  };
  const pkg = readJson("package.json");
  if (pkg) {
    if (pkg.scripts?.test)
      return {
        reason: "runner-unrecognized",
        detail: "package.json declares a `test` script, but no known runner matched it",
        fix: "run the suite yourself and treat this as unverified, or wire the runner so forge can execute it",
      };
    return {
      reason: "no-test-script",
      detail: "package.json exists but declares no `test` script",
      fix: `add one — e.g. "scripts": { "test": "node --test test/" } — then re-run \`${BRAND.cli} verify\``,
    };
  }
  const manifests = [
    ["pyproject.toml", "python"],
    ["setup.py", "python"],
    ["Cargo.toml", "rust"],
    ["go.mod", "go"],
    ["pom.xml", "java/maven"],
    ["build.gradle", "java/gradle"],
    ["Gemfile", "ruby"],
    ["composer.json", "php"],
  ];
  for (const [file, stack] of manifests) {
    if (existsSync(join(cwd, file)))
      return {
        reason: "no-test-command",
        detail: `${file} found (${stack} project) but no test command was detected`,
        fix: `declare the test command for your stack, then re-run \`${BRAND.cli} verify\``,
      };
  }
  return {
    reason: "no-project",
    detail:
      "no recognizable project manifest (package.json, pyproject.toml, Cargo.toml, go.mod, …)",
    fix: `run \`${BRAND.cli} verify\` inside a project directory — or \`${BRAND.cli} init\` to scaffold one`,
  };
}

/** What a finished suite's stdout says: test counts, plus per-module results for a JVM build. */
function suiteReport(r, stdout) {
  if (r?.bin === "go") {
    // Per-package results and failed test names; Go prints no total, so no counts (FR-015).
    const go = observedGoResult(stdout);
    return {
      reportedCounts: null,
      ...(go?.modules.length ? { modules: go.modules } : {}),
      ...(go?.failedTests.count ? { failedTests: go.failedTests } : {}),
    };
  }
  if (!isJvmRunner(r)) return { reportedCounts: observedTestCounts(stdout) };
  const jvm = observedJvmResult(stdout, r.bin);
  return {
    reportedCounts: jvm?.counts ?? null,
    ...(jvm?.modules.length ? { modules: jvm.modules } : {}),
  };
}

// The project's suite must run as if launched from a terminal. `NODE_TEST_CONTEXT` is node's
// test-runner plumbing: inherited from a parent `node --test` (verify called from inside a
// test run, or from a hook spawned by one), it makes the project's own `node --test` act as a
// reporting child and exit 0 without running its files — a PASS that tested nothing.
const suiteEnv = () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
};

/**
 * Default per-suite budget, adaptive to the machine (item 6): the flat 600 s budget
 * SIGTERM'd forgekit's own serial suite on 2-core hardware (~612 s measured) — a
 * verification tool that cannot finish verification on commodity hardware. Slower
 * machines get proportionally more time (capped at 3×); FORGE_VERIFY_TIMEOUT_MS
 * still overrides. A hang is still caught — just later on slow iron.
 * @param {number} [cpus]
 * @returns {number} milliseconds
 */
export function defaultVerifyBudgetMs(cpus = availableParallelism()) {
  return 600000 * Math.min(3, Math.max(1, Math.ceil(4 / Math.max(1, cpus))));
}

/**
 * Run EVERY planned suite (HI-01 + review F08) — a polyglot repo where a passing Node suite
 * hides a failing pytest suite, or a monorepo where a passing root hides a failing workspace,
 * must NOT report PASS. Aggregate to an honest four-state verdict:
 *   - every required package covered by a suite that ran and PASSED   → PASS
 *   - any executed suite FAILs (real non-zero exit)                     → FAIL
 *   - a planned suite is non-executable, a spawn never completed (ENOENT /
 *     EACCES / ENOEXEC / signal / timeout, ME-02), or a required package
 *     got no verdict (uncovered, or the package scan was only a sample) → INCOMPLETE
 *   - no suites at all                                                   → NOT_CONFIGURED
 * Only a real non-zero EXIT CODE from a suite that actually ran is a FAIL; a suite
 * that never executed is INCOMPLETE, never a false FAIL.
 * @param {string} cwd
 * @param {{plan?: ReturnType<typeof planSuites>, onProgress?: (e: {label: string, phase: "start"|"done", status?: string}) => void}} [opts]
 * @returns {VerifyTests}
 */
function runTests(cwd, { plan = planSuites(cwd), onProgress } = {}) {
  const timeout = Number(process.env.FORGE_VERIFY_TIMEOUT_MS) || defaultVerifyBudgetMs();
  // No declared suite anywhere → NOT_CONFIGURED, not a forced npm-test failure.
  // Granular (item 41): say WHICH subsystem is missing and the exact fix command.
  if (!plan.suites.length)
    return { ran: false, status: "NOT_CONFIGURED", notConfigured: describeNotConfigured(cwd) };

  /** @type {SuiteResult[]} */
  const executed = [];
  /** @type {string[]} */
  const notExecuted = [];
  // A script-shell that is not a shell (`script-shell=/bin/true` in .npmrc) turns every npm
  // or pnpm script into a no-op that exits 0 — no verdict can come from running one.
  const shell = scriptShellProblem(cwd);
  for (const { cwd: rel, runner: r, label, covers } of plan.suites) {
    const dir = rel === "." ? cwd : join(cwd, rel);
    const where = { cwd: rel, covers };
    if (shell && (r?.bin === "npm" || r?.bin === "pnpm")) {
      executed.push({ label, status: "INCOMPLETE", ...where, exitCode: null, output: shell });
      continue;
    }
    const masked = maskedTestScript(dir);
    // pytest and go never run the package.json script, so its masking says nothing about them.
    if (masked && r?.bin && r.bin !== "pytest" && r.bin !== "go") {
      // The package script swallows its own failures — running it can only produce a
      // meaningless 0. Say so instead of minting evidence out of it.
      executed.push({
        label,
        status: "INCOMPLETE",
        ...where,
        exitCode: null,
        output: `the package.json test script masks failures (\`${masked.slice(0, 80)}\`) — its exit code cannot be a verdict`,
      });
      continue;
    }
    if (!isExecutable(r, dir)) {
      // No built-in executor (cargo/dotnet/rspec/phpunit/npx-runners, or Maven/Gradle on
      // Windows) — report-only. Its absence means a PASS can't be claimed for what it covers.
      notExecuted.push(label);
      continue;
    }
    const startedMs = performance.now();
    try {
      // Heartbeat (item 7): a suite that hangs shows WHERE it stopped, on stderr
      // (stdout stays machine-readable for --json). The per-suite timeout below is
      // the watchdog; this line is the pulse.
      onProgress?.({ label, phase: "start" });
      const stdout = execFileSync(r.bin, r.args ?? [], {
        cwd: dir,
        encoding: "utf8",
        stdio: "pipe",
        timeout,
        env: suiteEnv(),
        maxBuffer: SUITE_MAX_BUFFER,
      });
      const report = suiteReport(r, stdout);
      // `go test` exits 0 when every package has no test files — a PASS that tested nothing.
      // No verdict was reached, so the suite is INCOMPLETE and its packages stay uncovered.
      const testedNothing =
        r.bin === "go" &&
        (report.modules?.length ?? 0) > 0 &&
        report.modules.every((m) => m.status === "NO-TESTS");
      const status = testedNothing ? "INCOMPLETE" : "PASS";
      executed.push({
        label,
        status,
        ...where,
        exitCode: 0,
        durationMs: Math.round(performance.now() - startedMs),
        ...report,
        ...(testedNothing
          ? {
              output: `no tests ran: all ${report.modules.length} Go package(s) reported no test files`,
            }
          : {}),
      });
      onProgress?.({ label, phase: "done", status });
    } catch (e) {
      const classified = {
        ...classifySuiteFailure(e, { label, bin: r.bin, timeout }),
        ...where,
        durationMs: Math.round(performance.now() - startedMs),
        ...suiteReport(r, e.stdout),
      };
      executed.push(classified);
      onProgress?.({ label, phase: "done", status: classified.status });
    }
  }

  // Coverage: a package counts as covered only when a suite that covers it reached a verdict.
  const verdict = new Set();
  for (const s of executed)
    if (s.status === "PASS" || s.status === "FAIL") for (const p of s.covers ?? []) verdict.add(p);
  const required = plan.coverage.required;
  /** @type {SuiteCoverage} */
  const coverage = {
    ...plan.coverage,
    covered: required.filter((p) => verdict.has(p)),
    uncovered: required.filter((p) => !verdict.has(p)),
  };

  // Aggregate. A PASS must mean every required package's suite ran and passed.
  const anyFail = executed.some((s) => s.status === "FAIL");
  const anyIncomplete = executed.some((s) => s.status === "INCOMPLETE");
  const ranToVerdict = executed.some((s) => s.status === "PASS" || s.status === "FAIL");
  const timedOut = executed.some((s) => s.timedOut);
  /** @type {"PASS"|"FAIL"|"INCOMPLETE"} */
  let status;
  if (anyFail) status = "FAIL";
  else if (anyIncomplete || notExecuted.length || coverage.uncovered.length || coverage.truncated)
    status = "INCOMPLETE";
  else status = "PASS"; // every required package covered by a passing suite

  // Honest human-readable summary, aggregated across suites.
  const parts = [];
  if (notExecuted.length)
    parts.push(
      `detected "${notExecuted.join('", "')}" — no built-in executor; run it yourself and re-verify`,
    );
  for (const s of executed) {
    if (s.status === "INCOMPLETE") parts.push(`"${s.label}" ${s.output ?? "did not execute"}`);
    else if (s.status === "FAIL") parts.push(`"${s.label}" FAILED: ${s.output ?? ""}`);
  }
  const unexplained = coverage.uncovered.filter(
    (p) =>
      !executed.some((s) => s.covers?.includes(p)) &&
      !notExecuted.some((l) => l.endsWith(`(${p})`)),
  );
  if (unexplained.length) parts.push(`no verdict for package(s): ${unexplained.join(", ")}`);
  if (coverage.truncated)
    parts.push(
      'the package scan was a bounded sample (not a git work tree) — declare `verify.workspaces: "root"` or verify each package',
    );
  const runnerLabels = executed.map((s) => s.label);
  const runner = runnerLabels.join(", ") || plan.suites.map((x) => x.label).filter(Boolean)[0];
  return {
    ran: ranToVerdict,
    passed: status === "PASS",
    status,
    runner,
    ...(timedOut ? { timedOut: true } : {}),
    detected: plan.detected,
    executed,
    notExecuted,
    coverage,
    ...(parts.length ? { output: parts.join("; ") } : {}),
  };
}

/**
 * M6 — checkpoint cadence as an optimal-stopping threshold rule (spec §6:
 * docs/plans/substrate-v2/06-faculties-and-mechanisms.md). Insert a checkpoint once
 * the expected loss of continuing-while-wrong exceeds the check's price:
 * pErr·tokensPerStep·costPerToken·n > checkCost, i.e. check every
 * n* = ⌈checkCost / (pErr · tokensPerStep · costPerToken)⌉ meaningful steps. No
 * magic constants: pErr is measured per tier from ledger outcome history, the costs
 * are priced — riskier/cheaper tiers get smaller n* automatically. Clamped to
 * [1, 50]: even a near-free check shouldn't fire more than every step, and even a
 * near-riskless run must still checkpoint eventually. Pure.
 * @param {{pErr: number, tokensPerStep: number, costPerToken?: number, checkCost: number}} f
 *   pErr = per-step error hazard; tokensPerStep = tokens put at risk per step;
 *   checkCost priced in the same token-cost unit.
 * @returns {number} integer steps between checkpoints, in [1, 50]
 */
export function checkpointCadence({ pErr, tokensPerStep, costPerToken = 1, checkCost }) {
  const n = Math.ceil(checkCost / (pErr * tokensPerStep * costPerToken));
  // Degenerate inputs (NaN from bad measurements) fail SAFE: check every step.
  if (Number.isNaN(n)) return 1;
  return Math.min(50, Math.max(1, n)); // zero risk → Infinity → the 50-step ceiling
}

const VERIFY_EVENTS = (root) => join(root, ".forge", "verify-events.jsonl");

/** The environment a verdict was produced in — part of the verifier event (A01). */
function environmentDigest() {
  const env = { node: process.version, platform: platform(), arch: arch() };
  return {
    ...env,
    digest: createHash("sha256").update(JSON.stringify(env)).digest("hex").slice(0, 16),
  };
}

/**
 * The verifier-event CONTRACT version (review suggestion 2). A v2 event's MAC covers the WHOLE
 * event — run id, verifier and version, timestamps, verdict, every suite's cwd/command/covers/
 * status/exit code, what was not executed, package coverage and its basis, the pre/post code
 * state (unbound paths included) and the environment — in canonical form (sorted keys), so no
 * field a consumer reads can be edited without breaking it. v1 events (read-only now) MAC'd
 * the run id, verdict and code state only; their other fields are unauthenticated.
 */
export const VERIFY_EVENT_VERSION = 2;
// Fields a READER derives (readVerifyEvents) — never signed, never trusted from the file.
const DERIVED_EVENT_FIELDS = new Set(["mac", "authenticated", "authScope", "inCheckout"]);

/** Deterministic JSON: keys sorted at every depth, undefined dropped. A non-finite number has
 *  no JSON form (`Infinity` would print as `null`, so a stored `1e999` would verify as a signed
 *  `null` — review N06 round 2): it throws, and such an event is never authenticated. */
const canonicalJson = (v) => {
  if (typeof v === "number" && !Number.isFinite(v)) throw new Error("non-finite number");
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(v)
    .filter((k) => v[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
};

/**
 * The MAC over one verifier event (see VERIFY_EVENT_VERSION for what it covers). It
 * AUTHENTICATES who recorded the event (this machine's key) — it does not make the verdict
 * true. `null` when no evidence key is available.
 * @param {any} event
 */
export const verifyEventMac = (event) => {
  if (event?.v === 1)
    return evidenceMac([
      "verify-event",
      event?.runId,
      event?.status,
      event?.pre?.scheme,
      event?.pre?.head,
      event?.pre?.dirtyHash,
      event?.post?.head,
      event?.post?.dirtyHash,
    ]);
  const signed = Object.fromEntries(
    Object.entries(event ?? {}).filter(([k]) => !DERIVED_EVENT_FIELDS.has(k)),
  );
  try {
    return evidenceMac([`verify-event/v${VERIFY_EVENT_VERSION}`, canonicalJson(signed)]);
  } catch {
    return null; // not representable canonically: never authenticated
  }
};

/**
 * The identity of a checkout for verifier events (review N07 round 2): a digest of its real
 * path. Every v2 event records the checkout it ran in, inside the MAC, so an events file
 * copied into another checkout — or a checkout moved elsewhere — names a checkout that is not
 * this one, and its runs back nothing here.
 * @param {string} root
 */
export function checkoutId(root) {
  let real = root;
  try {
    real = realpathSync(root);
  } catch {}
  return createHash("sha256").update(`forge-checkout\0${real}`).digest("hex").slice(0, 16);
}

/**
 * This checkout's verifier events (`.forge/verify-events.jsonl`), newest last, each with three
 * DERIVED fields that are never read from the file:
 *   - `authenticated` — its MAC verifies under this machine's evidence key;
 *   - `authScope` — what that MAC covers: "event" (every field, v2), "verdict" (run id,
 *     verdict and code state only, v1), or null when not authenticated;
 *   - `inCheckout` — it is authenticated AND names this checkout (checkoutId) — an event
 *     copied from another checkout, or from before events named theirs, is not.
 * Existence is not authenticity (review N06): with no key available (an unreadable or
 * unwritable state dir) NOTHING is authenticated — an unsigned line is reported, never
 * promoted into verified evidence. Lines that do not parse or name no run are skipped.
 * @param {string} root
 * @returns {any[]}
 */
export function readVerifyEvents(root) {
  let text = "";
  try {
    text = readFileSync(VERIFY_EVENTS(root), "utf8");
  } catch {
    return [];
  }
  const out = [];
  const here = checkoutId(root);
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e || typeof e !== "object" || typeof e.runId !== "string") continue;
    const mac = verifyEventMac(e);
    const authenticated = typeof mac === "string" && e.mac === mac;
    out.push({
      ...e,
      authenticated,
      authScope: authenticated ? (e.v === 1 ? "verdict" : "event") : null,
      inCheckout: authenticated && e.v !== 1 && e.checkout === here,
    });
  }
  return out;
}

/**
 * Independent verification pass over the working change.
 *
 * The verdict is bound to the code it TESTED (review F10): the code state is captured before
 * and after the suites run, and if it changed in between (a test that rewrites source, a
 * formatter, a concurrent agent edit) the result is INCOMPLETE with `mutated: true` — a PASS
 * is never signed for bytes that were not the bytes tested. The provenance stamp's `codeState`
 * is the PRE-run state; `event` is the immutable verifier event (A01): run id, verifier and
 * version, per-suite cwd/command/verdict, package coverage, pre/post tree identity, timestamps
 * and an environment digest. The event is also appended to `.forge/verify-events.jsonl`, so
 * other evidence (router outcomes, ledger refs) can cite a run by id.
 * @param {{targetRoot?: string, base?: string, onProgress?: (e: {label: string, phase: "start"|"done", status?: string}) => void}} [opts]
 * @returns {{ok: boolean, provenance: object, unknown: string[], tests: VerifyTests,
 *   changedFiles: string[], added: string, duplicates: ReturnType<typeof duplicateGate>, testIntegrity: ReturnType<typeof assessTestIntegrity>}}
 *   `ok` is `tests.status === "PASS"` — TRUE only when a real verifier ran and passed, NEVER
 *   when nothing ran. `changedFiles` includes untracked files; `added` includes their contents.
 */
export function verify({ targetRoot = process.cwd(), base = "HEAD", onProgress } = {}) {
  // Normalize the ref before it reaches a diff. An explicit missing comparison cannot
  // support a change review; an unborn HEAD still has an index and untracked files.
  if (typeof base !== "string" || !base || base.startsWith("-") || /[\p{Cc}\p{Cf}]/u.test(base))
    throw new Error("Supply a Git revision as the verification baseline");
  const revision = git(
    ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`],
    targetRoot,
  ).trim();
  if (!revision && base !== "HEAD")
    throw new Error("Verification baseline does not resolve to a commit");
  // Fixed prefixes: a user's diff.noprefix or diff.mnemonicPrefix would otherwise change
  // the `+++ b/<path>` headers codeAdditions reads.
  const diffArgs = ["diff", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];
  const diff =
    (revision && git([...diffArgs, "--unified=0", revision, "--"], targetRoot)) ||
    git([...diffArgs, "--unified=0", "--cached", "--"], targetRoot);
  const diffAdded = diff
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n");
  // Untracked (new, not-yet-added) files are part of the change too — a brand-new source file
  // and its call sites would be invisible to `git diff`. Fold their paths into changedFiles and
  // their contents into `added` so provenance and the hallucination check both see them (P0-09).
  // Forge's own state dir is not the change under verification (the fingerprint excludes it
  // too): verify's outputs — provenance.json, verify-events.jsonl — never count as changed.
  const untracked = git(["ls-files", "--others", "--exclude-standard"], targetRoot)
    .split("\n")
    .filter((f) => f && !f.startsWith(".forge/"));
  // Mirror the diff's --cached fallback so the base file list is derived from the SAME diff that
  // produced `added` (a base whose worktree matches HEAD but whose index differs would otherwise
  // yield `added` from --cached while changedFiles stayed empty, weakening impact/docsdrift).
  const changedFiles = [
    ...new Set([
      ...(
        (revision && git([...diffArgs, "--name-only", revision, "--"], targetRoot)) ||
        git([...diffArgs, "--name-only", "--cached", "--"], targetRoot)
      )
        .split("\n")
        .filter(Boolean),
      ...untracked,
    ]),
  ];
  let added = diffAdded;
  for (const f of untracked) {
    try {
      added += `\n${readFileSync(join(targetRoot, f), "utf8")}`;
    } catch {}
  }

  // Verify runs AFTER edits — a cached, stale atlas would miss newly-added-but-undefined symbols
  // (false negatives) or flag just-defined ones (false positives). Rebuild when stale; the
  // incremental build only re-parses the files that changed, so this stays cheap.
  const cached = loadAtlas(targetRoot);
  const atlas = cached && !isStale(targetRoot, cached) ? cached : buildAtlas({ root: targetRoot });
  // Only source files can call a symbol. Prose and config fed to the call extractor read
  // "word (aside)" as a call: right after `forge init`, AGENTS.md and CLAUDE.md alone made
  // verify report a dozen English words as possible hallucinations in a repo with no edits.
  const symbols = extractCalledSymbols(codeAdditions(diff, untracked, targetRoot));
  // A name the changed file imports (`readFileSync` from node:fs, a package's export) is bound,
  // not invented, even though no project file defines it.
  const imported = new Set();
  for (const f of changedFiles) {
    if (!isCodePath(f)) continue;
    try {
      for (const n of importedBindings(readFileSync(join(targetRoot, f), "utf8"))) imported.add(n);
    } catch {}
  }
  // When the graph was capped (huge repo, files dropped), "defined nowhere" is unreliable — a
  // symbol may live in a dropped file — so don't assert hallucinations.
  const unknown = atlas.capped
    ? []
    : findUnknownSymbols(atlas, symbols).filter((n) => !imported.has(n));

  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const plan = planSuites(targetRoot);
  const pre = computeCodeState(targetRoot);
  const tests = runTests(targetRoot, { plan, onProgress });
  const duplicates = duplicateGate(targetRoot, base);
  if (duplicates.status === "FAIL" || duplicates.status === "INCOMPLETE") {
    // A passed unit suite and failed clone check have independent outcomes. Preserve
    // actual suite rows while binding the combined verification verdict to the receipt.
    if (duplicates.status === "FAIL" || tests.status !== "FAIL") {
      tests.status = duplicates.status;
      tests.passed = false;
    }
    tests.output = [tests.output, `${duplicates.label}: ${duplicates.reason}`]
      .filter(Boolean)
      .join("; ");
  }
  const testIntegrity = assessTestIntegrity(targetRoot, revision || base);
  if (testIntegrity.status !== "clear") {
    // Preserve actual execution outcomes (including genuine failures) in the suite rows.
    // A green suite cannot certify dropped checks. A scan that lacked a baseline or
    // exceeded its bounds is explicitly incomplete, rather than evidence of tampering.
    if (tests.status === "PASS") {
      tests.status = testIntegrity.status === "suspect" ? "SUSPECT" : "INCOMPLETE";
      tests.passed = false;
    }
    tests.output = [tests.output, `Test integrity: ${testIntegrity.reason}`]
      .filter(Boolean)
      .join("; ");
  }
  const post = computeCodeState(targetRoot);
  const finishedAt = new Date().toISOString();
  // F10: the tree moved while the suites ran. Neither state is the one that was tested, so
  // no verdict may be bound to either — INCOMPLETE, whatever the suites said.
  // (An unbindable PRE state — no git, or an unreadable file — cannot detect a mutation; its
  //  stamp is unbindable anyway and the gate never counts it.)
  const mutated =
    typeof pre.dirtyHash === "string" &&
    (post.dirtyHash !== pre.dirtyHash || post.head !== pre.head);
  if (mutated && tests.status !== "NOT_CONFIGURED") {
    const note =
      "the code changed while the tests ran (a test, formatter or concurrent edit wrote to the tree) — the verdict cannot be bound to the tested bytes; re-run on a quiet tree, or declare expected outputs in verify.generated";
    tests.mutated = true;
    tests.status = "INCOMPLETE";
    tests.passed = false;
    tests.output = tests.output ? `${note}; ${tests.output}` : note;
  }
  // N05: code the fingerprint cannot bind (a nested repository it could not read, a socket…)
  // could change without changing the stamp — so a PASS is never claimed while any is
  // unbound. A path that is deliberately not part of the verified code is DECLARED
  // (`verify.external`), which excludes it and records the boundary in the event instead.
  const unbound = [...new Set([...(pre.unbound ?? []), ...(post.unbound ?? [])])].sort();
  if (unbound.length) {
    tests.unbound = unbound;
    if (tests.status === "PASS") {
      const note = `code the fingerprint cannot bind: ${unbound.join(", ")} — it could change without changing this stamp; declare it in verify.external if it is not part of what you verify`;
      tests.status = "INCOMPLETE";
      tests.passed = false;
      tests.output = tests.output ? `${note}; ${tests.output}` : note;
    }
  }

  const event = {
    v: VERIFY_EVENT_VERSION,
    runId,
    checkout: checkoutId(targetRoot),
    verifier: `${BRAND.cli} verify`,
    verifierVersion: BRAND.version,
    startedAt,
    finishedAt,
    status: tests.status,
    testIntegrity,
    suites: (tests.executed ?? []).map((s) => ({
      label: s.label,
      cwd: s.cwd ?? ".",
      covers: s.covers ?? ["."],
      status: s.status,
      exitCode: s.exitCode ?? null,
      ...(s.durationMs !== undefined
        ? { durationMs: s.durationMs, reportedCounts: s.reportedCounts }
        : {}),
    })),
    notExecuted: tests.notExecuted ?? [],
    coverage: tests.coverage ?? null,
    pre: {
      scheme: pre.scheme,
      head: pre.head,
      dirtyHash: pre.dirtyHash,
      ...(pre.unbound ? { unbound: pre.unbound } : {}),
    },
    post: {
      head: post.head,
      dirtyHash: post.dirtyHash,
      ...(post.unbound ? { unbound: post.unbound } : {}),
    },
    // Declared boundaries (review N05): paths excluded from the fingerprint by the repo's own
    // statement — inspectable by every evidence consumer, never silently outside the proof.
    ...(pre.external?.length ? { external: pre.external } : {}),
    environment: environmentDigest(),
  };
  const provenance = {
    base,
    changedFiles,
    untracked,
    tests,
    // Bind the stamp to the exact code it TESTED (HI-02/ME-04/F10): the Stop gate recomputes
    // this and only counts the PASS as test-evidence when the hash still matches.
    codeState: pre,
    ...(mutated ? { codeStateAfter: post } : {}),
    event,
    symbolsChecked: symbols.length,
    unknownSymbols: unknown,
    duplicates,
  };
  // MAC the claim (B7): a hand-written stamp in `.forge/` is not test evidence.
  signProvenance(provenance);
  mkdirSync(join(targetRoot, ".forge"), { recursive: true });
  writeFileSync(join(targetRoot, ".forge", "provenance.json"), JSON.stringify(provenance, null, 2));
  try {
    const mac = verifyEventMac(event);
    appendFileSync(
      VERIFY_EVENTS(targetRoot),
      `${JSON.stringify(mac ? { ...event, mac } : event)}\n`,
    );
  } catch {} // the stamp above is the gate's evidence; the event log is best-effort history

  // Hard gate = the project's own tests, keyed off the honest four-state verdict. `ok` is TRUE
  // only when a real verifier PASSED — never when nothing ran (NOT_CONFIGURED/INCOMPLETE).
  // Unknown symbols stay advisory (heuristic).
  const ok = tests.status === "PASS";
  // `added` (added diff lines + untracked file bodies) rides along for the deep lenses
  // (consensus.js: secrets + reviewer read the same bytes this pass already parsed).
  return { ok, provenance, unknown, tests, changedFiles, added, duplicates, testIntegrity };
}

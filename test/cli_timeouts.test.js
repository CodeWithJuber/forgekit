// CLI time budgets (forge vet --timeout, forge memory --timeout) and their provenance.
// Offline: fetch, the Jev transport and the clock are injected.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.TYPESAFE_API_KEY = "test-key-not-real";
process.env.FORGE_JEV_MEMORY = "all";

import { timeoutLine } from "../src/cli/jev_memory.js";
import {
  DEFAULT_TIMEOUT_MS,
  parseVetFlags,
  probePackage,
  VET_CLI_TIMEOUT_MS,
  vetPackages,
} from "../src/depgate.js";
import {
  ask,
  confident,
  JEV_CLI_TIMEOUT_MS,
  JEV_HOOK_TIMEOUT_MS,
  JEV_MEMORY_TIMEOUT_MS,
  withExplicitBudget,
} from "../src/jev_memory.js";

const questions = { q: { type: "noul", instructions: "x" } };

test("vet flags: default, bounds, both spellings, value kept out of the packages", () => {
  assert.equal(VET_CLI_TIMEOUT_MS, 10000);
  assert.equal(DEFAULT_TIMEOUT_MS, 2500, "the guard keeps its own budget");
  assert.equal(parseVetFlags(["vet", "npm:left-pad"]).timeoutMs, 10000);
  const a = parseVetFlags(["vet", "--timeout", "30000", "npm:left-pad", "--json"]);
  assert.deepEqual(
    [a.timeoutMs, a.args, a.json, a.error],
    [30000, ["npm:left-pad"], true, undefined],
  );
  assert.equal(parseVetFlags(["vet", "--timeout=500", "x"]).timeoutMs, 500);
  assert.equal(parseVetFlags(["vet", "--timeout=120000", "x"]).timeoutMs, 120000);
  const c = parseVetFlags(["vet", "--cmd", "npm i foo", "--timeout", "900"]);
  assert.deepEqual([c.cmdGiven, c.command, c.args, c.timeoutMs], [true, "npm i foo", [], 900]);
  for (const bad of ["499", "120001", "abc", "1.5", "-5", "", "1e3", "__proto__"]) {
    const r = parseVetFlags(["vet", `--timeout=${bad}`, "x"]);
    assert.match(r.error ?? "", /500 to 120000/, bad);
    assert.equal(r.timeoutMs, 10000, "a bad value never changes the budget");
  }
  assert.match(parseVetFlags(["vet", "x", "--timeout"]).error ?? "", /500 to 120000/);
});

// A fetch that never answers and honours its abort signal, as real fetch does.
const hangingFetch = (urls) => (url, init) =>
  new Promise((_, reject) => {
    urls.push(String(url));
    init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

test("probePackage: records the budget and the lookup that ran out", async () => {
  const urls = [];
  const ev = await probePackage(
    { eco: "npm", name: "left-pad" },
    {
      fetchImpl: hangingFetch(urls),
      timeoutMs: 20,
    },
  );
  assert.equal(ev.exists, null);
  assert.equal(ev.budgetMs, 20);
  assert.deepEqual(ev.timedOut, ["registry"]);
});

test("probePackage: a later lookup running out is named, an earlier fast one is not", async () => {
  const fetchImpl = (url, init) => {
    // Match the registry by its exact host, not a substring of the URL (a substring check would
    // also pass for a URL that merely mentions the host elsewhere — CodeQL js/incomplete-url-substring-sanitization).
    const host = new URL(String(url)).hostname;
    if (host === "registry.npmjs.org") return Promise.resolve({ status: 200, ok: true });
    return new Promise((_, reject) =>
      init.signal.addEventListener("abort", () => reject(new Error("aborted"))),
    );
  };
  const ev = await probePackage(
    { eco: "npm", name: "left-pad", version: "1.3.0" },
    {
      fetchImpl,
      timeoutMs: 20,
    },
  );
  assert.equal(ev.exists, true);
  assert.deepEqual([...(ev.timedOut ?? [])].sort(), ["deps.dev", "osv"]);
});

test("probePackage: a plain failure is not a timeout", async () => {
  const ev = await probePackage(
    { eco: "npm", name: "left-pad" },
    {
      fetchImpl: () => Promise.reject(new Error("ECONNRESET")),
      timeoutMs: 5000,
    },
  );
  assert.equal(ev.timedOut, undefined);
  assert.equal(ev.budgetMs, undefined);
});

test("vetPackages: every verdict carries the budget it had; the guard default is 2500", async () => {
  const fetchImpl = () => Promise.resolve({ status: 404 });
  const [cli] = await vetPackages([{ eco: "npm", name: "x" }], { fetchImpl, timeoutMs: 10000 });
  assert.equal(cli.budgetMs, 10000);
  const [hook] = await vetPackages([{ eco: "npm", name: "x" }], { fetchImpl });
  assert.equal(hook.budgetMs, 2500);
  const [slow] = await vetPackages([{ eco: "npm", name: "x" }], {
    fetchImpl: hangingFetch([]),
    timeoutMs: 20,
  });
  assert.deepEqual([slow.budgetMs, slow.evidence.timedOut], [20, ["registry"]]);
});

test("confident: exactly 0.2 and 0.8 are verdicts; just outside each is not", () => {
  assert.equal(confident(0.2), false);
  assert.equal(confident(0.8), true);
  assert.equal(confident(0.2000001), null);
  assert.equal(confident(0.7999999), null);
  assert.equal(confident(0.1999999), false);
  assert.equal(confident(0.8000001), true);
});

/** A clock the fake Jev transport advances. */
const clock = () => {
  let t = 0;
  return { now: () => t, advance: (ms) => (t += ms) };
};

test("memory budgets: hooks 2500/800, explicit commands 15000 or --timeout", async () => {
  assert.equal(JEV_CLI_TIMEOUT_MS, 15000);
  assert.equal(JEV_MEMORY_TIMEOUT_MS, 2500);
  assert.equal(JEV_HOOK_TIMEOUT_MS, 800);
  assert.equal((await withExplicitBudget(undefined, () => 1)).timeout.budgetMs, 15000);
  assert.equal((await withExplicitBudget(700, () => 1)).timeout.budgetMs, 700);
});

test("memory timeout provenance: a call that gave nothing after its budget is a timeout", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-timeouts-"));
  const c = clock();
  const slow = () => {
    c.advance(5000);
    throw new Error("timed out");
  };
  const { result, timeout } = await withExplicitBudget(4000, () =>
    ask("semantic", { root, llm: true, state: {}, questions, call: slow, now: c.now }),
  );
  assert.equal(result?.answers, null, "the rubric stands: no answers");
  assert.deepEqual(timeout, { budgetMs: 4000, timedOut: true, layers: ["semantic"] });
  assert.match(
    timeoutLine(timeout),
    /timed out after 4000 ms in semantic .* rubric's answer stands/,
  );
});

test("memory timeout provenance: a fast failure and a fast answer are not timeouts", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-timeouts-"));
  const c = clock();
  const failFast = () => {
    c.advance(10);
    throw new Error("500");
  };
  const ok = () => {
    c.advance(3000);
    return { answers: { q: { type: "noul", noul: 0.9 } } };
  };
  const { timeout } = await withExplicitBudget(4000, () => {
    ask("semantic", { root, llm: true, state: {}, questions, call: failFast, now: c.now });
    ask("working", { root, llm: true, state: {}, questions, call: ok, now: c.now });
  });
  assert.equal(timeout.timedOut, false);
  assert.deepEqual(timeout.layers, []);
});

test("memory scope is restored after the command, even when it throws", async () => {
  const root = mkdtempSync(join(tmpdir(), "forge-timeouts-"));
  await assert.rejects(
    withExplicitBudget(900, () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  const c = clock();
  const slow = () => {
    c.advance(900);
    throw new Error("t");
  };
  // Outside the scope the 2500 ms default applies, so 900 ms is not a timeout and nothing
  // is recorded into a leaked scope.
  ask("semantic", { root, llm: true, state: {}, questions, call: slow, now: c.now });
  const after = await withExplicitBudget(undefined, () => 1);
  assert.equal(after.timeout.timedOut, false);
});

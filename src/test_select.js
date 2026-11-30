// forge test-select — smart test selection as a first-class command.
//
// The tier contract (deterministic first, judgment on top):
//   cosmetic — docs/assets only            → lint the changed files
//   low      — test files only              → run those test files
//   medium   — src changes                  → impact-mapped related tests + typecheck
//   high     — config/CLI/core/mixed/unknown → full suite (fail-safe)
//
// The selector chooses the SCOPE; verification itself is never skipped — any
// uncertainty escalates to the full suite. The impact leg is HEURISTIC (the atlas is
// regex-derived, not a parser) and the output says so; it narrows the run, it never
// certifies the change. `forge verify` remains the verdict.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { heading } from "./cli/shared.js";
import { getParam } from "./params.js";
import { DEFAULT_PROFILE, profileOf } from "./repo_profile.js";

// ── Tier 1: deterministic signals ────────────────────────────────────────────

/**
 * A source file under `profile`: it matches a source pattern and is not a test or a doc.
 * @param {import("./repo_profile.js").RepoProfile} profile
 * @param {string} f repo-relative path
 */
const isSource = (profile, f) =>
  profile.src.some((p) => p.test(f)) &&
  !profile.test.some((p) => p.test(f)) &&
  !profile.cosmetic.some((p) => p.test(f));

/**
 * Pure tier classification from a changed-file list. No I/O.
 * @param {string[]} files repo-relative paths
 * @param {import("./repo_profile.js").RepoProfile} [profile] what source, test, doc and
 *   high-risk files look like in the repository; generic when omitted
 * @returns {{tier: "cosmetic"|"low"|"medium"|"high", reason: string, tests?: string[], srcFiles?: string[]}}
 */
export function classifyDeterministic(files, profile = DEFAULT_PROFILE) {
  if (files.length === 0) return { tier: "high", reason: "no changed files detected (fail-safe)" };

  const risky = files.filter((f) => profile.highRisk.some((p) => p.test(f)));
  if (risky.length > 0)
    return {
      tier: "high",
      reason: `high-risk files: ${risky.slice(0, 3).join(", ")}`,
    };

  if (files.every((f) => profile.cosmetic.some((p) => p.test(f))))
    return { tier: "cosmetic", reason: "docs/assets only" };

  if (files.every((f) => profile.test.some((p) => p.test(f))))
    return { tier: "low", reason: "test files only", tests: files };

  const srcFiles = files.filter((f) => isSource(profile, f));
  if (srcFiles.length > 0 && srcFiles.length === files.length)
    return {
      tier: "medium",
      reason: `src changes: ${srcFiles.length} file(s)`,
      srcFiles,
    };

  return { tier: "high", reason: "mixed change types (fail-safe)" };
}

// ── Test mapping ─────────────────────────────────────────────────────────────

/**
 * Map src files to their test files: convention first (`src/foo.js` →
 * `test/foo.test.js`), then a grep for test files that reference the module.
 * @param {string} root repo root
 * @param {string[]} srcFiles repo-relative src paths
 * @param {import("./repo_profile.js").RepoProfile} [profile] decides which files under
 *   `test/` count as tests; derived from `root` when omitted
 * @returns {string[]} repo-relative test paths (deduped)
 */
export function mapToTests(root, srcFiles, profile = profileOf(root)) {
  const tests = [];
  for (const src of srcFiles) {
    const base = src
      .split("/")
      .pop()
      .replace(/\.(js|ts|mjs|cjs)$/, "");
    const candidates = [`test/${base}.test.js`, `test/${base}.test.ts`];
    let found = false;
    for (const c of candidates) {
      if (existsSync(join(root, c))) {
        tests.push(c);
        found = true;
      }
    }
    if (!found) {
      try {
        for (const entry of readdirSync(join(root, "test"), { withFileTypes: true })) {
          const rel = `test/${entry.name}`;
          if (!entry.isFile() || !profile.test.some((p) => p.test(rel))) continue;
          const path = join(root, rel);
          if (statSync(path).size <= 1024 * 1024 && readFileSync(path, "utf8").includes(base))
            tests.push(rel);
        }
      } catch {
        /* ignore — no mapping is not a failure */
      }
    }
  }
  return [...new Set(tests)];
}

// ── Tier 2: blast radius via the real impact API (heuristic) ─────────────────

/**
 * Union of `forge impact` over the changed src files, via the impact module
 * directly (not the CLI). HEURISTIC: the atlas is regex-derived; the result
 * narrows the test run, it never certifies the change.
 * @param {string} root repo root
 * @param {string[]} srcFiles repo-relative src paths
 * @returns {Promise<{files: string[], count: number} | null>} null when unmeasurable
 */
export async function blastRadius(root, srcFiles) {
  try {
    const { predictImpact } = await import("./substrate.js");
    const union = new Set();
    for (const f of srcFiles) {
      // basic: fixed threshold, no hazard enhancements — fast, and honest about
      // being the heuristic leg (the hazard-weighted walk is verify's job).
      const r = predictImpact(root, f, { basic: true });
      // found === false means the atlas cannot see the file at all (unbuilt atlas,
      // unresolvable target) — that is UNMEASURABLE, not "no impact". Fail safe.
      if (r?.found !== true) return null;
      for (const hit of r?.impactedFiles ?? []) union.add(hit);
      union.add(f);
    }
    const files = [...union].sort();
    return { files, count: files.length };
  } catch {
    return null; // fail-safe: unknown → the caller escalates to high
  }
}

// ── The pipeline ─────────────────────────────────────────────────────────────

/**
 * Run the tier pipeline over a changed-file list.
 * @param {{root?: string, files?: string[], profile?: import("./repo_profile.js").RepoProfile}} opts
 *   `profile` defaults to the one derived from `root`
 * @returns {Promise<{tier: string, reason: string, tests: string[], lint: string[], typecheck: boolean, fullSuite: boolean}>}
 */
export async function selectTests({
  root = process.cwd(),
  files = [],
  profile = profileOf(root),
} = {}) {
  const result = classifyDeterministic(files, profile);

  if (result.tier === "medium" && result.srcFiles) {
    const blast = await blastRadius(root, result.srcFiles);
    // The escalation threshold is a hand-set registry parameter (source/params.json) that a
    // repository may override in its own config.
    if (blast === null) {
      result.tier = "high";
      result.reason += " + blast radius unmeasurable (fail-safe)";
    } else if (blast.count > getParam("testSelect.blastRadiusEscalation", root)) {
      result.tier = "high";
      result.reason += ` + large heuristic blast radius (${blast.count} files)`;
    } else {
      result.reason += ` + heuristic blast radius ${blast.count} file(s)`;
      // Blast-radius test files run directly; src files map to their tests by convention.
      const srcTargets = [...result.srcFiles, ...blast.files.filter((f) => isSource(profile, f))];
      const testTargets = blast.files.filter((f) => profile.test.some((p) => p.test(f)));
      result.tests = [
        ...new Set([...testTargets, ...mapToTests(root, srcTargets, profile)]),
      ].sort();
      // Runtime evidence: tests recorded executing the changed files (`forge impact --record`)
      // reach them in ways the graph and the naming convention cannot see.
      const { loadRuntimeMap, runtimeTests } = await import("./runtime_map.js");
      const map = loadRuntimeMap(root);
      if (map) {
        const seen = runtimeTests(root, map, { files: result.srcFiles, names: [] });
        const added = seen.tests.filter((t) => !result.tests?.includes(t));
        if (added.length) {
          result.tests = [...new Set([...(result.tests ?? []), ...added])].sort();
          result.reason += ` + ${added.length} test file(s) recorded running this code`;
        }
        if (seen.stale.length) result.reason += " (runtime map older than the change)";
      }
    }
    delete result.srcFiles;
  }

  return {
    tier: result.tier,
    reason: result.reason,
    tests: result.tests || [],
    lint: result.tier === "cosmetic" ? files : [],
    typecheck: ["medium", "high"].includes(result.tier),
    fullSuite: result.tier === "high",
  };
}

// ── Changed-file resolution ──────────────────────────────────────────────────

/**
 * Resolve the changed-file list: explicit `--changed a,b`, a `--base/--head` diff,
 * or the working tree (staged + unstaged + untracked). Returns null when the tree
 * is CLEAN — empty scope means "nothing to select", never "run everything".
 * @param {string} cwd
 * @param {{changed?: string, base?: string, head?: string}} opts
 * @returns {string[] | null}
 */
export function resolveChangedFiles(cwd, { changed, base, head } = {}) {
  if (changed)
    return changed
      .split(",")
      .map((f) => f.trim())
      .filter(Boolean);
  const git = (args) => {
    try {
      return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: 4000,
        maxBuffer: 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
  };
  if (base) {
    if (base.startsWith("-") || head?.startsWith("-")) return [];
    const out = git(["diff", "--name-only", "-z", `${base}...${head || "HEAD"}`, "--"]);
    return out ? out.split("\0").filter(Boolean) : [];
  }
  const files = new Set();
  const staged = git(["diff", "--cached", "--name-only", "-z"]);
  const unstaged = git(["diff", "--name-only", "-z"]);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"]);
  for (const out of [staged, unstaged, untracked]) {
    if (out) for (const f of out.split("\0").filter(Boolean)) files.add(f);
  }
  return files.size ? [...files].sort() : null;
}

// ── CLI ─────────────────────────────────────────────────────────────────────

/**
 * `forge test-select [--changed a,b] [--base X --head Y] [--json]`
 * Prints the test plan for the current change. Never runs tests.
 * @param {string[]} argv
 */
export async function runTestSelect(argv) {
  const json = argv.includes("--json");
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
  };
  const files = resolveChangedFiles(process.cwd(), {
    changed: flag("--changed"),
    base: flag("--base"),
    head: flag("--head"),
  });
  if (files === null) {
    const msg = "no changes in the working tree — nothing to select";
    if (json) console.log(JSON.stringify({ tier: "none", reason: msg, tests: [] }));
    else console.log(`  ${msg}.`);
    return;
  }
  const root = process.cwd();
  const plan = await selectTests({ root, files, profile: profileOf(root) });
  if (json) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  heading(`${BRAND.brand} test-select — the test plan for this change\n`);
  console.log(`  tier:       ${plan.tier} — ${plan.reason}`);
  console.log(
    `  tests:      ${plan.tests.length ? plan.tests.join(", ") : plan.fullSuite ? "(full suite)" : "(none)"}`,
  );
  if (plan.lint.length) console.log(`  lint:       ${plan.lint.join(", ")}`);
  console.log(`  typecheck:  ${plan.typecheck ? "yes" : "no"}`);
  if (plan.tier === "medium")
    console.log(
      "  note:       blast radius is heuristic (regex atlas) — it narrows, never certifies",
    );
  console.log(
    `\n  selection only — run the tests yourself, then \`${BRAND.cli} verify\` for the verdict.`,
  );
}

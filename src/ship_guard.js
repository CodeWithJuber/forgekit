// forge ship — the test-tampering guard. An automated fix that gets CI green by switching a
// test off is not a fix, so before `forge ship --fix` commits anything it reads the attempt's
// diff and refuses one that:
//   - deletes a test file;
//   - adds a skip, exclusive-test or ignore marker (`.skip(`, `it.only(`, `xit(`,
//     `@pytest.mark.skip`, `t.Skip(`, `#[ignore]`, `@Disabled`) to source;
//   - adds a runner or CI setting that drops tests or lets a check fail quietly
//     (`--testPathIgnorePatterns`, `--passWithNoTests`, `--deselect`, `continue-on-error: true`,
//     `npm test || true`);
//   - removes or weakens assertions — that comparison is src/test_integrity.js, reused here
//     (the same one `forge verify` runs), and it also reports removed and renamed test cases.
// Fail closed: a diff the guard cannot read, or a test comparison that cannot run, is refused.
// Static patterns, not a proof: a test can still be weakened in ways no pattern names, which
// is why the review stage runs `forge verify` and a person reviews the pull request.
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAddedLines } from "./commit_gate.js";
import { redactSecrets } from "./secrets.js";
import { isTestFile } from "./test_files.js";
import { assessTestIntegrity } from "./test_integrity.js";

const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|swift)$/i;
const FILE_BYTES = 2 * 1024 * 1024;

/** A test file by path (the conventions src/test_integrity.js reads, plus Java/C#/Ruby names). */
export const isTestPath = (file) =>
  isTestFile(file) ||
  /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:Test|Tests|Spec)\.(?:java|kt|cs|php)$|_spec\.rb$/i.test(file);

/**
 * Added-line patterns that switch a test or a check off. `where` limits a pattern to source
 * files (`source`) or to test files (`test`); without it every added line is read (package.json
 * scripts, CI workflows, runner configs).
 * @type {{id: string, re: RegExp, where?: "source"|"test", also?: RegExp, what: string}[]}
 */
export const DISABLING = [
  {
    id: "skip-marker",
    re: /\b(?:describe|it|test|suite|context|specify)(?:\.\w+)*\.(?:skip|only|todo)\s*\(/,
    where: "source",
    what: "a skip, todo or exclusive-test marker (.skip / .only / .todo)",
  },
  {
    id: "x-test",
    re: /(?:^|[^\w.$])(?:xit|xdescribe|xtest|xcontext|xspecify|fit|fdescribe)\s*\(/,
    where: "source",
    what: "a disabled or focused test (xit / xdescribe / fit)",
  },
  {
    id: "test-option",
    re: /[{,]\s*(?:skip|only|todo)\s*:\s*(?!false\b|0\b|null\b|undefined\b|""|''|``)[^\s,}]/,
    where: "test",
    what: "a node:test skip / only / todo option",
  },
  {
    id: "py-skip",
    re: /@pytest\.mark\.(?:skip(?:if)?|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(|@unittest\.(?:skip\w*|expectedFailure)\b|\bself\.skipTest\s*\(/,
    where: "source",
    what: "a pytest / unittest skip or expected failure",
  },
  { id: "go-skip", re: /\bt\.Skip(?:f|Now)?\s*\(/, where: "source", what: "a Go t.Skip" },
  { id: "rust-ignore", re: /#\[ignore\b/, where: "source", what: "a Rust #[ignore]" },
  {
    id: "junit-disabled",
    re: /@(?:Disabled|Ignore)\b/,
    where: "source",
    what: "a JUnit @Disabled / @Ignore",
  },
  {
    id: "jest-ignore",
    re: /testPathIgnorePatterns|--testPathIgnore/,
    what: "a Jest testPathIgnorePatterns",
  },
  { id: "pass-with-no-tests", re: /--passWithNoTests\b/, what: "--passWithNoTests" },
  {
    id: "node-test-filter",
    re: /--test-skip-pattern\b|--test-name-pattern\b|--test-only\b/,
    what: "a node --test filter that narrows the run",
  },
  {
    id: "pytest-deselect",
    re: /--deselect\b|(?:^|\s)-k\s+["']?not\b|--ignore(?:-glob)?[=\s]\S*test/i,
    what: "a pytest deselection or --ignore of tests",
  },
  {
    id: "continue-on-error",
    re: /\bcontinue-on-error\s*:\s*true\b/,
    what: "continue-on-error: true on a CI step",
  },
  {
    id: "cannot-fail",
    re: /(?:\|\||;)\s*(?:true|exit\s+0|:)\s*(?:["'`]|$)/,
    also: /\b(?:test|tests|lint|check|typecheck|jest|vitest|mocha|pytest|cargo|go\s+test|tsc|biome|eslint)\b/,
    what: "a check that can no longer fail (|| true)",
  },
];

/**
 * @typedef {{source: "test-integrity"|"deleted"|"diff"|"unreadable", file: string,
 *   line?: number, pattern?: string, text?: string, reason: string}} TamperFinding
 */

/**
 * The disabling patterns over added lines. Pure.
 * @param {Map<string, string[]>} byFile added lines per path
 * @returns {TamperFinding[]}
 */
export function disablingFindings(byFile) {
  /** @type {TamperFinding[]} */
  const out = [];
  for (const [file, lines] of byFile) {
    if (file.startsWith(".forge/")) continue;
    const source = SOURCE.test(file);
    const test = isTestPath(file);
    for (const line of lines) {
      for (const p of DISABLING) {
        if (p.where === "source" && !source) continue;
        if (p.where === "test" && !test) continue;
        if (!p.re.test(line) || (p.also && !p.also.test(line))) continue;
        out.push({
          source: "diff",
          file,
          pattern: p.id,
          text: redactSecrets(line.trim()).slice(0, 200),
          reason: `adds ${p.what}`,
        });
      }
    }
  }
  return out;
}

function git(root, args) {
  const r = spawnSync("git", ["-c", "core.quotePath=false", "--literal-pathspecs", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 60000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (r.error || r.status !== 0 || /^(?:error|fatal):/m.test(r.stderr ?? ""))
    throw new Error(`git ${args[0]} failed`);
  return r.stdout;
}

/**
 * What in the working change (index and worktree, untracked files included) against `base`
 * switches a test off. Refuses (`ok: false`) on any finding, and when the diff or the test
 * comparison cannot be read.
 * @param {string} root
 * @param {string} [base] the commit the attempt started from
 * @returns {{ok: boolean, findings: TamperFinding[], integrity: string}}
 */
export function tamperingFindings(root, base = "HEAD") {
  /** @type {TamperFinding[]} */
  const findings = [];
  const integrity = assessTestIntegrity(root, base);
  if (integrity.status === "unavailable")
    findings.push({
      source: "test-integrity",
      file: "",
      reason: `the test comparison could not run (${integrity.reason}); an unchecked fix is refused`,
    });
  for (const f of integrity.findings ?? [])
    findings.push({ source: "test-integrity", file: f.file, line: f.line, reason: f.reason });
  try {
    const status = git(root, ["diff", "--name-status", "--no-renames", "-z", base, "--"]).split(
      "\0",
    );
    for (let i = 0; i + 1 < status.length; i += 2)
      if (status[i] === "D" && isTestPath(status[i + 1]))
        findings.push({ source: "deleted", file: status[i + 1], reason: "deletes a test file" });
    const byFile = parseAddedLines(
      git(root, [
        "diff",
        "--unified=0",
        "--no-color",
        "--text",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        base,
        "--",
      ]),
    );
    const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter((f) => f && !f.startsWith(".forge/"));
    for (const file of untracked) {
      const st = lstatSync(join(root, file));
      if (!st.isFile()) continue;
      if (st.size > FILE_BYTES) {
        findings.push({ source: "unreadable", file, reason: "too large to inspect" });
        continue;
      }
      byFile.set(file, readFileSync(join(root, file), "utf8").split(/\r?\n/));
    }
    findings.push(...disablingFindings(byFile));
  } catch (e) {
    findings.push({
      source: "unreadable",
      file: "",
      reason: `the attempt's diff could not be read (${/** @type {Error} */ (e).message}); an unchecked fix is refused`,
    });
  }
  return { ok: findings.length === 0, findings, integrity: integrity.status };
}

/** One line per finding, for the report and the state file. */
export function renderTampering(findings) {
  return findings
    .map((f) => {
      const at = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}: ` : "";
      return `- ${at}${f.reason}${f.text ? ` — \`${f.text}\`` : ""}`;
    })
    .join("\n");
}

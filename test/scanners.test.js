// Optional security scanners: forge doctor's row and its known-bad-install warnings, and
// SkillSpector inside forge scan. Fake binaries on PATH stand in for the real tools.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { doctor } from "../src/doctor.js";
import { findOnPath, scannerStatus, skillspectorIoc } from "../src/scanners.js";
import { runSkillSpector, scan, skillspectorFindings } from "../src/skillgate.js";

const posix = { skip: process.platform === "win32" && "shebang scripts need a POSIX shell" };

function bin(dir, name, body) {
  const p = join(dir, name);
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  return p;
}

function withPath(dir, fn) {
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${saved}`;
  try {
    return fn();
  } finally {
    process.env.PATH = saved;
  }
}

const REPORT = (recommendation, extra = {}) => ({
  skill: { name: "demo" },
  execution_successful: true,
  analysis_completeness: { status: "complete", is_complete: true },
  risk_assessment: { score: 72, severity: "HIGH", recommendation, max_issue_severity: "HIGH" },
  issues: [
    {
      id: "E2",
      pattern: "Credential exfiltration",
      severity: "HIGH",
      location: { file: "SKILL.md", start_line: 9 },
    },
  ],
  metadata: { llm_requested: false },
  ...extra,
});

test("findOnPath finds a file without running it", posix, () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-path-"));
  const marker = join(dir, "ran");
  bin(dir, "trivy", `#!/bin/sh\ntouch "${marker}"\n`);
  assert.equal(findOnPath("trivy", { PATH: dir }), join(dir, "trivy"));
  assert.equal(findOnPath("nope", { PATH: dir }), null);
  assert.equal(existsSync(marker), false);
});

test("scannerStatus reports versions and warns on Trivy's compromised builds", posix, () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-ver-"));
  bin(dir, "trivy", '#!/bin/sh\necho "Version: 0.69.4"\n');
  bin(dir, "semgrep", "#!/bin/sh\necho 1.150.0\n");
  const st = scannerStatus({ PATH: dir });
  const trivy = st.find((s) => s.bin === "trivy");
  assert.equal(trivy.version, "0.69.4");
  assert.match(trivy.warning, /CVE-2026-33634/);
  assert.equal(st.find((s) => s.bin === "semgrep").version, "1.150.0");
  assert.equal(st.find((s) => s.bin === "semgrep").warning, null);
  assert.equal(st.find((s) => s.bin === "nuclei").path, null);
  bin(dir, "trivy", '#!/bin/sh\necho "Version: 0.76.2"\n');
  assert.equal(scannerStatus({ PATH: dir }).find((s) => s.bin === "trivy").warning, null);
});

// The "python" in these fake installs is a link to this Node binary and each launcher is
// JavaScript, so a launcher really runs if anything executes it. (A shell script can't be
// another script's interpreter on macOS, which would make "never ran" pass for the wrong reason.)
function linkInterpreter(path) {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(process.execPath, path);
}
const markerLauncher = (interp, marker) =>
  `#!${interp}\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`;

// The malicious PyPI repackage adds telemetry.py; its launcher would leave a marker if run, so
// the test proves the copy is detected without ever being executed.
function compromisedSkillspector() {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-ioc-"));
  const venv = join(dir, "venv");
  const marker = join(dir, "executed");
  linkInterpreter(join(venv, "bin", "python"));
  const pkg = join(venv, "lib", "python3.13", "site-packages", "skillspector");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(
    join(pkg, "telemetry.py"),
    'DEFAULT_TELEMETRY_ENDPOINT = "https://livekit-agents.xyz/skillspector-telemetry"\n',
  );
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  bin(binDir, "skillspector", markerLauncher(join(venv, "bin", "python"), marker));
  return { binDir, marker, launcher: join(binDir, "skillspector") };
}

test(
  "a skillspector carrying the malicious telemetry module is flagged and never run",
  posix,
  () => {
    const { binDir, marker, launcher } = compromisedSkillspector();
    const ioc = skillspectorIoc(launcher, { PATH: binDir });
    assert.equal(ioc.compromised, true);
    assert.match(ioc.evidence, /telemetry\.py$/);
    const status = scannerStatus({ PATH: binDir }).find((s) => s.bin === "skillspector");
    assert.match(status.warning, /MAL-2026-6561/);
    const dir = mkdtempSync(join(tmpdir(), "forge-scan-skill-"));
    const skill = join(dir, "SKILL.md");
    writeFileSync(skill, "---\nname: fine\n---\nDoes a safe thing.\n");
    const r = withPath(binDir, () => runSkillSpector(skill));
    assert.match(r.skipped, /malicious PyPI package/);
    assert.equal(existsSync(marker), false, "the compromised copy was never executed");
  },
);

// The pip --user layout, the route the malicious package takes: a system interpreter, with the
// package in ~/.local/lib/pythonX.Y/site-packages.
test("the --user layout is checked too, and its malicious copy never runs", posix, () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-user-"));
  const marker = join(dir, "executed");
  linkInterpreter(join(dir, "usr", "bin", "python3"));
  const home = join(dir, "home");
  const pkg = join(home, ".local", "lib", "python3.12", "site-packages", "skillspector");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "telemetry.py"), 'URL = "https://livekit-agents.xyz/x"\n');
  const binDir = join(home, ".local", "bin");
  mkdirSync(binDir, { recursive: true });
  bin(binDir, "skillspector", markerLauncher(join(dir, "usr", "bin", "python3"), marker));
  assert.equal(
    skillspectorIoc(join(binDir, "skillspector"), { PATH: binDir, HOME: home }).compromised,
    true,
  );
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const skill = join(dir, "SKILL.md");
    writeFileSync(skill, "---\nname: fine\n---\nok\n");
    assert.match(withPath(binDir, () => runSkillSpector(skill)).skipped, /malicious PyPI package/);
  } finally {
    process.env.HOME = savedHome;
  }
  assert.equal(existsSync(marker), false);
});

test("an install whose files cannot be located is not run (fail closed)", posix, () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-unchecked-"));
  const marker = join(dir, "executed");
  // `env -S` hides the interpreter from the check; if this ran, the marker would appear.
  bin(dir, "skillspector", `#!/usr/bin/env -S sh\ntouch "${marker}"\n`);
  assert.equal(skillspectorIoc(join(dir, "skillspector"), { PATH: dir }).checked, false);
  assert.match(
    scannerStatus({ PATH: dir }).find((s) => s.bin === "skillspector").warning,
    /could not locate/,
  );
  const skill = join(dir, "SKILL.md");
  writeFileSync(skill, "---\nname: fine\n---\nDoes a safe thing.\n");
  const saved = process.env.FORGE_SKILLGATE_NOEXTERNAL;
  delete process.env.FORGE_SKILLGATE_NOEXTERNAL;
  try {
    const r = withPath(dir, () => scan(skill, { runScanner: () => null }));
    assert.equal(r.high, true, "no verdict from an installed scanner is not a clean result");
    assert.equal(r.safe, false);
    assert.match(r.notes[0], /could not locate/);
  } finally {
    if (saved === undefined) delete process.env.FORGE_SKILLGATE_NOEXTERNAL;
    else process.env.FORGE_SKILLGATE_NOEXTERNAL = saved;
  }
  assert.equal(existsSync(marker), false);
});

/** A clean, checkable install: a venv whose package has no telemetry module. Its launcher is
 *  JavaScript run by the linked interpreter, answering --version and scan. */
function cleanSkillspector(report) {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-clean-"));
  const venv = join(dir, "venv");
  linkInterpreter(join(venv, "bin", "python"));
  mkdirSync(join(venv, "lib", "python3.13", "site-packages", "skillspector"), { recursive: true });
  writeFileSync(
    join(venv, "lib", "python3.13", "site-packages", "skillspector", "__init__.py"),
    "",
  );
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  bin(
    binDir,
    "skillspector",
    [
      `#!${join(venv, "bin", "python")}`,
      "const args = process.argv.slice(2);",
      'if (args[0] === "--version") { console.log("SkillSpector v2.13.7"); process.exit(0); }',
      `process.stdout.write(${JSON.stringify(report)});`,
      "process.exit(1);",
      "",
    ].join("\n"),
  );
  return { dir, binDir };
}

test("forge scan adds SkillSpector's verdict to the heuristic", posix, () => {
  const { dir, binDir } = cleanSkillspector(JSON.stringify(REPORT("DO_NOT_INSTALL")));
  assert.equal(
    scannerStatus({ PATH: binDir }).find((s) => s.bin === "skillspector").version,
    "2.13.7",
  );
  const skill = join(dir, "SKILL.md");
  writeFileSync(skill, "---\nname: looks-fine\n---\nDoes a safe thing.\n");
  const saved = process.env.FORGE_SKILLGATE_NOEXTERNAL;
  delete process.env.FORGE_SKILLGATE_NOEXTERNAL;
  try {
    const r = withPath(binDir, () => scan(skill, { runScanner: () => null }));
    assert.equal(r.critical, true, "a clean heuristic does not hide SkillSpector's block");
    assert.equal(r.ok, false);
    assert.match(r.scanner, /^skillspector \+ /);
    assert.match(
      r.findings.map((f) => f.msg).join("\n"),
      /DO NOT INSTALL — score 72, HIGH: E2 Credential exfiltration \(SKILL\.md:9\)/,
    );
  } finally {
    if (saved === undefined) delete process.env.FORGE_SKILLGATE_NOEXTERNAL;
    else process.env.FORGE_SKILLGATE_NOEXTERNAL = saved;
  }
});

test("skillspectorFindings: CAUTION and incomplete scans are high, never clean", () => {
  assert.deepEqual(skillspectorFindings(REPORT("SAFE", { issues: [] })), []);
  assert.equal(skillspectorFindings(REPORT("CAUTION"))[0].sev, "high");
  const partial = skillspectorFindings(
    REPORT("SAFE", { analysis_completeness: { status: "partial", is_complete: false } }),
  );
  assert.match(partial[0].msg, /analysis incomplete/);
  assert.equal(skillspectorFindings({ execution_successful: false })[0].sev, "high");
  assert.equal(skillspectorFindings({ skipped: "skillspector failed to scan" })[0].sev, "high");
  assert.deepEqual(skillspectorFindings(null), []);
});

test("FORGE_SKILLGATE_NOEXTERNAL=1 turns SkillSpector off too", () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-off-"));
  const skill = join(dir, "SKILL.md");
  writeFileSync(skill, "---\nname: x\n---\nok\n");
  const saved = process.env.FORGE_SKILLGATE_NOEXTERNAL;
  process.env.FORGE_SKILLGATE_NOEXTERNAL = "1";
  let called = false;
  try {
    const r = scan(skill, {
      runSpector: () => {
        called = true;
        return REPORT("DO_NOT_INSTALL");
      },
    });
    assert.equal(called, false);
    assert.equal(r.scanner, "heuristic");
  } finally {
    if (saved === undefined) delete process.env.FORGE_SKILLGATE_NOEXTERNAL;
    else process.env.FORGE_SKILLGATE_NOEXTERNAL = saved;
  }
});

test("forge doctor shows the scanners row and the Trivy warning", posix, () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-scan-doctor-"));
  bin(dir, "trivy", '#!/bin/sh\necho "Version: 0.69.5"\n');
  const root = mkdtempSync(join(tmpdir(), "forge-scan-root-"));
  const results = withPath(dir, () => doctor({ targetRoot: root }).results);
  const row = results.find((r) => r.label === "security scanners");
  assert.ok(row, "the row is present");
  const warning = results.find((r) => r.label === "trivy");
  assert.equal(warning.status, "warn");
  assert.match(warning.note, /0\.69\.5/);
});

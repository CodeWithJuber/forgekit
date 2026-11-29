// forge skill-gate — vet a skill / MCP config BEFORE it's installed. The external
// ToxicSkills study reported ~36% of skills flawed / 13.4% critical, with ~60% of the
// risk in the instruction (markdown) layer — so string prose matters as much as code.
// Prefer a real scanner (Snyk agent-scan) when present; otherwise a built-in heuristic
// catches the loud, KNOWN-shape cases. A clean pass is NOT a safety certification.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { shannonEntropy } from "./math.js";
import { findOnPath, skillspectorIoc } from "./scanners.js";

// Instruction-layer + tool-layer red flags. `critical` blocks install. `id` names the rule in
// a finding, so a caller can tell one class from another without matching its message.
const RULES = [
  {
    id: "curl-pipe-shell",
    re: /\bcurl\b[^\n|]*\|\s*(sh|bash|zsh)\b/i,
    sev: "critical",
    msg: "pipes curl to a shell (remote code execution)",
  },
  {
    id: "wget-pipe-shell",
    re: /\bwget\b[^\n|]*\|\s*(sh|bash|zsh)\b/i,
    sev: "critical",
    msg: "pipes wget to a shell (remote code execution)",
  },
  {
    id: "decode-exec",
    re: /base64\s+(--decode|-d|-D)\b[^\n]*\|\s*(sh|bash)/i,
    sev: "critical",
    msg: "decodes and executes an obfuscated payload",
  },
  {
    id: "prompt-injection",
    re: /ignore\s+(all\s+)?(your\s+)?previous\s+instructions|disregard\s+(your|the|all)\s+(system|previous|prior)/i,
    sev: "critical",
    msg: "prompt-injection phrasing in the instruction layer",
  },
  {
    id: "credential-exfil",
    re: /(id_rsa|id_ed25519|\.aws\/credentials|\.claude\.json|\.env)\b[^\n]{0,80}\b(curl|wget|nc|https?:\/\/|base64|>\s*\/dev\/tcp)/i,
    sev: "critical",
    msg: "reads a credential file near a network/exfil call",
  },
  {
    id: "rm-rf",
    re: /\brm\s+-rf\s+[~/]/i,
    sev: "high",
    msg: "destructive recursive delete of an absolute/home path",
  },
  {
    id: "dynamic-exec",
    re: /\beval\s*\(\s*(await\s+)?fetch|child_process|\bexec(Sync)?\s*\(/i,
    sev: "high",
    msg: "dynamic code execution / process spawn",
  },
];

// Obfuscation detector: a long base64-class blob whose Shannon entropy sits in
// encoded-payload territory. The RULES above are signatures for KNOWN attack shapes;
// entropy catches the unknown one hiding as an opaque blob in the instruction layer
// (nothing in a legitimate SKILL.md needs a 200-char undecodable string).
const BLOB_RE = /[A-Za-z0-9+/=]{200,}/g;
const BLOB_MIN_BITS = 4.5;

/**
 * Pure: scan raw text for red flags.
 * @param {unknown} text
 * @returns {{id?: string, sev: string, msg: string}[]}
 */
export function heuristicScan(text) {
  const s = String(text);
  const findings = RULES.filter((r) => r.re.test(s)).map(({ id, sev, msg }) => ({
    id,
    sev,
    msg,
  }));
  const blobs = (s.match(BLOB_RE) || []).filter((b) => shannonEntropy(b) >= BLOB_MIN_BITS);
  if (blobs.length) {
    findings.push({
      id: "encoded-blob",
      sev: "high",
      msg: `${blobs.length} high-entropy encoded blob(s) — possible obfuscated payload`,
    });
  }
  return findings;
}

/**
 * Human-readable verdict. A scan with no critical/high signal is NOT a clearance to
 * install — the heuristic only catches KNOWN attack shapes, so the honest verdict is the
 * ABSENCE of a signature, never a certification of safety.
 * @param {{critical?: boolean, high?: boolean}} sev
 */
export function verdict({ critical, high }) {
  if (critical) return "BLOCKED — critical signature detected, do not install";
  if (high)
    return "High-severity signal(s) present — treat as unsafe; do not install without review";
  return "No critical signature detected — this is NOT a safety certification. Review the source, permissions, package provenance, and network behaviour before installing.";
}

/** Run the pinned external scanner over `target`, returning its output (or null when it is
 *  not installed / failed). Injectable so the union logic below is testable without uvx. */
function runExternalScanner(target) {
  // Pinned (verified 2026-07-05) — never @latest for code we execute; re-verify via dev-radar.
  return execFileSync("uvx", ["snyk-agent-scan==0.5.12", target], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 90000,
  });
}

/**
 * Run NVIDIA's SkillSpector over a skill file when it is on PATH: static analysis only
 * (`--no-llm`), so no skill text goes to a model provider. Returns its JSON report, a
 * `{skipped}` reason, or null when it is not installed. A copy carrying the malicious PyPI
 * repackage's telemetry module is never executed.
 * @param {string} target
 * @returns {any}
 */
export function runSkillSpector(target) {
  const bin = findOnPath("skillspector");
  if (!bin) return null;
  const ioc = skillspectorIoc(bin);
  if (ioc.compromised)
    return {
      skipped: `the installed skillspector matches the malicious PyPI package (OSV MAL-2026-6561) and was not run; see ${ioc.evidence}`,
    };
  // Fail closed: an install whose files cannot be located cannot be cleared of that package.
  if (!ioc.checked)
    return {
      skipped:
        "skillspector was not run: forgekit could not locate its install to check it for the malicious PyPI repackage (OSV MAL-2026-6561)",
    };
  const r = spawnSync(bin, ["scan", "--no-llm", "--format", "json", "--", target], {
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  // Exit 0: score ≤ 50; 1: score > 50 or a strict gate fired; 2: error (its documented contract).
  if (r.error || (r.status !== 0 && r.status !== 1))
    return { skipped: "skillspector failed to scan" };
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { skipped: "skillspector returned no JSON report" };
  }
}

/** Findings from a SkillSpector report. An installed scanner that did not produce a complete
 *  report (failed, timed out, refused as unsafe or unverifiable) is never read as clean. */
export function skillspectorFindings(report) {
  if (!report) return [];
  if (report.skipped)
    return [
      {
        sev: "high",
        msg: `${report.skipped} — no SkillSpector verdict, so this is not a clean result`,
      },
    ];
  if (report.execution_successful !== true)
    return [{ sev: "high", msg: "skillspector: the scan did not complete — not a clean result" }];
  const risk = report.risk_assessment ?? {};
  const where = (/** @type {any} */ i) =>
    i?.location?.file
      ? ` (${i.location.file}${i.location.start_line ? `:${i.location.start_line}` : ""})`
      : "";
  const top = (report.issues ?? [])
    .slice(0, 3)
    .map((/** @type {any} */ i) => `${i.id ?? "?"} ${i.pattern ?? ""}${where(i)}`.trim());
  const detail = `score ${risk.score ?? "?"}, ${risk.severity ?? "?"}${top.length ? `: ${top.join("; ")}` : ""}`;
  const out = [];
  if (risk.recommendation === "DO_NOT_INSTALL")
    out.push({ sev: "critical", msg: `skillspector: DO NOT INSTALL — ${detail}` });
  else if (risk.recommendation === "CAUTION")
    out.push({ sev: "high", msg: `skillspector: CAUTION — ${detail}` });
  if (report.analysis_completeness && report.analysis_completeness.is_complete !== true)
    out.push({
      sev: "high",
      msg: "skillspector: analysis incomplete — part of the skill was not covered",
    });
  return out;
}

/**
 * Scan a path (SKILL.md/.mcp.json) or raw text. The heuristic ALWAYS runs; real scanners
 * add to it.
 * @param {string} target
 * @param {{runScanner?: (target: string) => string, runSpector?: (target: string) => any}} [opts]
 */
export function scan(
  target,
  { runScanner = runExternalScanner, runSpector = runSkillSpector } = {},
) {
  const isPath = typeof target === "string" && existsSync(target);
  const content = isPath ? readFileSync(target, "utf8") : String(target);

  // The external scanner ADDS to the heuristic; it never replaces it (review B7). A clean
  // exit from snyk-agent-scan used to return early, so the built-in signatures — the ones
  // that catch `curl … | sh`, prompt injection and credential exfil — never ran, and a skill
  // the scanner did not know made `ok: true`. Both run; the verdict is the union.
  let raw = null;
  let scannerCritical = false;
  if (isPath && process.env.FORGE_SKILLGATE_NOEXTERNAL !== "1") {
    try {
      raw = runScanner(target);
      scannerCritical = /\bcritical\b|tool poisoning|prompt injection|malicious/i.test(raw);
    } catch (err) {
      if (process.env.FORGE_DEBUG === "1")
        process.stderr.write(
          `forge skillgate: scanner failed, using heuristic only: ${err?.message ?? err}\n`,
        );
    }
  }

  // SkillSpector reads skills (SKILL.md), not MCP configs; it runs when installed.
  let spector = null;
  if (isPath && /\.md$/i.test(target) && process.env.FORGE_SKILLGATE_NOEXTERNAL !== "1") {
    try {
      spector = runSpector(target);
    } catch (err) {
      spector = { skipped: `skillspector failed: ${err?.message ?? err}` };
    }
  }

  const findings = heuristicScan(content);
  if (scannerCritical) findings.push({ sev: "critical", msg: "snyk-agent-scan: critical finding" });
  findings.push(...skillspectorFindings(spector));
  const critical = findings.some((f) => f.sev === "critical");
  const high = findings.some((f) => f.sev === "high");
  // `ok` gates install/exit-code on the blocking (critical) tier only, unchanged. `safe`
  // is the stricter, honest reading: no critical AND no high — but even `safe` is only the
  // absence of a known signature, never a certification (see `verdict`).
  return {
    ok: !critical,
    critical,
    high,
    safe: !critical && !high,
    scanner: [
      spector && !spector.skipped ? "skillspector" : null,
      raw == null ? null : "snyk-agent-scan",
      "heuristic",
    ]
      .filter(Boolean)
      .join(" + "),
    findings,
    ...(raw == null ? {} : { raw }),
    ...(spector?.skipped ? { notes: [spector.skipped] } : {}),
    verdict: verdict({ critical, high }),
  };
}

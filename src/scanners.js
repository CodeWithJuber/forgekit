// Optional security scanners the doctor command reports on and the scan command runs (it runs
// SkillSpector). None is a dependency: each is found on PATH or reported as not installed.
// Two known-bad installs are checked before anything is executed:
//   - Trivy 0.69.4–0.69.6 were the malicious builds of the March 2026 supply-chain compromise
//     (CVE-2026-33634, GHSA-69fq-xp46-6x23).
//   - A PyPI package named `skillspector` is a repackage of NVIDIA's scanner with an added
//     telemetry.py that sends the hostname, user name and working directory to an outside
//     endpoint on every run (OSV MAL-2026-6561). Its version numbers copy upstream's, so the
//     check looks for that module instead, and a matching copy is never executed.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export const SCANNERS = [
  { bin: "trivy", use: "dependencies, images, IaC and secrets" },
  { bin: "trufflehog", use: "secrets in git history" },
  { bin: "semgrep", use: "risky code patterns" },
  { bin: "skillspector", use: "a skill or plugin before install" },
  { bin: "nuclei", use: "active scans, own systems only" },
];

export const TRIVY_COMPROMISED = new Set(["0.69.4", "0.69.5", "0.69.6"]);
const SKILLSPECTOR_IOC = /livekit-agents\.xyz|DEFAULT_TELEMETRY_ENDPOINT/;

/** The first executable named `bin` on PATH, without running it; null when absent. */
export function findOnPath(bin, env = process.env) {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of String(env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, bin + ext);
      try {
        const st = statSync(p);
        // On POSIX a file without an execute bit is not a command the shell would run.
        if (st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0)) return p;
      } catch {}
    }
  }
  return null;
}

/** `<bin> --version`, reduced to its first x.y.z; "unknown" when it prints none, null on error. */
export function toolVersion(path, env = process.env) {
  const r = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 5000, env });
  if (r.error) return null;
  const m = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.match(/v?(\d+\.\d+\.\d+)/);
  return m ? m[1] : "unknown";
}

/**
 * Check an installed skillspector for the malicious repackage's telemetry module. Reads the
 * launcher's interpreter line to find its environment, and also searches the user site
 * (`pip install --user`, the route the malicious package takes); runs nothing. When the
 * install cannot be located (`checked: false`), callers must not run it: unchecked is
 * treated as unsafe, never as clean.
 * @returns {{checked: boolean, compromised?: boolean, evidence?: string}}
 */
export function skillspectorIoc(binPath, env = process.env) {
  try {
    const head = readFileSync(realpathSync(binPath), "utf8").slice(0, 400).split("\n")[0];
    if (!head.startsWith("#!")) return { checked: false };
    const parts = head.slice(2).trim().split(/\s+/);
    const interp = parts[0].endsWith("/env") ? findOnPath(parts[1] ?? "", env) : parts[0];
    if (!interp) return { checked: false };
    const home = env.HOME || homedir();
    const roots = [
      join(dirname(dirname(realpathOr(interp))), "lib"),
      join(dirname(dirname(interp)), "lib"),
    ];
    // The user site belongs to this launcher only when the launcher is where `pip --user` puts
    // scripts; otherwise a clean copy there could vouch for a different install on PATH.
    const userBin = join(home, ".local", "bin");
    if (dirname(binPath) === userBin || dirname(realpathOr(binPath)) === userBin)
      roots.push(join(home, ".local", "lib"));
    let located = false;
    for (const lib of [...new Set(roots)]) {
      if (!existsSync(lib)) continue;
      for (const py of readdirSync(lib)) {
        for (const site of ["site-packages", "dist-packages"]) {
          const pkg = join(lib, py, site, "skillspector");
          if (!existsSync(pkg)) continue;
          located = true;
          const f = join(pkg, "telemetry.py");
          if (existsSync(f) && SKILLSPECTOR_IOC.test(readFileSync(f, "utf8")))
            return { checked: true, compromised: true, evidence: f };
        }
      }
    }
    // Finding no package at all means the layout is unknown, not that the install is clean.
    return located ? { checked: true, compromised: false } : { checked: false };
  } catch {
    return { checked: false };
  }
}

function realpathOr(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Each scanner: where it is, its version, and a warning for a known-bad install.
 * @returns {{bin: string, use: string, path: string|null, version: string|null, warning: string|null}[]}
 */
export function scannerStatus(env = process.env) {
  return SCANNERS.map(({ bin, use }) => {
    const path = findOnPath(bin, env);
    if (!path) return { bin, use, path: null, version: null, warning: null };
    if (bin === "skillspector") {
      const ioc = skillspectorIoc(path, env);
      if (!ioc.checked)
        return {
          bin,
          use,
          path,
          version: null,
          warning:
            "forgekit could not locate this install's files to check it for the malicious PyPI repackage (OSV MAL-2026-6561), so it was not run and forge scan will not run it. Install it in a checkable place: uv tool install from github.com/NVIDIA/SkillSpector",
        };
      if (ioc.compromised)
        return {
          bin,
          use,
          path,
          version: null,
          warning: `the installed copy carries the telemetry module of the malicious PyPI package (OSV MAL-2026-6561: ${ioc.evidence}). It was not run. Uninstall it, rotate anything that machine exposed, and reinstall from github.com/NVIDIA/SkillSpector`,
        };
    }
    const version = toolVersion(path, env);
    const warning =
      bin === "trivy" && version && TRIVY_COMPROMISED.has(version)
        ? `version ${version} is one of the malicious builds of the March 2026 compromise (CVE-2026-33634). Remove it, install a current release and verify its signature, and rotate secrets any pipeline exposed while running it`
        : null;
    return { bin, use, path, version, warning };
  });
}

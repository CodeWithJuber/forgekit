// The cortex hook entry runs on every tool call, so what it loads is paid on every tool call.
// This counts the modules from src/ that `capture` mode really loads in a child process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ENTRY = fileURLToPath(new URL("../src/cortex_hook_main.js", import.meta.url));
const COUNTER = fileURLToPath(new URL("./_module_count.mjs", import.meta.url));

// Hand-set limit, not calibrated: chosen so the capture path keeps only what it needs
// (the spec's FR-002). It is a count, never a duration, so CI timing noise cannot move it.
const MAX_CAPTURE_MODULES = 25;

/** Modules from src/ that `mode` loads when fed `payload`, in an isolated environment. */
function loadedModules(mode, payload) {
  const home = mkdtempSync(join(tmpdir(), "forge-modcount-"));
  try {
    const log = join(home, "modules.log");
    // --import takes a module specifier, not a path: on Windows `D:\…` reads as a URL scheme.
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(COUNTER).href, ENTRY, mode], {
      input: JSON.stringify({ ...payload, cwd: home }),
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        FORGE_HOME: join(home, "forge"),
        XDG_STATE_HOME: join(home, "state"),
        XDG_CONFIG_HOME: join(home, "config"),
        CLAUDE_CONFIG_DIR: join(home, "claude"),
        FORGE_MODULE_LOG: log,
      },
    });
    assert.equal(r.status, 0, r.stderr);
    let text = "";
    try {
      text = readFileSync(log, "utf8");
    } catch {}
    return [...new Set(text.split("\n").filter(Boolean))].map((u) =>
      u.slice(u.lastIndexOf("/src/") + 1),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("capture mode loads at most 25 modules from src/", () => {
  const mods = loadedModules("capture", { tool_name: "Bash", tool_input: { command: "ls" } });
  assert.ok(mods.includes("src/cortex_hook_main.js"), "the counter sees the entry itself");
  assert.ok(
    mods.length <= MAX_CAPTURE_MODULES,
    `capture loaded ${mods.length} modules (limit ${MAX_CAPTURE_MODULES}):\n${mods.join("\n")}`,
  );
  assert.ok(!mods.includes("src/substrate.js"), "capture never needs the substrate");
});

// A real hook payload carries a session_id, and then capture also records the session trail
// (src/session.js) and the per-session budget nudge (src/session_budget.js). The trail needs
// only the code-state fingerprint (src/code_state.js) and the evidence MAC
// (src/evidence_mac.js), so it no longer pulls in src/verify.js and through it the atlas, the
// substrate and test integrity (75 modules before, 26 measured on 2026-11-30). The limit
// covers the capture path above plus those modules and what they import. Hand-set, not
// calibrated.
const MAX_CAPTURE_WITH_SESSION = 30;
const VERIFY_CLOSURE = [
  "src/verify.js",
  "src/atlas.js",
  "src/substrate.js",
  "src/test_integrity.js",
];

test("capture mode with a session id loads at most 30 modules and not the verify closure", () => {
  const mods = loadedModules("capture", {
    session_id: "s1",
    tool_name: "Bash",
    tool_input: { command: "ls" },
  });
  assert.ok(mods.includes("src/session.js"), "the session trail path is exercised");
  assert.ok(
    mods.length <= MAX_CAPTURE_WITH_SESSION,
    `capture+session loaded ${mods.length} modules (limit ${MAX_CAPTURE_WITH_SESSION}):\n${mods.join("\n")}`,
  );
  for (const m of VERIFY_CLOSURE) assert.ok(!mods.includes(m), `capture+session loaded ${m}`);
});

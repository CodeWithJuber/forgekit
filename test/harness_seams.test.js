// forge's side of the harness core seams: the core command line's import closure stays clear of
// the full CLI and forge's adapters, forge's registry entry is the shared one, and forge's
// adapters are the complete set the core runtime accepts. The core's own tests
// (harness_runtime_core, harness_core_cli, harness_verify, harness_context) import only core
// modules; these read forge's tree.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closure } from "../scripts/children.mjs";
import { commandLine } from "../src/brand.js";
import { COMMANDS } from "../src/commands.js";
import { HARNESS_COMMAND } from "../src/commands_harness.js";
import { harnessReceipt } from "../src/harness_receipt.js";
import { FORGE_HARNESS_ADAPTERS } from "../src/harness_runtime.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CMD = commandLine("harness");

test("the core command line loads neither the full CLI nor forge's adapters", () => {
  const files = closure(ROOT, "src/cli/harness_core.js").files;
  for (const f of [
    "src/cli/shared.js",
    "src/commands.js",
    "src/cli/harness.js",
    "src/harness_runtime.js",
    "src/harness_memory.js",
    "src/harness_receipt.js",
    "src/harness_skills.js",
    "src/harness_extensions.js",
    "src/harness_jobs.js",
    "src/harness_council.js",
    "src/verify.js",
    "src/tripwires.js",
  ])
    assert.ok(!files.includes(f), `src/cli/harness_core.js reaches ${f}`);
  assert.ok(files.includes("src/harness_runtime_core.js"));
  assert.deepEqual(closure(ROOT, "src/commands_harness.js").files, [
    "src/brand.js",
    "src/commands_harness.js",
  ]);
});

test("forge's registry entry for harness is the shared one", () => {
  assert.equal(COMMANDS.harness, HARNESS_COMMAND);
  assert.ok(HARNESS_COMMAND.usage.startsWith(`${CMD} init|connect|trust|`));
});

test("forge's adapters are the complete set the core accepts", () => {
  assert.deepEqual(Object.keys(FORGE_HARNESS_ADAPTERS).sort(), [
    "extensions",
    "memory",
    "receipt",
    "skills",
    "slices",
  ]);
  assert.equal(FORGE_HARNESS_ADAPTERS.receipt, harnessReceipt);
  assert.ok(Object.isFrozen(FORGE_HARNESS_ADAPTERS));
});

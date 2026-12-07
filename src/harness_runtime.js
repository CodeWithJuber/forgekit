// The only composition point used by the CLI, MCP and queue. Callers choose a
// transport, never a second executor that can bypass the run policy. The run itself is
// src/harness_runtime_core.js; this module adds forge's adapters to it: the memory store,
// the repository slices (code index and private sources), the verify gate's receipt check,
// pinned extensions and approved skills.
import { loadHarnessExtensions } from "./harness_extensions.js";
import { createHarnessMemory, harnessRepoSlices } from "./harness_memory.js";
import { harnessReceipt } from "./harness_receipt.js";
import { runHarnessCore } from "./harness_runtime_core.js";
import { approvedSkillTools, proposeHarnessSkills } from "./harness_skills.js";

/** forge's adapters for runHarnessCore. */
export const FORGE_HARNESS_ADAPTERS = Object.freeze({
  memory: (root, policy) =>
    createHarnessMemory(root, {
      team: policy.memory?.team,
      personal: policy.memory?.personal === true,
    }),
  slices: harnessRepoSlices,
  receipt: harnessReceipt,
  extensions: loadHarnessExtensions,
  skills: Object.freeze({ tools: approvedSkillTools, propose: proposeHarnessSkills }),
});

/** @param {string} root @param {any} raw @param {any} options */
export async function runProjectHarness(root, raw, options = {}) {
  return runHarnessCore(root, raw, options, FORGE_HARNESS_ADAPTERS);
}

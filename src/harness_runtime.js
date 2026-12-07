// The only composition point used by the CLI, MCP and queue. Callers choose a
// transport, never a second executor that can bypass the run policy.
import { harnessAdvisorConfig } from "./harness_advisor.js";
import { harnessBudget, loadHarnessConfig, localVerifier } from "./harness_config.js";
import { loadHarnessExtensions } from "./harness_extensions.js";
import { normalizeHarnessRequest } from "./harness_gateway.js";
import { createHarnessHooks } from "./harness_hooks.js";
import { runHarness } from "./harness_loop.js";
import { createHarnessMemory, harnessRepoSlices } from "./harness_memory.js";
import { harnessReceipt } from "./harness_receipt.js";
import { createHarnessModel } from "./harness_router.js";
import { approvedSkillTools, proposeHarnessSkills } from "./harness_skills.js";
import { createHarnessTools } from "./harness_tools.js";
import { readHarnessRun } from "./harness_trace.js";
import { createHarnessVerifier } from "./harness_verify.js";

/** @param {string} root @param {any} raw @param {any} options */
export async function runProjectHarness(root, raw, options = {}) {
  const config = loadHarnessConfig(root);
  const resumed = options.resume
    ? readHarnessRun(root, typeof options.resume === "string" ? options.resume : raw.id)
    : null;
  const input = resumed?.request ?? raw;
  const request = normalizeHarnessRequest(input, {
    channel: input.channel ?? "cli",
    actor: input.actor ?? "local",
    profile: input.profile ?? "coder",
    priority: input.priority,
    id: input.id,
  });
  if (input.background || ["webhook", "schedule", "worker"].includes(request.channel))
    request.background = true;
  const profile = config.policy.profiles[request.profile];
  if (!profile) throw new Error(`Unknown harness profile ${request.profile}`);
  const worker = request.channel === "worker";
  if (input.triggerEvidence) request.triggerEvidence = input.triggerEvidence;
  const hooks = createHarnessHooks();
  const extensions = loadHarnessExtensions({
    root,
    task: request.task,
    host: options.host,
    hooks,
    policy: config.policy,
  });
  const builtin = createHarnessTools();
  // Approved, digest-matching skills join the toolbox; the profile tool table still decides.
  const skillTools = approvedSkillTools(root);
  const budget = harnessBudget(
    config,
    request.priority,
    options.budget ?? resumed?.budget ?? input.budget ?? {},
  );
  const route = createHarnessModel(config.routing, { root, ceilings: config.budgets.ceilings });
  let model = route;
  // The run's model profile is chosen by the model its coding steps go to first: a worker's
  // assigned route, else the head of the code step's chain or its cheapest route.
  const modelId = options.route
    ? config.routing.routes.find((r) => r.id === options.route)?.model
    : route.routeFor("code")?.model;
  if (options.route) {
    if (!config.routing.routes.some((r) => r.id === options.route))
      throw new Error("Unknown worker route");
    model = Object.assign(
      (args) => route({ ...args, pin: options.route, pinReason: "assigned council role" }),
      route,
    );
  }
  // Advisor-executor: the advisor's calls take the same router (trust pins, spend ledger and
  // ceilings), pinned to the one route the policy's advisor key names.
  const advisorConfig = harnessAdvisorConfig(config.policy, config.routing);
  const advisor = advisorConfig && {
    ...advisorConfig,
    model: (args) =>
      route({
        ...args,
        step: "advisor",
        pin: advisorConfig.route,
        pinReason: "advisor consultation",
      }),
  };
  const releaseExtensions = () => {
    for (const item of extensions.active) extensions.unload(item.name);
  };
  try {
    return await runHarness({
      root,
      request,
      policy: config.policy,
      budget,
      model,
      modelId,
      verify: createHarnessVerifier(
        options.verifier ?? (await localVerifier(root)),
        harnessReceipt,
      ),
      memory: createHarnessMemory(root, {
        team: config.policy.memory?.team,
        personal: config.policy.memory?.personal === true,
      }),
      hooks,
      slices: harnessRepoSlices,
      policyDigest: config.digest,
      codeMode: config.policy.codeMode === true,
      advisor,
      releaseExtensions,
      tools: () => (worker ? [] : [...builtin, ...extensions.tools, ...skillTools]),
      skills: { propose: (input) => proposeHarnessSkills(root, input) },
      working: () => [
        ...extensions.skills.map((s) => ({ id: s.name, text: s.instructions, score: 1 })),
        ...(input.triggerEvidence
          ? [
              {
                id: `Trigger event ${input.triggerEvidence.name}`,
                text: JSON.stringify(input.triggerEvidence.data),
                score: 1,
              },
            ]
          : []),
      ],
      resume: resumed?.id,
      signal: options.signal,
      onCheckpoint: options.onCheckpoint,
      inputDigest: options.inputDigest,
    });
  } finally {
    releaseExtensions();
  }
}

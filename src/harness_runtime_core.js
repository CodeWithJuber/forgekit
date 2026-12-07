// The one module that calls runHarness (src/harness_loop.js): it loads the trusted config,
// normalizes the request, builds the router, budget, hooks, tools and verifier, and hands the
// run to the loop. Callers choose a transport and pass adapters, never a second executor that
// can bypass the run policy. test/harness_runtime_core.test.js keeps it the only importer.
// A rerun of a recorded run (`replay --rerun`, src/harness_rerun.js) comes in through
// rerunHarnessLoop: the same loop, fed only inert, recorded pieces.
//
// Adapters are optional; each one only adds to a run, none can loosen the policy:
// - `memory(root, policy)`: the run's memory store (recall, observe, finish), or none;
// - `slices`: `(root, task) => {working, warnings}` repository slices for each step's window;
// - `receipt`: the verify gate, `{check, suites}` (see createHarnessVerifier). Without it the
//   receipt and file-assertion verifiers fail closed and only a pinned container check runs;
// - `extensions(args)`: pinned extensions loaded for this run ({active, tools, skills, unload});
// - `skills`: `{tools(root), propose(root, input)}`, approved skill tools and run proposals.
// The profile tool table still decides every tool, whichever adapter supplied it.
import { harnessAdvisorConfig } from "./harness_advisor.js";
import { harnessBudget, loadHarnessConfig, localVerifier } from "./harness_config.js";
import { normalizeHarnessRequest } from "./harness_gateway.js";
import { createHarnessHooks } from "./harness_hooks.js";
import { readStepTool, runHarness } from "./harness_loop.js";
import { createHarnessModel } from "./harness_router.js";
import { createHarnessTools } from "./harness_tools.js";
import { readHarnessRun } from "./harness_trace.js";
import { createHarnessVerifier } from "./harness_verify.js";

/** The loop's own `read_step` tool, which a rerun serves from the trace like any other. */
export { readStepTool };

/**
 * A recorded run played back through the loop, for `replay --rerun` (src/harness_rerun.js).
 * Every live run comes in through runHarnessCore; a rerun brings its own pieces, all inert: a
 * run record that lives only in memory (memoryHarnessRun, so nothing is written), the model's
 * recorded turns, tools whose executors serve the recorded outputs, and the recorded verdicts.
 * The policy, gate, validators and budgets it is given decide what happens to them, as the
 * trusted ones do in a live run.
 * @param {any} options runHarness's options; `record` must be an in-memory record
 */
export function rerunHarnessLoop(options) {
  if (options?.record?.inMemory !== true)
    throw new Error("A rerun plays a recorded run back into an in-memory record only");
  return runHarness(options);
}

/** No extension adapter: nothing loaded, nothing to unload. */
const NO_EXTENSIONS = Object.freeze({
  active: [],
  tools: [],
  skills: [],
  unload() {},
});

/**
 * Run (or resume) one harness task in `root` under its trusted config.
 * @param {string} root
 * @param {any} raw
 * @param {any} [options]
 * @param {{memory?: Function, slices?: Function, receipt?: {check?: Function, suites?: Function},
 *   extensions?: Function, skills?: {tools?: Function, propose?: Function}}} [adapters]
 */
export async function runHarnessCore(root, raw, options = {}, adapters = {}) {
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
  const extensions = adapters.extensions
    ? adapters.extensions({
        root,
        task: request.task,
        host: options.host,
        hooks,
        policy: config.policy,
      })
    : NO_EXTENSIONS;
  const builtin = createHarnessTools();
  // Approved, digest-matching skills join the toolbox; the profile tool table still decides.
  const skillTools = adapters.skills?.tools ? adapters.skills.tools(root) : [];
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
        adapters.receipt,
      ),
      memory: adapters.memory ? adapters.memory(root, config.policy) : undefined,
      hooks,
      slices: adapters.slices,
      policyDigest: config.digest,
      codeMode: config.policy.codeMode === true,
      advisor,
      releaseExtensions,
      tools: () => (worker ? [] : [...builtin, ...extensions.tools, ...skillTools]),
      skills: adapters.skills?.propose
        ? { propose: (input) => adapters.skills.propose(root, input) }
        : undefined,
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
      // A parallel job's own worktree (src/harness_jobs.js dispatchParallel) or an eval
      // attempt's (src/cli/eval.js); else the project.
      workdir: options.workdir,
      signal: options.signal,
      onCheckpoint: options.onCheckpoint,
      inputDigest: options.inputDigest,
    });
  } finally {
    releaseExtensions();
  }
}

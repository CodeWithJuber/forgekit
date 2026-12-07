// The `forge eval` entry of the command registry. src/commands.js imports it into COMMANDS and
// lists it in GROUPS; like commands_certify.js it lives in its own module so the registry file
// stays under the largest-file ratchet. src/cli/args.js checks every flag against it (strict).
import { BRAND } from "./brand.js";

const cli = BRAND.cli;
const SUITE = ".forge/evals/suite.json";

export const EVAL_COMMAND = {
  summary:
    "rollout evals for the harness: run every task of a suite several times and report pass@k (at least one of k runs passes, Chen et al.'s unbiased estimator) and pass^k (all k pass), pin a small lite set by each task's SHA-256 so scores stay comparable (a changed task is refused until --refreeze), turn a failed recorded harness run into a redacted regression task, and compare two harness profiles on the same model at an equal budget on the ladder",
  usage: `${cli} eval run [--suite <file>] [--lite [--refreeze]] [--repeats <n>] [--k <n>] [--profile <name>] [--route <id>] [--json] | ab --a <profile> --b <profile> [--suite <file>] [--lite [--refreeze]] [--repeats <n>] [--k <n>] [--route <id>] [--alpha <a>] [--json] | freeze [--suite <file>] [--ids <a,b>] [--json] | add-failure <run-id> [--suite <file>] [--id <task-id>] [--json]`,
  strict: true,
  subcommands: ["run", "ab", "freeze", "add-failure"],
  defaultSub: null,
  flags: [
    {
      flag: "--suite <file>",
      desc: `the eval suite, {"version": 1, "tasks": [{"id", "task", "acceptance"?, "profile"?}]} (default ${SUITE}); its lite set is the file beside it named <suite>.lite.json`,
    },
    {
      flag: "--lite",
      for: ["run", "ab"],
      desc: "run only the frozen lite set; refused, naming the task, when a lite task's content no longer matches its SHA-256",
    },
    {
      flag: "--refreeze",
      for: ["run", "ab"],
      requires: "--lite",
      desc: "accept changed lite tasks: re-hash them, drop tasks that left the suite, save the lite set, then run",
    },
    {
      flag: "--repeats <n>",
      for: ["run", "ab"],
      int: { min: 1, max: 100 },
      desc: "runs per task (default 3)",
    },
    {
      flag: "--k <n>",
      for: ["run", "ab"],
      int: { min: 1, max: 100 },
      desc: "k for pass@k and pass^k, at most the repeats (default: the repeats)",
    },
    {
      flag: "--profile <name>",
      for: ["run"],
      desc: "the harness profile for every task (default: the task's own, else coder)",
    },
    {
      flag: "--route <id>",
      for: ["run", "ab"],
      desc: "pin every run to one model route of harness/routing.yaml, so both arms of an A/B use the same model",
    },
    { flag: "--a <profile>", for: ["ab"], desc: "the baseline arm's harness profile" },
    { flag: "--b <profile>", for: ["ab"], desc: "the candidate arm's harness profile" },
    {
      flag: "--alpha <a>",
      for: ["ab"],
      desc: "the ladder's one-sided significance level (default 0.025)",
    },
    {
      flag: "--ids <a,b>",
      for: ["freeze"],
      desc: "comma-separated task ids for the lite set (default: every task of the suite)",
    },
    {
      flag: "--id <task-id>",
      for: ["add-failure"],
      desc: "the regression task's id (default regression-<12 hex of the run id's SHA-256>)",
    },
    { flag: "--json", desc: "print the result as JSON" },
  ],
  examples: [
    `${cli} eval freeze --ids retry-bug,empty-config`,
    `${cli} eval run --lite --repeats 5 --k 3`,
    `${cli} eval ab --a coder --b careful-coder --repeats 4 --route default`,
    `${cli} eval add-failure 3f2a9c1e-7b1d-4c55-9a7e-0d2b6a1f4e88`,
  ],
  exit: [
    "0  the eval ran, the lite set was frozen, or the regression task was added",
    "1  a usage error, an invalid suite, a changed lite task without --refreeze, an unknown or passed run, or a runner error",
  ],
};

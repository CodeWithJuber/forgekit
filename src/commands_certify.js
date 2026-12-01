// The `forge certify` entry of the command registry. src/commands.js imports it into COMMANDS
// and lists it in GROUPS; it lives in its own module so the registry file stays under the
// largest-file ratchet. The shape is the rich entry documented at the top of commands.js, and
// src/cli/args.js checks every flag against it, as for any strict entry.

const SCOPE_FOR = ["ci-attention", "check"];

export const CERTIFY_COMMAND = {
  summary:
    "certified answers: decide a question with a certificate that an independent checker re-checks — reachability in a graph or in this repository's import graph (a path, or a closed set that separates), equality of two state machines (a relation, or the word on which they differ), a machine learned from queries under a stated state bound, the meaning of a CI status set (an answer, the shortest clarifying question, or DEFER) and whether a CI attempt needs attention (from an archived snapshot or an Ed25519-signed receipt); every certificate lists its assumptions, check re-checks any certificate, and nothing is guessed",
  usage:
    "forge certify reach (--graph <file.json> | --imports) --from <s> --to <t> [--hint <cert.json>] [--json] | fsm --a <m.json> --b <m.json> [--json] | learn --target <m.json> --bound <n> [--probing] [--json] | check <cert.json> [--graph <file.json> | --imports] [--public-key <file> --repo <owner/name> --workflow <path> --run <id> --attempt <n> --sha <commit> [--now <seconds>]] [--json] | clarify --statuses <list> [--json] | ci-attention (--snapshot <file.json> | --receipt <file.json> --public-key <file> <scope> | --collect --private-key <file> <scope> | --keygen <dir>) [--json]",
  strict: true,
  subcommands: ["reach", "fsm", "learn", "check", "clarify", "ci-attention"],
  defaultSub: null,
  flags: [
    {
      flag: "--graph <file.json>",
      for: ["reach", "check"],
      desc: 'the graph as JSON: {"nodes": […], "edges": [[from, to], …]}, {"edges": […]}, an adjacency object {"a": ["b"]} or an adjacency array [[1], []] (integer vertices)',
    },
    {
      flag: "--imports",
      for: ["reach", "check"],
      desc: "use this repository's import graph (importer → imported file, paths relative to the current folder) instead of a graph file",
    },
    { flag: "--from <s>", for: ["reach"], desc: "the start vertex (a file path with --imports)" },
    { flag: "--to <t>", for: ["reach"], desc: "the vertex to reach" },
    {
      flag: "--hint <cert.json>",
      for: ["reach"],
      desc: "a proposed reach certificate: taken as given when the checker accepts it, otherwise the complete search runs",
    },
    {
      flag: "--a <m.json>",
      for: ["fsm"],
      desc: 'the first state machine: {"outputs": [one per state], "transitions": [[next state per symbol], …], "start": 0}',
    },
    { flag: "--b <m.json>", for: ["fsm"], desc: "the second state machine, over the same symbols" },
    {
      flag: "--target <m.json>",
      for: ["learn"],
      desc: 'the black box to learn: a machine file, asked only through queries, or a recorded table {"alphabetSize": k, "queries": [[word, output], …]}',
    },
    {
      flag: "--bound <n>",
      for: ["learn"],
      int: { min: 1, max: 64 },
      desc: "the most states the target is assumed to have; the certificate states it as an assumption",
    },
    {
      flag: "--probing",
      for: ["learn"],
      desc: "learn from probes alone (every word through depth 2n − 2, then the smallest machine that fits); its cost grows exponentially with n",
    },
    {
      flag: "--statuses <list>",
      for: ["clarify"],
      desc: "the job statuses of one complete CI run, comma-separated: success, failure, timed_out, action_required, cancelled, skipped (neutral counts as success)",
    },
    {
      flag: "--snapshot <file.json>",
      for: ["ci-attention"],
      desc: 'historical replay of one archived run: {"complete": true, "total_count": n, "jobs": [{"id", "conclusion"}, …]}; no signature is involved',
    },
    {
      flag: "--receipt <file.json>",
      for: ["ci-attention"],
      desc: "a live answer from a collector's signed receipt (read strictly: size-capped, no repeated keys); it must verify against --public-key, the scope flags and the clock, or the answer is DEFER",
    },
    {
      flag: "--public-key <file>",
      for: SCOPE_FOR,
      desc: "the collector's Ed25519 public key (PEM) that the operator pins; never taken from a receipt or a certificate",
    },
    {
      flag: "--repo <owner/name>",
      for: SCOPE_FOR,
      desc: "scope: the repository the attempt must belong to (all five scope flags together)",
    },
    {
      flag: "--workflow <path>",
      for: SCOPE_FOR,
      desc: "scope: the workflow file, such as .github/workflows/ci.yml",
    },
    {
      flag: "--run <id>",
      for: SCOPE_FOR,
      int: { min: 1, max: Number.MAX_SAFE_INTEGER },
      desc: "scope: the workflow run id",
    },
    {
      flag: "--attempt <n>",
      for: SCOPE_FOR,
      int: { min: 1, max: Number.MAX_SAFE_INTEGER },
      desc: "scope: the run attempt number",
    },
    { flag: "--sha <commit>", for: SCOPE_FOR, desc: "scope: the full 40-character commit SHA" },
    {
      flag: "--collect",
      for: ["ci-attention"],
      desc: "the trusted collector: read the attempt, every jobs page, then the attempt again from the GitHub API (anonymous, no token); refuse when total_count or the attempt object changes during the read; sign a receipt and print it",
    },
    {
      flag: "--private-key <file>",
      for: ["ci-attention"],
      requires: "--collect",
      desc: "the collector's Ed25519 private key (PEM); refused when other users can read the file",
    },
    {
      flag: "--keygen <dir>",
      for: ["ci-attention"],
      desc: "write a fresh collector key pair into <dir> (created 0700): collector-private.pem (0600) and collector-public.pem; an existing file is never overwritten, and an existing folder is refused when it is a symbolic link, belongs to another user, or group or others can write to it without the sticky bit",
    },
    {
      flag: "--now <seconds>",
      for: ["check"],
      int: { min: 0, max: Number.MAX_SAFE_INTEGER },
      desc: "sets the check's clock for a receipt answer's freshness, in seconds since the epoch (default: the clock now); a past value makes check accept a receipt that has expired by real time, so use it only to replay an archived run, never for a live answer",
    },
    {
      flag: "--json",
      desc: "print the certificate (reach, fsm, learn), the check result (check), the decision with its certificate (clarify, ci-attention), the receipt (--collect) or the key paths (--keygen) as JSON",
    },
  ],
  exit: [
    "0  a definite answer (YES or NO, a learned machine, a clarify ANSWER), a passed check, a signed receipt or a written key pair",
    "1  check failed (a tampered or malformed certificate, an unknown kind, a missing graph, a receipt answer without the operator's key and scope), refused input (an unreadable, oversized or invalid file, a state bound the answers refute, an existing key file) or a usage error",
    "2  undecided: ASK (the clarifying question is printed), DEFER (the evidence is invalid, unsigned, stale or out of scope, or the collector could not read a complete attempt) or WAIT; nothing is guessed",
  ],
  examples: [
    "forge certify reach --graph workflow.json --from plan --to deploy",
    "forge certify reach --imports --from src/cli.js --to src/brand.js --json > cert.json",
    "forge certify check cert.json --imports",
    "forge certify fsm --a left.json --b right.json",
    "forge certify learn --target machine.json --bound 3 --json > learned.json",
    "forge certify clarify --statuses success,skipped",
    "forge certify ci-attention --snapshot run.json",
    "forge certify ci-attention --receipt receipt.json --public-key collector-public.pem --repo owner/name --workflow .github/workflows/ci.yml --run 123 --attempt 1 --sha 0123456789abcdef0123456789abcdef01234567",
  ],
};

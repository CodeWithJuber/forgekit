# Spec: CLI time budgets, the Jev 0.20 cutoff, the npm guard

## Requirements

- **FR-001** (K): `confident(p, min)` returns true when `p >= min`, false when `1 - p >= min`, else null, so `confident(0.2)` is false and `confident(0.8)` is true, and `0.2000001` and `0.7999999` are null. Non-numbers are null.
- **FR-002** (J): `ask()` takes its default budget from the active explicit-command scope when one is set, else `JEV_MEMORY_TIMEOUT_MS` (2500). `chooseReplay()` uses the scope budget when set, else `JEV_HOOK_TIMEOUT_MS` (800). Hooks never open a scope, so they are unchanged.
- **FR-003** (J): `withExplicitBudget(timeoutMs, fn)` runs `fn` in such a scope and returns `{result, timeout}`; `timeout` is `{budgetMs, timedOut, layers}`. `JEV_CLI_TIMEOUT_MS` = 15000 is the default for explicit commands (hand-set from the review's 4.39-6.40 s Jev round trips).
- **FR-004** (J): a Jev call that returned no answer after at least its budget (measured with an injectable clock) is recorded as timed out, with its layer and the budget. Timed-out layers keep their rubric answer.
- **FR-005** (J): every `forge memory` form reads `--timeout <ms>` (an int 500-120000, already enforced by the registry), runs inside the scope with that value or 15000, adds `timeout` to the JSON output, and prints one line in the human output when a request timed out: `jev: timed out after <budget> ms in <layers> — the rubric's answer stands`. The line is printed only on a timeout.
- **FR-006** (I): `VET_CLI_TIMEOUT_MS` = 10000 (hand-set from the review's 4.7-5.0 s public API times); `DEFAULT_TIMEOUT_MS` stays 2500 for the hook. `parseVetFlags(argv)` returns `{json, cmdGiven, command, args, timeoutMs, error}`: it accepts `--timeout N` and `--timeout=N`, requires an integer 500-120000 (else `error` names the bound), defaults `timeoutMs` to 10000, and keeps the timeout value out of `args`.
- **FR-007** (I): each probed verdict's evidence carries `budgetMs` (the budget used) and `timedOut` (the lookups that ran out: `registry`, `deps.dev`, `osv`; empty when none). A lookup is "ran out" only when the abort came from the timer, not from another failure.
- **FR-008** (P): `npmInstall()` resolves npm through `npmCommand()`. With npm-cli.js beside node it runs `node npm-cli.js` as today. Without it, on non-Windows, it runs `npm` from PATH with no shell. On Windows (where `npm.cmd` needs a shell) it rejects with an error whose `code` is `ENPM_NOT_FOUND` and whose message lists the paths searched. `npmCliPath()` is unchanged.

## Design

Jev scope: a module-level `scope` in `src/jev_memory.js`, set by `withExplicitBudget` and restored in a `finally`; `ask()` records each call into it. The CLI handler wraps `memoryDryRun` in it, so no unowned file changes. Vet: `call()` inside `probePackage` labels each lookup and notes a lookup whose own timer aborted it; the budget and the list go on the evidence. npm: `npmCommand()` returns `{cmd, prefix}` or throws the typed error.

## Areas of concern
- The timeout detection for Jev is inferred from elapsed time because `src/jev.js` swallows the spawn error; a slow failure past the budget is read as a timeout. Acceptable: both leave the rubric in charge.
- The `vet` handler in `src/cli.js` is not ours; the coordinator wires `parseVetFlags`.

## Clarifications
- PATH fallback was chosen for non-Windows: the isolated cwd, `--ignore-scripts` and the stripped `npm_config_*` environment still apply, so the safety properties do not rest on which npm binary runs.

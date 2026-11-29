### Added

- **Code Mode for supervised runs: one script instead of many tool round trips.** With
  `"codeMode": true` in `harness/policy.yaml` (off by default), a run offers `run_script`. The
  model sends an ES module whose default export is `async (tools) => result`; `tools` has one async
  function per tool the run's policy shows, plus `read_step` and `tools.log`, and the system prompt
  lists a JSDoc signature for each, generated from its `inputSchema`. Every call the script makes
  travels to the harness over stdio and takes the direct-call path: input hook, policy gate and
  profile, the `toolCalls` budget, output hook and a step file marked `via: "run_script"` with
  `scriptStep`. A refused call rejects inside the script, which can catch it and carry on; a call
  that needs human approval is refused instead of pausing the run; `run_script` cannot call
  itself; at most 4 calls run at once, numbered in the order they started. The script runs in a
  realm of its own (never a contextified host object, so no prototype chain reaches the host's
  `Function`) with no Node.js globals, no imports and no code generation from strings, inside a
  permission-model process with no file access, child processes, workers or environment, a 128 MB
  heap and a time limit; that process also drops `fetch`, `WebSocket` and its module loaders
  before the script runs, since Node 20–24 do not confine sockets. A regression test proves a
  script cannot reach `process` or open a socket. Only the script's status, a one-line ledger of its calls, its
  log lines and its returned JSON reach the model, within `scriptMaxOutputBytes`; the full outputs
  stay in the step files. New budget keys: `scriptTimeoutMs` (default 30000), `scriptMaxCalls`
  (50) and `scriptMaxOutputBytes` (20000). Each script logs a `codemode.script` event, and
  `forge harness stats` adds `scripts` and `scriptTokensSaved`, estimated as
  ceil(innerOutputBytes/4) − ceil(returnedBytes/4). In the test fixture, a script that read 8 log
  files and returned their 2 error lines kept 28,244 bytes of tool output out of the window for a
  404-byte result: an estimated 6,960 tokens (99%). `forge harness status` shows `codeMode`.

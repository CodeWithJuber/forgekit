#!/usr/bin/env node
// Status-line side job: keep Claude Code's `rate_limits` (5-hour and weekly windows, given to the
// status line since Claude Code 2.1.80 on Pro, Max and Ultra) for `forge quota`. It reads the same
// JSON the status line got, writes a snapshot only when a value changed (or every ten minutes),
// prints nothing and never fails loudly: a status line must not break over bookkeeping.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let raw = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  raw += chunk;
  if (raw.length > 1000000) break;
}
try {
  const input = JSON.parse(raw);
  if (input?.rate_limits) {
    const here = dirname(fileURLToPath(import.meta.url));
    const { saveClaudeSnapshot } = await import(
      pathToFileURL(join(here, "..", "..", "src", "quota.js")).href
    );
    saveClaudeSnapshot(input);
  }
} catch {
  // not JSON, or forge's source is not beside the guards: nothing to keep
}

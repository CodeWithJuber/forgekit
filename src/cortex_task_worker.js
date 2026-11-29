// forge cortex task worker — runs one forge-cortex tool call off the server's main thread, so
// the server keeps answering tasks/get and tasks/cancel while a long tool walks the repository.
// The parent (cortex_tasks.js) starts one worker per task and terminates it on cancel.
import { parentPort, workerData } from "node:worker_threads";

const { tool, args, host } = workerData ?? {};
try {
  const { callTool } = await import("./cortex_mcp.js");
  const text = await callTool(tool, args ?? {}, host);
  parentPort?.postMessage(
    text === null ? { ok: false, message: `unknown tool: ${tool}` } : { ok: true, text },
  );
} catch (err) {
  parentPort?.postMessage({ ok: false, message: String(err?.message ?? err).slice(0, 300) });
}

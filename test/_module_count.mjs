// Preload helper for test/hook_latency.test.js: `node --import ./test/_module_count.mjs entry.js`.
// A `load` hook, running on the loader thread, appends the URL of every module the process
// actually loads from this repository's src/ folder to the file named by FORGE_MODULE_LOG.
import { appendFileSync } from "node:fs";
import { register } from "node:module";
import { isMainThread } from "node:worker_threads";

const SRC = new URL("../src/", import.meta.url).href;

if (isMainThread) register(import.meta.url);

export async function load(url, context, nextLoad) {
  if (url.startsWith(SRC) && process.env.FORGE_MODULE_LOG)
    appendFileSync(process.env.FORGE_MODULE_LOG, `${url}\n`);
  return nextLoad(url, context);
}

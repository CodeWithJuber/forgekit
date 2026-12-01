// Explicit opt-in. No network access during ordinary evaluation.
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { LOCOMO_URL, verifyExternal } from "./external.mjs";

const [, , destination] = process.argv;
if (!destination || process.argv.length !== 3) {
  throw new Error("Usage: node bench/memory_study/data/external_fetch.mjs /tmp/locomo10.json");
}
const response = await fetch(LOCOMO_URL);
if (!response.ok) throw new Error(`LoCoMo download returned HTTP ${response.status}`);
const bytes = Buffer.from(await response.arrayBuffer());
verifyExternal(bytes);
await mkdir(dirname(destination), { recursive: true });
const temp = `${destination}.${randomUUID()}.tmp`;
try {
  await writeFile(temp, bytes, { flag: "wx" });
  await rename(temp, destination);
} finally {
  await rm(temp, { force: true });
}
console.log(`Verified LoCoMo file written to ${destination}`);

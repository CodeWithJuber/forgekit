// Emit only the strings an encoder is allowed to see. Gold evidence is never encoded as an annotation.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { datasets } from "./datasets.mjs";
import { embeddingInputs, embeddingQueryInputs } from "./methods.mjs";

const { values } = parseArgs({
  options: { external: { type: "string" }, out: { type: "string" } },
});
if (!values.out)
  throw new Error("Specify --out <private JSON path> and optionally --external <locomo10.json>");
const texts = new Set();
for (const ws of datasets(values.external)) {
  for (const input of embeddingInputs(ws.sessions)) texts.add(input);
  for (const q of ws.questions) {
    for (const text of embeddingQueryInputs(q.query)) texts.add(text);
  }
}
writeFileSync(values.out, JSON.stringify([...texts].sort()), { mode: 0o600 });
console.log("Wrote %d unique inputs.", texts.size);

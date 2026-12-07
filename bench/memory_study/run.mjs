// node bench/memory_study/run.mjs --out /tmp/study/results [--external path] [--vectors path]
import { createHash } from "node:crypto";
import {
  createReadStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { analyze } from "./analyze.mjs";
import { relaxedCitation } from "./citation_sensitivity.mjs";
import { containsSurface, surfaceEligible } from "./data/external-surface.mjs";
import { datasets, digest } from "./datasets.mjs";
import { fitGates, gateConfidence, shouldAbstain } from "./gate.mjs";
import { prepareMethods } from "./methods.mjs";
import { pack, score, tokenCount } from "./scoring.mjs";
import { TOKENIZER_SHA256 } from "./tokenizer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const budgets = [256, 512, 1024];
const { values } = parseArgs({
  options: {
    out: { type: "string" },
    external: { type: "string" },
    vectors: { type: "string" },
  },
});
if (!values.out)
  throw new Error("Specify --out <results directory>. See bench/memory_study/README.md.");

async function loadVectors(path) {
  if (!path) return {};
  const meta = JSON.parse(readFileSync(`${path}.meta.json`, "utf8"));
  if (
    meta.revision !== "751bff37182d3f1213fa05d7196b954e230abad9" ||
    meta.assets?.["model.onnx"] !==
      "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1" ||
    meta.assets?.["tokenizer.json"] !==
      "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"
  ) {
    throw new Error("Unrecognized encoder metadata");
  }
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  stream.on("data", (chunk) => hash.update(chunk));
  const cache = new Map();
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    const { key, vector } = JSON.parse(line);
    if (
      cache.has(key) ||
      !/^[0-9a-f]{64}$/.test(key) ||
      !Array.isArray(vector) ||
      vector.length !== 384 ||
      !vector.every(Number.isFinite)
    )
      throw new Error("Invalid vector entry");
    cache.set(key, Float32Array.from(vector));
  }
  if (hash.digest("hex") !== meta.sha256 || cache.size !== meta.count)
    throw new Error("Vector cache integrity failure");
  return { vectorFor: (text) => cache.get(digest(text)), meta };
}

const nativeFiles = [
  "math.js",
  "raw_recall.js",
  "retrieval.js",
  "secrets.js",
  "transcripts.js",
  "util.js",
];

function codeHashes() {
  const files = readdirSync(here, { recursive: true })
    .filter(
      (name) =>
        !name.startsWith(`results${sep}`) &&
        /\.(mjs|py)$/.test(name) &&
        !name.endsWith(".test.mjs"),
    )
    .map((name) => join(here, name));
  files.push(...nativeFiles.map((n) => join(root, "src", n)));
  files.push(
    join(here, "PROTOCOL.md"),
    join(here, "SENSITIVITY.md"),
    join(here, "neural/requirements.txt"),
  );
  return Object.fromEntries(
    files
      .sort()
      .map((file) => [relative(root, file).split(sep).join("/"), digest(readFileSync(file))]),
  );
}

const files = codeHashes();
const nativeSignature = digest(nativeFiles.map((n) => files[`src/${n}`]).join(""));
const workspaces = datasets(values.external);
const { vectorFor, meta } = await loadVectors(values.vectors);
const rows = [];
const corpusInfo = [];
for (const ws of workspaces) {
  const methods = await prepareMethods(ws.sessions, { vectorFor });
  const history = ws.sessions.flatMap((s) => s.turns.map((t) => t.text));
  corpusInfo.push({
    corpus: ws.corpus,
    workspace: ws.id,
    cluster: ws.cluster,
    split: ws.split,
    sessions: ws.sessions.length,
    turns: history.length,
    bodyTokens: tokenCount(history.join("\n\n")),
    questions: ws.questions.length,
    answerable: ws.questions.filter((q) => q.gold.length).length,
    sha256: digest(JSON.stringify(ws)),
  });
  for (const q of ws.questions) {
    for (const method of methods) {
      const candidates = await method.retrieve(q.query);
      for (const budget of budgets) {
        const packed = pack(candidates, budget, { contiguous: method.packing === "contiguous" });
        const outcome = score(packed, q);
        if (packed.tokens > budget) throw new Error("Evidence over budget");
        const surface = surfaceEligible(q)
          ? containsSurface(packed.items.map((i) => i.text).join("\n\n"), q)
          : null;
        rows.push({
          corpus: ws.corpus,
          workspace: ws.id,
          cluster: ws.cluster,
          split: ws.split,
          question: q.id,
          kind: q.kind,
          answerable: q.gold.length > 0,
          multi: q.gold.length > 0 && q.gold.every((set) => set.length > 1),
          annotatedHazard: q.hazards.length > 0,
          method: method.name,
          budget,
          tokens: packed.tokens,
          citationLocalized:
            ws.corpus === "locomo" && q.gold.length && !method.surfaceOnly
              ? relaxedCitation(packed, q)
              : null,
          ...outcome,
          complete: method.surfaceOnly ? null : outcome.complete,
          surface,
          surfaceOnly: !!method.surfaceOnly,
          confidence: gateConfidence(q.query, packed),
        });
      }
    }
  }
}

const gates = fitGates(rows);
for (const row of rows) {
  row.gateAbstained =
    row.budget === 512 && Object.hasOwn(gates, row.method)
      ? Number(shouldAbstain(row.confidence, gates[row.method]))
      : null;
}
const analysis = analyze(rows);
const manifest = {
  schema: 1,
  referenceRelease: "v2.4.0",
  matchesReferenceRetrievalSources:
    nativeSignature === "c81ea104b8b36b047e1fbd02aa5fc8b67841af92cf63d8cfb27af95ff0380ca2",
  releaseCommit: "0dc5bf9435d7c40aaae4af0e02ef6882a4a64ba9",
  protocolCommit: "20bdaa256e7e961f0a8b47519d1c080a0d4ab370",
  sensitivityCommit: "ffdfdbd55f28e54cb9560b0724b437d3b566f173",
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  budgets,
  tokenizer: "r50k_base",
  tokenizerSha256: TOKENIZER_SHA256,
  files,
  encoder: meta ?? null,
  gates,
  workspaces: corpusInfo,
  observations: rows.length,
  externalSha256: values.external ? digest(readFileSync(values.external)) : null,
};
mkdirSync(values.out, { recursive: true });
function save(name, buffer) {
  const path = join(values.out, name);
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, buffer);
  renameSync(tmp, path);
}
save(
  "trials.jsonl.gz",
  gzipSync(rows.map((row) => `${JSON.stringify(row)}\n`).join(""), { level: 9 }),
);
save("summary.json.gz", gzipSync(`${JSON.stringify(analysis)}\n`, { level: 9 }));
save("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  JSON.stringify(
    { observations: rows.length, workspaces: workspaces.length, primary: analysis.primary },
    null,
    2,
  ),
);

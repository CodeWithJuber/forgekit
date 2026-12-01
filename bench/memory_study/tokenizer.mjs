// Frozen GPT-2/r50k_base ordinary-text byte-pair encoding. No special tokens.
// Install the public vocabulary once; all evaluations thereafter run offline.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const TOKENIZER_SHA256 = "306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930";
export const TOKENIZER_URL =
  "https://openaipublic.blob.core.windows.net/encodings/r50k_base.tiktoken";
const vocabPath =
  process.env.FORGEKIT_MEMORY_VOCAB ||
  join(homedir(), ".cache", "forgekit-memory-study", "gpt2.tiktoken");
const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");
let ranks;
const pieceCounts = new Map();

// The GPT-2 regex in openai/tiktoken, including Unicode White_Space semantics.
const pieces =
  /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\p{White_Space}\p{L}\p{N}]+|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}+/gu;

function loadVocabulary() {
  if (ranks) return ranks;
  let buffer;
  try {
    buffer = readFileSync(vocabPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(
      "Missing r50k_base vocabulary. Run node bench/memory_study/tokenizer.mjs --fetch or set FORGEKIT_MEMORY_VOCAB to the verified file.",
    );
  }
  if (digest(buffer) !== TOKENIZER_SHA256) throw new Error("r50k_base vocabulary SHA-256 mismatch");
  const loaded = new Map();
  for (const line of buffer.toString("ascii").trimEnd().split("\n")) {
    const [base64, rank] = line.split(" ");
    loaded.set(Buffer.from(base64, "base64").toString("latin1"), Number(rank));
  }
  ranks = loaded;
  return ranks;
}

function countPiece(piece, vocabulary) {
  if (pieceCounts.has(piece)) return pieceCounts.get(piece);
  const bytes = Buffer.from(piece, "utf8").toString("latin1");
  let count = 1;
  if (!vocabulary.has(bytes)) {
    const parts = bytes.split("");
    while (parts.length > 1) {
      let bestRank = Infinity;
      let bestIndex = -1;
      for (let i = 0; i < parts.length - 1; i++) {
        const rank = vocabulary.get(parts[i] + parts[i + 1]);
        if (rank < bestRank) {
          bestRank = rank;
          bestIndex = i;
        }
      }
      if (bestIndex < 0) break;
      parts.splice(bestIndex, 2, parts[bestIndex] + parts[bestIndex + 1]);
    }
    count = parts.length;
  }
  if (pieceCounts.size >= 50000) pieceCounts.clear();
  pieceCounts.set(piece, count);
  return count;
}

export function tokenCount(text) {
  if (typeof text !== "string") throw new TypeError("tokenCount expects a string");
  const vocabulary = loadVocabulary();
  let tokens = 0;
  for (const match of text.matchAll(pieces)) tokens += countPiece(match[0], vocabulary);
  return tokens;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== "--fetch") {
    throw new Error("Usage: node bench/memory_study/tokenizer.mjs --fetch");
  }
  const response = await fetch(TOKENIZER_URL);
  if (!response.ok) throw new Error(`Vocabulary fetch failed (HTTP ${response.status})`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (digest(buffer) !== TOKENIZER_SHA256)
    throw new Error("Downloaded vocabulary SHA-256 mismatch");
  mkdirSync(dirname(vocabPath), { recursive: true });
  const temporary = `${vocabPath}.${process.pid}.tmp`;
  writeFileSync(temporary, buffer, { flag: "wx" });
  renameSync(temporary, vocabPath);
  console.log(`Verified GPT-2 vocabulary at ${vocabPath}`);
}

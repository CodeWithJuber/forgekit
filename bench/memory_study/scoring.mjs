import { tokenCount } from "./tokenizer.mjs";

export { tokenCount };

const separator = "\n\n";
const whitespaceAtStart = /^\p{White_Space}/u;
const whitespaceAtEnd = /\p{White_Space}$/u;
const lengthCache = new Map();

function candidateCost(text) {
  if (lengthCache.has(text)) return lengthCache.get(text);
  const tokens = tokenCount(text);
  if (lengthCache.size >= 30000) lengthCache.clear();
  lengthCache.set(text, tokens);
  return tokens;
}

// Join complete candidate strings, in rank order, including the actual separator cost.
// Oversized candidates are skipped. Repeated text consumes budget every time it is sent.
export function pack(candidates, budget, { contiguous = false } = {}) {
  if (!Array.isArray(candidates)) throw new TypeError("Expected an array of retrieval candidates");
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError("Invalid context budget");
  const items = [];
  let context = "";
  let tokens = 0;
  let proposed = false;
  for (const item of candidates) {
    if (typeof item.text !== "string") throw new TypeError("Candidate text must be a string");
    if (!item.text.trim()) continue;
    proposed = true;
    if (tokens === budget) break;
    let cost;
    if (items.length === 0) {
      cost = candidateCost(item.text);
    } else if (!whitespaceAtEnd.test(context) && !whitespaceAtStart.test(item.text)) {
      // Between two non-whitespace characters the GPT-2 regex produces two single
      // newline pre-tokens. Neither adjacent non-whitespace piece can change.
      cost = tokens + 2 + candidateCost(item.text);
    } else {
      cost = tokenCount(context + separator + item.text);
    }
    if (cost > budget) {
      if (contiguous) break;
      continue;
    }
    context = items.length ? context + separator + item.text : item.text;
    items.push(item);
    tokens = cost;
  }
  return { items, tokens, proposed };
}

export function deliveredParts(items) {
  return items.flatMap((item) => {
    if (!Array.isArray(item.refs)) throw new TypeError("Candidate missing provenance references");
    // For singleton-origin text, the complete item has precisely one origin.
    const parts =
      item.parts ?? (item.refs.length === 1 ? [{ ...item.refs[0], text: item.text }] : null);
    if (!Array.isArray(parts))
      throw new TypeError("Multi-turn candidate requires aligned text parts");
    for (const part of parts) {
      if (!item.refs.some((ref) => ref.session === part.session && ref.turn === part.turn)) {
        throw new Error("Source part is missing from candidate references");
      }
      if (typeof part.text !== "string" || !item.text.includes(part.text)) {
        throw new Error("Source part contains text outside the delivered context");
      }
    }
    return parts;
  });
}

export function score(packed, question) {
  const parts = deliveredParts(packed.items);
  const present = (anchor) => {
    if (typeof anchor.quote !== "string" || anchor.quote.length === 0) {
      throw new Error("Evidence anchor must include a nonempty literal quote");
    }
    return parts.some(
      (part) =>
        part.session === anchor.session &&
        part.turn === anchor.turn &&
        part.text.includes(anchor.quote),
    );
  };
  if (
    !Array.isArray(question.gold) ||
    question.gold.some((group) => !Array.isArray(group) || !group.length)
  ) {
    throw new Error("Gold must contain only nonempty sufficient-evidence sets");
  }
  const complete = question.gold.length
    ? Number(question.gold.some((group) => group.every(present)))
    : null;
  return {
    complete,
    hazard: Number((question.hazards ?? []).some(present)),
    abstained: Number(!packed.proposed),
    emptyContext: Number(packed.items.length === 0),
  };
}

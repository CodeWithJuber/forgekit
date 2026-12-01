// Companion to full-utterance LoCoMo scoring: source localization can succeed
// even if the visible fragment omits the fact that answers the question.
import { deliveredParts } from "./scoring.mjs";

const words = (text) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

// Materialize windows from the gold utterance; never combine words from different
// visible turns or fragments, even when multiple hits cover the same source turn.
const cache = new WeakMap();
function goldWindows(anchor) {
  if (cache.has(anchor)) return cache.get(anchor);
  const tokens = words(anchor.quote);
  const size = Math.min(5, tokens.length);
  const windows = new Set();
  if (size) {
    for (let i = 0; i <= tokens.length - size; i++)
      windows.add(tokens.slice(i, i + size).join(" "));
  }
  const result = { size, windows };
  cache.set(anchor, result);
  return result;
}

export function relaxedCitation(packed, question) {
  if (!question.gold.length) return null;
  const parts = deliveredParts(packed.items);
  const localized = (anchor) => {
    const { size, windows } = goldWindows(anchor);
    if (!size) return false;
    return parts.some((part) => {
      if (part.session !== anchor.session || part.turn !== anchor.turn) return false;
      const tokens = words(part.text);
      for (let i = 0; i <= tokens.length - size; i++) {
        if (windows.has(tokens.slice(i, i + size).join(" "))) return true;
      }
      return false;
    });
  };
  return Number(question.gold.some((set) => set.length > 0 && set.every(localized)));
}

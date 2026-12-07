// The tokenizer of src/intent.js: its stop set and n-grams, on their own so that modules which
// only tokenize (the knowledge router, learned-skill grouping, symbol reuse) do not load the
// intent classifier and the hook session file it reads. NOTE: intentGrams is NOT route.js
// contentGrams. Route's STOP set strips generic task verbs (fix/add/build/…) because they
// carry no COMPLEXITY signal, but they are exactly the INTENT signal. Same math, different
// stop-set data.

// Function words ONLY (English + Hinglish auxiliaries/pronouns). Task verbs stay —
// they are the intent signal (see module header). Exported because knowledge_router routes on
// a signal this set removes (first person: "i prefer …" is a personal fact), so it subtracts
// the pronouns before tokenizing.
export const INTENT_STOP = new Set(
  (
    "a an the in on of to for with and or is are be it its this that as at by from into up out " +
    "my your our their please can you i we " +
    "hai hain ho raha rahi ka ki ke ko par mein se aur yeh ye iska isko"
  ).split(" "),
);

const stem = (t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t);

/** Same shape as route.js contentGrams — different stop-set (function words only, overridable
 *  for callers whose signal lives in a word this set drops). */
export function intentGrams(text, stop = INTENT_STOP) {
  const toks = String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !stop.has(t))
    .map(stem);
  const grams = new Set(toks);
  for (let i = 0; i + 1 < toks.length; i++) grams.add(`${toks[i]} ${toks[i + 1]}`);
  return grams;
}

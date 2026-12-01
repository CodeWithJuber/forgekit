// Secondary diagnostic. Literal answer presence does not establish attribution,
// temporal scope, entailment or the accuracy of an answer generator.
const GENERIC = new Set([
  "yes",
  "no",
  "maybe",
  "unknown",
  "none",
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "they",
  "them",
  "she",
  "her",
  "him",
  "his",
  "its",
  "their",
  "was",
  "were",
]);

function normalize(value) {
  return (
    String(value)
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ");
}

function containsPhrase(text, phrase) {
  return ` ${normalize(text)} `.includes(` ${phrase} `);
}

// Determine eligibility exclusively from the published annotations and cited text.
export function eligibleSurface(answer, references) {
  if (typeof answer !== "string" && typeof answer !== "number") return null;
  if (/[,;|/\n]|\b(?:and|or)\b/i.test(String(answer))) return null;
  const phrase = normalize(answer);
  const words = phrase.split(" ");
  if (
    words.length > 8 ||
    !words.some((w) => !GENERIC.has(w) && (/^\d{2,}$/.test(w) || /\p{L}{3}/u.test(w)))
  )
    return null;
  return references.some((r) => containsPhrase(r.quote, phrase)) ? phrase : null;
}

export function surfaceEligible(question) {
  return typeof question.answerSurface === "string" && question.answerSurface.length > 0;
}

export function containsSurface(packedText, question) {
  if (typeof packedText !== "string") throw new TypeError("Expected the rendered context string");
  return Number(surfaceEligible(question) && containsPhrase(packedText, question.answerSurface));
}

// Word lists for the humanize command (src/humanize.js): the decoration patterns it counts, the
// function words its voice profile measures, the stopwords that separate content words, and
// the cue words for promises and feelings. Data only; nothing runs at import time.

/** Function words whose rates form part of the voice profile (one feature each). */
export const FUNCTION_WORDS = [
  "the",
  "a",
  "an",
  "and",
  "but",
  "or",
  "so",
  "of",
  "to",
  "in",
  "on",
  "for",
  "with",
  "at",
  "by",
  "from",
  "that",
  "this",
  "it",
  "is",
  "was",
  "be",
  "are",
  "as",
  "not",
  "if",
  "we",
  "you",
  "they",
  "there",
  "which",
  "just",
];

/** Words that carry no content of their own; everything else counts as a content word. */
export const STOPWORDS = new Set([
  ...FUNCTION_WORDS,
  ..."i me my mine myself we us our ours you your yours he him his she her hers they them their theirs it its itself one ones".split(
    " ",
  ),
  ..."am is are was were been being be do does did doing done have has had having will would shall should can could may might must".split(
    " ",
  ),
  ..."what who whom whose when where why how all any both each few more most other some such no nor only own same than too very s t".split(
    " ",
  ),
  ..."about above after again against before below between during into out over through under until up down off once here then these those".split(
    " ",
  ),
  ..."because while also yet still even ever now well back much many lot lots get got make made let us i'm it's we're you're they're".split(
    " ",
  ),
  ..."don't doesn't didn't isn't aren't wasn't weren't won't can't couldn't wouldn't shouldn't i've we've you've i'll we'll you'll i'd we'd".split(
    " ",
  ),
]);

/**
 * Decoration categories counted for D = (1/n) Σ w_k c_k. `words` match whole words
 * (case-insensitive); `patterns` are regexes tried on each sentence; `start` patterns only
 * at the start of a sentence. A triad is counted separately in humanize.js.
 */
export const DECORATION = {
  intensifier: {
    weight: 1,
    words: [
      "very",
      "really",
      "truly",
      "extremely",
      "incredibly",
      "absolutely",
      "totally",
      "utterly",
      "highly",
      "deeply",
      "super",
      "remarkably",
      "exceptionally",
      "insanely",
      "massively",
      "hugely",
    ],
  },
  hype: {
    weight: 1.5,
    words: [
      "game-changer",
      "game-changing",
      "revolutionary",
      "revolutionize",
      "revolutionise",
      "cutting-edge",
      "groundbreaking",
      "ground-breaking",
      "seamless",
      "seamlessly",
      "powerful",
      "robust",
      "innovative",
      "world-class",
      "best-in-class",
      "next-level",
      "state-of-the-art",
      "unleash",
      "supercharge",
      "transformative",
      "disruptive",
      "delve",
      "elevate",
      "unlock",
      "empower",
      "synergy",
      "paradigm",
      "effortless",
      "effortlessly",
      "stunning",
      "amazing",
      "awesome",
      "incredible",
      "mind-blowing",
      "unparalleled",
      "unprecedented",
      "tapestry",
      "testament",
      "vibrant",
      "pivotal",
      "unmatched",
      "ultimate",
    ],
  },
  contrast: {
    weight: 2,
    patterns: [
      /\b(?:isn't|aren't|wasn't|weren't|is not|are not|was not|not)\s+(?:just|only|merely|simply)\b/i,
      /\bmore than (?:just )?(?:a|an)\b/i,
      /\bit'?s not about\b[^.!?]*\bit'?s about\b/i,
    ],
  },
  opener: {
    weight: 1.5,
    start: [
      /^(?:i'm|i am|we're|we are)\s+(?:thrilled|excited|delighted|happy|pleased|proud)\b/i,
      /^in today'?s\b/i,
      /^in the (?:ever-changing |fast-paced )?world of\b/i,
      /^let'?s (?:dive|explore|take a look)\b/i,
      /^(?:imagine|picture this)\b/i,
      /^here'?s the thing\b/i,
      /^it'?s no secret\b/i,
      /^have you ever\b/i,
      /^in this (?:article|post|guide)\b/i,
      /^(?:great|good) question\b/i,
    ],
  },
  closer: {
    weight: 1.5,
    start: [
      /^in (?:conclusion|summary|short)\b/i,
      /^to (?:sum up|summarize|summarise|conclude)\b/i,
      /^(?:ultimately|overall|all in all),/i,
      /^at the end of the day\b/i,
      /^the bottom line\b/i,
      /^(?:i )?hope this helps\b/i,
      /^feel free to\b/i,
    ],
  },
  // Abstract verbs that name no action anyone could watch; the edit is a concrete verb.
  abstract: {
    weight: 1,
    words: [
      "utilize",
      "utilise",
      "utilizes",
      "utilizing",
      "leverage",
      "leverages",
      "leveraging",
      "facilitate",
      "facilitates",
      "optimize",
      "optimise",
      "optimizes",
      "streamline",
      "streamlines",
      "enhance",
      "enhances",
      "operationalize",
      "incentivize",
      "ideate",
    ],
  },
  // Template structures: scaffolding a model reaches for whatever the content.
  template: {
    weight: 1.5,
    start: [
      /^in a world where\b/i,
      /^let'?s break (?:it|this) down\b/i,
      /^here'?s (?:why|how|what)\b/i,
      /^whether you'?re\b/i,
      /^(?:the )?key takeaways?\b/i,
      /^tl;?dr\b/i,
    ],
    patterns: [/^\*\*[^*]{1,40}\*\*:/],
  },
  triad: { weight: 1 },
};

/**
 * Presets for the validation gate: the sentence-length range most sentences must fall in,
 * the minimum natural-rhythm score (0–10) and the most the rewrite may drift from the draft.
 */
export const PRESETS = {
  general: { min: 8, max: 25, rhythm: 4, drift: 0.6, share: 0.8 },
  blog: { min: 8, max: 25, rhythm: 4, drift: 0.6, share: 0.8 },
  email: { min: 6, max: 22, rhythm: 3.5, drift: 0.5, share: 0.8 },
  docs: { min: 8, max: 25, rhythm: 3, drift: 0.5, share: 0.8 },
  social: { min: 5, max: 20, rhythm: 4, drift: 0.7, share: 0.8 },
};

/** Words that name a date: locked like numbers and names. */
export const DATE_WORDS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

/** A sentence carrying one of these makes a promise the facts must back. */
export const PROMISE_RE =
  /\b(?:will|won't|we'll|i'll|guarantee[sd]?|promise[sd]?|commit(?:s|ted)? to|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|the end of))\b/i;

/** Feeling words; a feeling is a claim the facts must name. */
export const FEELING_WORDS = [
  "thrilled",
  "excited",
  "delighted",
  "proud",
  "happy",
  "love",
  "passionate",
  "honored",
  "honoured",
  "grateful",
  "glad",
  "pleased",
  "sad",
  "sorry",
  "worried",
  "concerned",
  "frustrated",
];

/** Number words read as numbers for claim matching ("Forty" backs and is backed by "40"). */
export const NUMBER_WORDS = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  thousand: 1000,
  dozen: 12,
  half: 0.5,
};

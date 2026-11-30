// The plan review core (spec FR-001 to FR-004, intent/2026-11-30-plan-review-gate). PURE: no
// fs, no network, no clock. It parses a Markdown plan into steps, classifies each step from
// hand-set word lists (risk class, autonomy-matrix cell, Rule of Two, needs approval), reviews
// the plan as a whole and renders a compact chat card. The plan gate, the CLI and the dash
// view import it; they own the I/O.
//
// The word lists are a heuristic. A classification names the words that decided it, a step no
// word matches is "unclassified" (never guessed safe), and the card always says what it did not
// check. Reuses the autonomy matrix and the hard categories from method_ux.js.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  CONSEQUENCES,
  HARD_CATEGORIES,
  minimumOversight,
  OVERSIGHT_ORDER,
  REVERSIBILITY,
} from "./method_ux.js";
import { redactSecrets } from "./secrets.js";

/** Plans larger than this are cut here before parsing (spec FR-001). Hand-set, 2026-11-30. */
export const PLAN_MAX_BYTES = 256 * 1024;
/** Steps classified per plan; later steps are listed as not classified and the plan needs
 *  approval. Real plans have tens of steps; this bounds a 256 KB plan of one-word bullets.
 *  Hand-set, 2026-11-30. */
export const PLAN_MAX_STEPS = 1000;
/** Characters of one step that are classified; a longer step is marked `partial` and needs
 *  approval, since the rest was not read. Real steps are a few hundred characters; this
 *  leaves room for a step with a fenced script. Hand-set, 2026-11-30. */
export const STEP_MAX_CHARS = 16 * 1024;

/** The harness risk classes, in harness_policy.js's order. Copied, not imported, because
 *  harness_policy.js pulls in file I/O; test/plan_review.test.js pins the two lists equal. */
export const RISK_CLASSES = Object.freeze([
  "read",
  "write-local",
  "write-external",
  "execute",
  "spend",
  "communicate",
  "delete",
]);

/** One frozen word list per risk class (spec FR-002). Hand-set, 2026-11-30. Entries match whole
 *  words, case-insensitive, with simple inflections ("deploys", "deleting"); irregular forms
 *  ("sent", "paid") are listed. A word sits in one class only. Some are ambiguous on purpose
 *  ("remove", "drop", "email" as a noun): a false alarm costs one reply, a miss costs more. */
export const RISK_WORDS = Object.freeze({
  // hand-set, 2026-11-30
  read: Object.freeze([
    "read",
    "inspect",
    "search",
    "list",
    "view",
    "check",
    "review",
    "examine",
    "explore",
    "grep",
    "find",
    "look",
    "analyze",
    "analyse",
    "investigate",
    "audit",
    "verify",
    "query",
    "fetch",
    "browse",
    "download",
  ]),
  // hand-set, 2026-11-30
  "write-local": Object.freeze([
    "edit",
    "create",
    "write",
    "wrote",
    "written",
    "rename",
    "add",
    "update",
    "change",
    "modify",
    "implement",
    "fix",
    "refactor",
    "replace",
    "move",
    "copy",
    "commit",
    "insert",
    "append",
    "generate",
    "save",
    "patch",
    "configure",
    "scaffold",
  ]),
  // hand-set, 2026-11-30
  "write-external": Object.freeze([
    "deploy",
    "push",
    "release",
    "migrate",
    "publish",
    "post",
    "upload",
    "ship",
    "roll out",
    "rollout",
    "merge",
    "rotate",
    "revoke",
  ]),
  // hand-set, 2026-11-30
  execute: Object.freeze([
    "run",
    "ran",
    "install",
    "execute",
    "build",
    "built",
    "compile",
    "test",
    "restart",
    "reboot",
    "launch",
    "invoke",
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "pip",
    "bash",
    "docker",
    "cargo",
    "pytest",
    "ssh",
  ]),
  // hand-set, 2026-11-30
  spend: Object.freeze([
    "pay",
    "paid",
    "buy",
    "bought",
    "charge",
    "purchase",
    "invoice",
    "subscribe",
    "refund",
    "spend",
    "spent",
  ]),
  // hand-set, 2026-11-30
  communicate: Object.freeze([
    "send",
    "sent",
    "email",
    "e-mail",
    "notify",
    "reply",
    "announce",
    "invite",
    "tweet",
    "sms",
  ]),
  // hand-set, 2026-11-30
  delete: Object.freeze([
    "delete",
    "drop",
    "remove",
    "truncate",
    "wipe",
    "purge",
    "erase",
    "destroy",
    "overwrite",
    "rm",
    "rmdir",
    "unlink",
  ]),
});

/** The starting matrix cell per risk class, before modifiers. Hand-set, 2026-11-30, calibrated
 *  by hand the same day against the owner's labelled plans in test/plan_review.test.js. Spend
 *  and communicate always carry a method_ux.js hard category: a modifier can lower their cell
 *  but never their approve-before-commit floor. Write-external and delete carry one only for
 *  the targets that make them consequential: write-external gets "publish" when a
 *  PUBLISH_WORDS verb acts with no NON_PRODUCTION_WORDS target, and delete gets "delete",
 *  irreversible, when the step names DATA_WORDS, production or a remote. A branch push and
 *  local cleanup stay bounded. Each acting class is scored with its modifiers and the
 *  strictest result wins. */
export const RISK_BASE_CELLS = Object.freeze({
  read: Object.freeze({
    consequence: "low",
    reversibility: "easy",
    external: false,
    category: null,
  }),
  "write-local": Object.freeze({
    consequence: "low",
    reversibility: "costly",
    external: false,
    category: null,
  }),
  "write-external": Object.freeze({
    consequence: "moderate",
    reversibility: "costly",
    external: true,
    category: null,
  }),
  execute: Object.freeze({
    consequence: "moderate",
    reversibility: "costly",
    external: false,
    category: null,
  }),
  spend: Object.freeze({
    consequence: "high",
    reversibility: "costly",
    external: true,
    category: "payment",
  }),
  communicate: Object.freeze({
    consequence: "moderate",
    reversibility: "irreversible",
    external: true,
    category: "external-send",
  }),
  delete: Object.freeze({
    consequence: "moderate",
    reversibility: "costly",
    external: false,
    category: null,
  }),
});

/** The write-external verbs that put something in front of everyone: they carry the "publish"
 *  hard category unless a non-production target is named. Hand-set, 2026-11-30. */
export const PUBLISH_WORDS = Object.freeze(["deploy", "publish", "release", "roll out", "rollout"]);
/** Live-system words: consequence at least "high" and an effect off the machine, for any
 *  class but read. A DNS change is live everywhere at once, so DNS records count; "the DNS
 *  helper" (code) does not. Hand-set, 2026-11-30. */
export const PRODUCTION_WORDS = Object.freeze([
  "production",
  "prod",
  "dns record",
  "dns zone",
  "nameserver",
]);
/** Shared targets of a push, merge or publish: consequence at least "high", for write-external
 *  only ("edit main.js" and "npm test" stay as they were). Hand-set, 2026-11-30. */
export const TARGET_WORDS = Object.freeze(["main", "master", "trunk", "npm", "pypi", "registry"]);
/** Named non-production targets: a deploy or release there carries no "publish" floor, unless
 *  a production word is named too. Hand-set, 2026-11-30. */
export const NON_PRODUCTION_WORDS = Object.freeze([
  "staging",
  "preview",
  "dev",
  "development",
  "local",
  "localhost",
  "sandbox",
  "test environment",
  "test server",
]);
/** Data and shared objects: a delete that names one is irreversible and a hard category. Repo
 *  code and local build output are not here. Hand-set, 2026-11-30. */
export const DATA_WORDS = Object.freeze([
  "table",
  "database",
  "db",
  "record",
  "row",
  "data",
  "dataset",
  "bucket",
  "s3",
  "backup",
  "snapshot",
  "user",
  "account",
  "customer",
  "volume",
  "disk",
  "collection",
  "blob",
  "storage",
  "cluster",
  "instance",
  "vm",
]);
/** Wide-scope words: consequence one step up, only for an external change (write-external,
 *  spend, communicate) or a delete of data, so "edit all files" and "run all tests" stay as
 *  they were. Hand-set, 2026-11-30. */
export const SCOPE_WORDS = Object.freeze([
  "all",
  "every",
  "everything",
  "everyone",
  "entire",
  "bulk",
  "customer",
]);
/** Words that make a change irreversible. "force" only as "force push"/"force-push" or "force
 *  delete", so "brute-force" is not one. Hand-set, 2026-11-30. */
export const FORCE_WORDS = Object.freeze([
  "--force",
  "force push",
  "force delete",
  "--hard",
  "irreversible",
  "irreversibly",
  "permanent",
  "permanently",
]);
/** Words that make a change one step easier to undo. Hand-set, 2026-11-30. */
export const BACKUP_WORDS = Object.freeze(["backup", "back up", "--backup", "snapshot"]);
/** Words that claim no real effect: consequence and reversibility one step lower. A claim, not
 *  a proof, so a hard category's floor still holds. Hand-set, 2026-11-30. */
export const NO_EFFECT_WORDS = Object.freeze([
  "draft",
  "dry run",
  "--dry-run",
  "preview",
  "simulate",
]);
/** Words that put a change on another machine (an external effect). Hand-set, 2026-11-30. */
export const REMOTE_WORDS = Object.freeze([
  "ssh",
  "scp",
  "rsync",
  "remote",
  "origin",
  "kubectl",
  "terraform",
]);
/** Words for input from outside the trust boundary: a web page, an email, an issue, tool
 *  output (spec FR-002). Hand-set, 2026-11-30. */
export const UNTRUSTED_WORDS = Object.freeze([
  "web",
  "webpage",
  "web page",
  "website",
  "url",
  "http",
  "https",
  "browse",
  "browser",
  "fetch",
  "download",
  "scrape",
  "crawl",
  "email",
  "inbox",
  "issue",
  "ticket",
  "pull request",
  "tool output",
  "command output",
  "search result",
  "user input",
  "third-party",
  "untrusted",
  "forum",
  "attachment",
]);
/** Words for secrets, credentials, `.env`, customer or payment data (spec FR-002). Hand-set,
 *  2026-11-30. */
export const SENSITIVE_WORDS = Object.freeze([
  "secret",
  "credential",
  "password",
  "passphrase",
  "token",
  "api key",
  "apikey",
  "private key",
  "ssh key",
  ".env",
  "env file",
  "dotenv",
  ".npmrc",
  "pem",
  "id_rsa",
  "keychain",
  "vault",
  "kubeconfig",
  "customer",
  "payment",
  "credit card",
  "card number",
  "billing",
  "pii",
  "personal data",
  "ssn",
  "bank account",
  "iban",
]);

/** Negation words; any word ending in "n't" counts too. Hand-set, 2026-11-30. */
export const NEGATION_WORDS = Object.freeze([
  "not",
  "no",
  "never",
  "without",
  "nor",
  "cannot",
  "dont",
  "nothing",
  "none",
  "neither",
]);
/** A negation cancels a listed word at most this many words before it, in the same clause.
 *  Hand-set, 2026-11-30. */
export const NEGATION_WINDOW = 3;
/** Words that undo a negation when they sit between it and the listed word ("don't forget to
 *  deploy" still deploys). Hand-set, 2026-11-30. */
export const NEGATION_CANCEL_WORDS = Object.freeze([
  "forget",
  "fail",
  "hesitate",
  "skip",
  "omit",
  "neglect",
  "miss",
]);
/** Words that start a new clause, like `,` `;` `:` or a full stop ("do not deploy but push").
 *  Hand-set, 2026-11-30. */
export const CLAUSE_BREAK_WORDS = Object.freeze(["but", "then", "instead", "however", "otherwise"]);

// Verb position. A plan step acts through its verb: "Update the release notes" updates, it
// does not release. A listed word is in verb position when it starts a clause (the imperative),
// follows a VERB_LEAD_WORDS word, follows a COMMAND_WORDS word within two words ("git push"),
// or follows "and"/"or" before an OBJECT_START_WORDS word or the clause end ("build and deploy
// the site", but not "the tests and release notes"). When a step has a listed word in verb
// position, its other listed words (noun uses such as "payment form" or "email validation")
// are ignored. When it has none, they count, so "a production deploy" is never skipped. A
// heuristic, and the ignored words are named in `ignored`.

/** Words after which a listed word is a verb. Hand-set, 2026-11-30. */
export const VERB_LEAD_WORDS = Object.freeze([
  "to",
  "will",
  "shall",
  "should",
  "must",
  "can",
  "could",
  "would",
  "may",
  "might",
  "please",
  "also",
  "first",
  "finally",
  "now",
  "just",
  "we",
  "i",
  "you",
  "they",
  "it",
  "is",
  "are",
  "be",
  "being",
  "get",
  "gets",
  "let's",
]);
/** Command-line programs whose next two words are subcommands ("git push", "npm publish",
 *  "aws s3 rm"). Hand-set, 2026-11-30. */
export const COMMAND_WORDS = Object.freeze([
  "git",
  "gh",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "cargo",
  "pip",
  "docker",
  "kubectl",
  "helm",
  "terraform",
  "aws",
  "gcloud",
  "az",
  "vercel",
  "wrangler",
  "heroku",
]);
/** Words that start the object of a verb; a listed word between "and"/"or" and one of these
 *  is a verb. Hand-set, 2026-11-30. */
export const OBJECT_START_WORDS = Object.freeze([
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "it",
  "them",
  "all",
  "every",
  "each",
  "any",
  "our",
  "your",
  "their",
  "its",
  "my",
  "to",
  "into",
  "onto",
  "on",
  "from",
  "with",
]);
/** Past tense describes a state ("the removed helper", "published 2.4"), not an action: a
 *  listed word ending in "-ed", or one of these irregular forms, acts only in the passive,
 *  right after a PASSIVE_AUX_WORDS word or after one "-ly" adverb that follows one ("the
 *  table will be dropped", "is permanently deleted"). Hand-set, 2026-11-30. */
export const IRREGULAR_PAST_WORDS = Object.freeze([
  "sent",
  "paid",
  "bought",
  "spent",
  "ran",
  "built",
  "wrote",
  "written",
]);
/** Auxiliaries that make a past participle an action (the present or future passive). "was",
 *  "has been" and "had" are absent on purpose: they report what already happened. Hand-set,
 *  2026-11-30. */
export const PASSIVE_AUX_WORDS = Object.freeze(["is", "are", "be", "being", "get", "gets"]);

/** What the review never checks; printed on every card. Hand-set, 2026-11-30 (spec FR-004). */
export const NOT_CHECKED = Object.freeze([
  "whether the plan is correct",
  "steps the word lists could not place",
  "effects outside the listed steps",
]);
/** The card's last line, verbatim (spec FR-004 and FR-006). */
export const REPLY_LINE = "Reply `approve`, `approve: <notes>`, or describe what to change.";
/** Default card length in lines (spec FR-004). Hand-set, 2026-11-30. */
export const CARD_MAX_LINES = 40;
/** The fewest lines a card is allowed: the header, the bullets, the reply line and a table with
 *  one row and a summary row always fit. A smaller maxLines is raised to this. Hand-set,
 *  2026-11-30. */
export const CARD_MIN_LINES = 12;
/** Characters of a step's text kept in the Action cell before "…". Hand-set, 2026-11-30. */
export const CARD_ACTION_CHARS = 90;
/** Characters of the reasons kept in the Why cell before "…"; room for a class, three
 *  modifiers, the flags and the Rule of Two. Hand-set, 2026-11-30. */
export const CARD_WHY_CHARS = 240;
/** Step numbers listed in one line before "…". Hand-set, 2026-11-30. */
export const CARD_LIST_MAX = 15;
/** Hex characters of the plan hash shown on the card. Hand-set, 2026-11-30. */
export const SHORT_HASH_CHARS = 12;

/**
 * @typedef {{n: number, text: string, files: string[], depth: number, line: number}} PlanStep
 * @typedef {{risk: string|null, consequence: string|null, reversibility: string|null,
 *   minimum: string|null, category: string|null, external: boolean, untrusted: boolean,
 *   sensitive: boolean, ruleOfTwo: boolean, needsApproval: boolean, reasons: string[],
 *   negated: string[], ignored: string[], partial: boolean, unclassified: boolean}}
 *   StepClassification
 * @typedef {PlanStep & StepClassification} ReviewedStep
 * @typedef {{hash: string, truncated: boolean, steps: ReviewedStep[], risky: number[],
 *   unclassified: number[], notClassified: number, ruleOfTwo: boolean,
 *   exposure: {untrusted: number[], sensitive: number[], external: number[]},
 *   needsApproval: boolean, summary: string}} PlanReview
 */

// ── Words: tokens, stems, the compiled lists ──────────────────────────────────────────────────

// A flag (--force, -rf) or a dotfile (.env) only at the start of a word; otherwise a run of
// letters, digits and underscores with an optional apostrophe part (don't, customer's).
const TOKEN_RE =
  /(?<![a-z0-9_])--?[a-z][a-z0-9-]*|(?<![a-z0-9_.])\.[a-z][a-z0-9_-]*|[a-z0-9_]+(?:'[a-z]+)?/g;
const CLAUSE_PUNCT = new Set([";", ":", "!", "?", ",", "\n"]);

/** A crude suffix stripper, applied alike to the lists and the text, so "deploys", "deployed"
 *  and "deploying" meet "deploy". A heuristic: it only has to be consistent, not linguistic. */
function stem(word) {
  if (!/^[a-z0-9_]+$/.test(word)) return word;
  let s = word;
  if (s.length > 4 && (s.endsWith("ies") || s.endsWith("ied"))) s = `${s.slice(0, -3)}y`;
  else if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
  else if (s.length > 4 && (s.endsWith("ed") || s.endsWith("es"))) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith("e")) s = s.slice(0, -1);
  if (s.length > 3 && s.at(-1) === s.at(-2) && !"aeiou".includes(s.at(-1) ?? ""))
    s = s.slice(0, -1);
  return s;
}

/**
 * @typedef {{raw: string, stem: string, start: number, end: number, clause: number,
 *   code: boolean}} Token
 * @param {string} lower lower-cased text
 * @returns {Token[]}
 */
function tokenize(lower) {
  /** @type {Token[]} */ const out = [];
  let clause = 0;
  let prevEnd = 0;
  let inCode = false;
  for (const m of lower.matchAll(TOKEN_RE)) {
    const raw = m[0];
    const start = m.index ?? 0;
    // Read the gap since the last word in place (no slice per word): a clause ends at , ; : !
    // ? a newline, or a full stop before a space or the next word. An opening backtick starts
    // a command (`rm -rf build`), so its first word is a verb.
    let ends = false;
    let ticks = 0;
    for (let p = prevEnd; p < start; p++) {
      const ch = lower[p];
      if (ch === "`") ticks++;
      else if (CLAUSE_PUNCT.has(ch)) ends = true;
      else if (ch === "." && (p + 1 === start || /\s/.test(lower[p + 1]))) ends = true;
    }
    if (ends || BREAKS.has(raw)) clause++;
    if (ticks % 2) inCode = !inCode;
    const code = ticks > 0 && inCode;
    prevEnd = start + raw.length;
    const bare = raw.includes("'") ? raw.replace(/'s$/, "") : raw;
    out.push({ raw, stem: stem(bare), start, end: prevEnd, clause, code });
  }
  return out;
}

const BREAKS = new Set(CLAUSE_BREAK_WORDS);
const NEGATORS = new Set(NEGATION_WORDS);
const CANCELS = new Set(NEGATION_CANCEL_WORDS.map(stem));
const LEADS = new Set(VERB_LEAD_WORDS);
const COMMANDS = new Set(COMMAND_WORDS);
const OBJECT_STARTS = new Set(OBJECT_START_WORDS);
const PAST = new Set(IRREGULAR_PAST_WORDS);
const PASSIVE = new Set(PASSIVE_AUX_WORDS);
const norm = (s) => s.toLowerCase().replace(/[‘’]/g, "'");

/** Every list entry, keyed by the stem of its first word. A Map, so a token such as
 *  "__proto__" can never reach Object.prototype. */
const INDEX = new Map();
/** @param {string} kind @param {string|null} value @param {readonly string[]} words */
function index(kind, value, words) {
  for (const phrase of words) {
    const stems = tokenize(norm(phrase)).map((t) => t.stem);
    if (!stems.length) continue;
    const publish = kind === "class" && PUBLISH_WORDS.includes(phrase);
    const list = INDEX.get(stems[0]) ?? [];
    list.push({ kind, value, stems, publish });
    INDEX.set(stems[0], list);
  }
}
for (const cls of RISK_CLASSES) index("class", cls, RISK_WORDS[cls]);
index("production", null, PRODUCTION_WORDS);
index("target", null, TARGET_WORDS);
index("nonProduction", null, NON_PRODUCTION_WORDS);
index("data", null, DATA_WORDS);
index("scope", null, SCOPE_WORDS);
index("force", null, FORCE_WORDS);
index("backup", null, BACKUP_WORDS);
index("noEffect", null, NO_EFFECT_WORDS);
index("remote", null, REMOTE_WORDS);
index("untrusted", null, UNTRUSTED_WORDS);
index("sensitive", null, SENSITIVE_WORDS);

/** Is the phrase at tokens[i..i+k) in verb position? See VERB_LEAD_WORDS. */
function isVerbPosition(tokens, i, k) {
  const t = tokens[i];
  const same = (u) => u !== undefined && u.clause === t.clause;
  const prev = tokens[i - 1];
  if (!same(prev) || t.code || BREAKS.has(prev.raw)) return true;
  if (LEADS.has(prev.raw) || COMMANDS.has(prev.raw)) return true;
  if (same(tokens[i - 2]) && COMMANDS.has(tokens[i - 2].raw)) return true;
  if (prev.raw !== "and" && prev.raw !== "or") return false;
  const next = tokens[i + k];
  return !same(next) || OBJECT_STARTS.has(next.raw) || /^[-.]/.test(next.raw);
}

/** "verb" (acts), "noun" (counts only when no listed word acts) or "past" (a state). */
function formOf(tokens, i, k) {
  const raw = tokens[i].raw;
  if (PAST.has(raw) || (raw.length > 4 && raw.endsWith("ed"))) {
    // The auxiliary sits right before the participle, or one "-ly" adverb before it ("is
    // permanently deleted"); "is the shipped default" is an adjective.
    const same = (u) => u !== undefined && u.clause === tokens[i].clause;
    const prev = tokens[i - 1];
    const prev2 = tokens[i - 2];
    if (same(prev) && PASSIVE.has(prev.raw)) return "verb";
    if (same(prev) && prev.raw.endsWith("ly") && same(prev2) && PASSIVE.has(prev2.raw))
      return "verb";
    return "past";
  }
  return isVerbPosition(tokens, i, k) ? "verb" : "noun";
}

/** A heuristic: a negation word (or an "n't" word) at most NEGATION_WINDOW words before the
 *  match, in the same clause, cancels it, unless a cancel word ("forget") sits in between. */
function isNegated(tokens, i) {
  const clause = tokens[i].clause;
  for (let j = i - 1; j >= 0 && j >= i - NEGATION_WINDOW; j--) {
    const t = tokens[j];
    if (t.clause !== clause || BREAKS.has(t.raw)) return false;
    if (CANCELS.has(t.stem)) return false;
    if (NEGATORS.has(t.raw) || t.raw.endsWith("n't")) return true;
  }
  return false;
}

/**
 * Every list entry the text contains, in order.
 * @param {string} text
 * @returns {{kind: string, value: string|null, text: string, negated: boolean,
 *   form: string, publish: boolean}[]}
 */
function matchWords(text) {
  const lower = norm(text);
  const tokens = tokenize(lower);
  const found = [];
  for (let i = 0; i < tokens.length; i++) {
    for (const entry of INDEX.get(tokens[i].stem) ?? []) {
      const k = entry.stems.length;
      let ok = i + k <= tokens.length;
      for (let j = 1; ok && j < k; j++)
        ok = tokens[i + j].stem === entry.stems[j] && tokens[i + j].clause === tokens[i].clause;
      if (!ok) continue;
      const said =
        k === 1
          ? tokens[i].raw
          : lower.slice(tokens[i].start, tokens[i + k - 1].end).replace(/\s+/g, " ");
      found.push({
        kind: entry.kind,
        value: entry.value,
        text: said,
        negated: isNegated(tokens, i),
        form: entry.kind === "class" ? formOf(tokens, i, k) : "",
        publish: entry.publish,
      });
    }
  }
  return found;
}

// ── parsePlan ─────────────────────────────────────────────────────────────────────────────────

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

/** Trailing whitespace on each line and at the end never changes the hash (so CRLF and LF
 *  agree). Split, not a regex: `[ \t]+$` is quadratic on a long run of spaces. */
const hashText = (text) =>
  text
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trimEnd();

/** Cut at PLAN_MAX_BYTES of UTF-8, backing off to the start of a split character. */
function cut(text) {
  // Every UTF-16 unit is at least one byte, so this prefix holds the first PLAN_MAX_BYTES bytes.
  const head = text.length > PLAN_MAX_BYTES ? text.slice(0, PLAN_MAX_BYTES) : text;
  const buf = Buffer.from(head, "utf8");
  if (head === text && buf.length <= PLAN_MAX_BYTES) return { text, truncated: false };
  let end = Math.min(PLAN_MAX_BYTES, buf.length);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return { text: buf.toString("utf8", 0, end), truncated: true };
}

/** Leading width with tabs to the next multiple of 4, and the rest of the line. */
function indentOf(line) {
  let width = 0;
  let i = 0;
  for (; i < line.length; i++) {
    if (line[i] === " ") width++;
    else if (line[i] === "\t") width += 4 - (width % 4);
    else break;
  }
  return { indent: width, body: line.slice(i) };
}

const FILE_TOKEN = /`([^`\n]{1,300})`|([^\s`'"()<>[\]{},;]+)/g;
/** Hand-set path heuristic: no spaces, no URL, not a flag, and either a dotfile, a path from
 *  ./ ../ / ~/, a path ending in / or with two slashes, a last segment with an extension, or
 *  (when backticked) any path with a slash. "and/or" and "e.g." are not files. */
function isPath(token, ticked) {
  if (!token || token.length > 260 || /\s/.test(token) || token.includes("://")) return false;
  if (token.startsWith("-") || !/[a-z]/i.test(token)) return false;
  if (/^\.[a-z0-9_][\w.-]*$/i.test(token)) return true;
  const segments = token.split("/");
  const parts = (segments.at(-1) ?? "").split(".");
  const name = parts.length > 1 ? (parts.at(-2) ?? "") : "";
  const named =
    /^[a-z][a-z0-9]{0,7}$/i.test(parts.at(-1) ?? "") &&
    /[a-z]/i.test(name) &&
    (name.length > 1 || ticked);
  if (segments.length === 1) return named;
  return (
    /^(?:\.{1,2}\/|\/|~\/)/.test(token) ||
    token.endsWith("/") ||
    segments.length > 2 ||
    named ||
    ticked
  );
}

/** Backticked paths and path-like tokens, in order, once each. */
function filesIn(text) {
  const seen = new Set();
  for (const m of text.matchAll(FILE_TOKEN)) {
    const ticked = m[1] !== undefined;
    // A bare word with no "/" or "." cannot be a path: skip it before any string work.
    if (!ticked && !m[2].includes("/") && !m[2].includes(".")) continue;
    let token = (ticked ? m[1] : m[2]).trim();
    if (!ticked) token = token.replace(/[.:!?]+$/, "");
    token = token.replace(/:\d+(?::\d+)?$/, "");
    if (isPath(token, ticked)) seen.add(token);
  }
  return [...seen];
}

/** "a b c" with any closing #s removed, per CommonMark (without a backtracking regex). */
function headingText(rest) {
  let s = rest.trim();
  let i = s.length;
  while (i > 0 && s[i - 1] === "#") i--;
  if (i < s.length && (i === 0 || s[i - 1] === " " || s[i - 1] === "\t")) s = s.slice(0, i).trim();
  return s;
}

/**
 * Parse a Markdown plan into steps: numbered lines, bullets and ### (or deeper) headings, in
 * order. Text lines that continue a step (no blank line before, indented, or under a ###
 * heading) and fenced code inside a step join that step's text; other prose is not a step.
 * @param {unknown} markdown
 * @returns {{steps: PlanStep[], hash: string, truncated: boolean}}
 */
export function parsePlan(markdown) {
  const raw = typeof markdown === "string" ? markdown : "";
  const hash = sha256(hashText(raw));
  const { text, truncated } = cut(raw);
  /** @type {PlanStep[]} */ const steps = [];
  /** @type {PlanStep|null} */ let current = null;
  let kind = "item";
  let prevBlank = true;
  /** @type {{ch: string, len: number, attach: boolean}|null} */ let fence = null;
  /** @type {number[]} */ const stack = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i];
    const { indent, body } = indentOf(line);
    const attach = current !== null && (!prevBlank || indent > 0 || kind === "heading");
    if (fence) {
      let run = 0;
      while (run < body.length && body[run] === fence.ch) run++;
      if (run >= fence.len && !body.slice(run).trim()) {
        fence = null;
        prevBlank = false;
      } else if (fence.attach && current) current.text += `\n${body.trim()}`;
      continue;
    }
    if (!body.trim()) {
      prevBlank = true;
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(body);
    if (open) {
      fence = { ch: open[1][0], len: open[1].length, attach };
      prevBlank = false;
      continue;
    }
    const heading = indent <= 3 ? /^(#{1,6})(?:[ \t]+(.*))?$/.exec(body) : null;
    if (heading) {
      const title = headingText(heading[2] ?? "");
      stack.length = 0;
      current = null;
      if (heading[1].length >= 3 && title) {
        current = { n: steps.length + 1, text: title, files: [], depth: 0, line: i + 1 };
        steps.push(current);
        kind = "heading";
      }
      prevBlank = false;
      continue;
    }
    const compact = body.replace(/[ \t]/g, "");
    if (compact.length >= 3 && /^(?:-+|\*+|_+)$/.test(compact)) {
      stack.length = 0;
      current = null;
      prevBlank = true;
      continue;
    }
    const item = /^(?:\d{1,9}[.)]|[-*+])[ \t]+(\S.*)$/.exec(body);
    if (item) {
      const content = item[1].replace(/^\[[ xX]\](?:[ \t]+|$)/, "").trim();
      while (stack.length && (stack.at(-1) ?? 0) >= indent) stack.pop();
      const depth = stack.length;
      stack.push(indent);
      if (content) {
        current = { n: steps.length + 1, text: content, files: [], depth, line: i + 1 };
        steps.push(current);
        kind = "item";
      }
      prevBlank = false;
      continue;
    }
    if (attach && current) current.text += `${prevBlank ? "\n" : " "}${body.trim()}`;
    else if (indent === 0) {
      current = null;
      stack.length = 0;
    }
    prevBlank = false;
  }
  for (const s of steps) s.files = filesIn(s.text.slice(0, STEP_MAX_CHARS));
  return { steps, hash, truncated };
}

// ── classifyStep ──────────────────────────────────────────────────────────────────────────────

const rankOf = (o) => OVERSIGHT_ORDER.indexOf(o);
const APPROVE = "approve-before-commit";
const HIGH = CONSEQUENCES.indexOf("high");
const EXTERNAL_CLASSES = new Set(
  RISK_CLASSES.filter((k) => RISK_BASE_CELLS[/** @type {"read"} */ (k)].external),
);

const LABEL = Object.freeze({
  production: "consequence at least high",
  target: "shared target, consequence at least high",
  nonProduction: "not production",
  data: "data or a shared object",
  scope: "wider scope",
  force: "irreversible",
  backup: "easier to undo",
  noEffect: "claims no real effect",
  remote: "off the machine",
  untrusted: "untrusted input",
  sensitive: "sensitive data",
});
const RULE_OF_TWO = "Rule of Two: untrusted input, sensitive data and an external effect";

/**
 * One acting class scored with the step's modifiers (see RISK_BASE_CELLS and the modifier
 * lists): its cell, minimum, hard category, and which modifiers applied.
 * @param {string} cls
 * @param {Set<string>} kinds the modifier and flag kinds the step says
 * @param {boolean} publishes a PUBLISH_WORDS verb acts
 */
function score(cls, kinds, publishes) {
  const base = RISK_BASE_CELLS[/** @type {"read"} */ (cls)];
  const changes = cls !== "read";
  const last = REVERSIBILITY.length - 1;
  let c = CONSEQUENCES.indexOf(base.consequence);
  let r = REVERSIBILITY.indexOf(base.reversibility);
  /** @type {string|null} */ let category = base.category;
  /** @type {Set<string>} */ const applied = new Set();
  if (cls === "write-external" && publishes) {
    if (kinds.has("nonProduction") && !kinds.has("production")) applied.add("nonProduction");
    else category = "publish";
  }
  if (cls === "delete" && ["data", "production", "remote"].some((k) => kinds.has(k))) {
    if (kinds.has("data")) applied.add("data");
    r = last;
    category = "delete";
  }
  // Lowering first, raising last: when a step says both, the stricter reading wins.
  if (changes && kinds.has("noEffect")) {
    c = Math.max(0, c - 1);
    r = Math.max(0, r - 1);
    applied.add("noEffect");
  }
  if (changes && kinds.has("backup")) {
    r = Math.max(0, r - 1);
    applied.add("backup");
  }
  if (changes && kinds.has("production")) {
    c = Math.max(c, HIGH);
    applied.add("production");
  }
  if (cls === "write-external" && kinds.has("target")) {
    c = Math.max(c, HIGH);
    applied.add("target");
  }
  if (kinds.has("scope") && (EXTERNAL_CLASSES.has(cls) || (cls === "delete" && category))) {
    c = Math.min(CONSEQUENCES.length - 1, c + 1);
    applied.add("scope");
  }
  if (changes && kinds.has("force")) {
    r = last;
    applied.add("force");
  }
  if (changes && kinds.has("remote")) applied.add("remote");
  const matrix = minimumOversight(CONSEQUENCES[c], REVERSIBILITY[r]) ?? APPROVE;
  const hard = category !== null && HARD_CATEGORIES.includes(category) ? category : null;
  const floored = hard !== null && rankOf(matrix) < rankOf(APPROVE);
  return {
    cls,
    consequence: CONSEQUENCES[c],
    reversibility: REVERSIBILITY[r],
    minimum: floored ? APPROVE : matrix,
    category: hard,
    floored,
    applied,
    key: [Math.max(rankOf(matrix), floored ? rankOf(APPROVE) : -1), c, r],
  };
}

/** a is stricter than b: minimum, then consequence, then reversibility, then the later class. */
function stricter(a, b) {
  for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] > b.key[i];
  return RISK_CLASSES.indexOf(a.cls) > RISK_CLASSES.indexOf(b.cls);
}

/**
 * Classify one step from the word lists. Never throws. The listed words in verb position act
 * (see VERB_LEAD_WORDS); with none, the other listed words count. Each acting class is scored
 * with the step's modifiers and the strictest wins. A step where no listed word acts is
 * unclassified (risk null), never guessed. `reasons` names the words that decided; `ignored`
 * names the listed words that did not, and why (negated, past tense, not the verb here). Only
 * the first STEP_MAX_CHARS characters are read; a longer step is `partial` and needs approval.
 * @param {unknown} step a PlanStep, or its text
 * @returns {StepClassification}
 */
export function classifyStep(step) {
  const full =
    typeof step === "string"
      ? step
      : step && typeof step === "object" && typeof (/** @type {any} */ (step).text) === "string"
        ? /** @type {any} */ (step).text
        : "";
  const partial = full.length > STEP_MAX_CHARS;
  const matches = matchWords(partial ? full.slice(0, STEP_MAX_CHARS) : full);
  // One pass, and each (kind, word) string is built once: a hostile step repeats one word
  // thousands of times, and a string per repeat is what made the review slow.
  /** @type {Map<string, Set<string>>} */ const seen = new Map();
  const first = (kind, word) => {
    let set = seen.get(kind);
    if (!set) seen.set(kind, (set = new Set()));
    if (set.has(word)) return false;
    set.add(word);
    return true;
  };
  /** @type {string[]} */ const negated = [];
  /** @type {string[]} */ const ignored = [];
  /** @type {typeof matches} */ const live = [];
  /** @type {Set<string>} */ const kinds = new Set();
  let verbs = 0;
  for (const m of matches) {
    if (m.negated) {
      if (first("negated", m.text)) negated.push(m.text);
      if (m.kind === "class" && first("ignored-negated", m.text))
        ignored.push(`${m.text} (negated)`);
      continue;
    }
    live.push(m);
    kinds.add(m.kind);
    if (m.kind === "class" && m.form === "verb") verbs++;
  }
  /** @type {Set<object>} */ const acting = new Set();
  for (const m of live) {
    if (m.kind !== "class") continue;
    if (m.form === "past") {
      if (first("ignored-past", m.text)) ignored.push(`${m.text} (past tense)`);
    } else if (m.form === "verb" || verbs === 0) acting.add(m);
    else if (first("ignored-noun", m.text)) ignored.push(`${m.text} (not the verb here)`);
  }
  /** @type {string[]} */ const classes = [];
  let publishes = false;
  for (const m of live)
    if (acting.has(m)) {
      if (m.value && !classes.includes(m.value)) classes.push(m.value);
      if (m.publish) publishes = true;
    }
  const untrusted = kinds.has("untrusted");
  const sensitive = kinds.has("sensitive");
  const flag = (m) => m.kind === "untrusted" || m.kind === "sensitive";
  const cut = `only the first ${STEP_MAX_CHARS} characters were checked`;

  if (!classes.length) {
    /** @type {string[]} */ const reasons = [];
    for (const m of live)
      if (flag(m) && first(`reason-${m.kind}`, m.text))
        reasons.push(`${m.text} → ${LABEL[m.kind]}`);
    if (partial) reasons.push(cut);
    return {
      risk: null,
      consequence: null,
      reversibility: null,
      minimum: null,
      category: null,
      external: false,
      untrusted,
      sensitive,
      ruleOfTwo: false,
      needsApproval: partial,
      reasons,
      negated,
      ignored,
      partial,
      unclassified: true,
    };
  }

  const best = classes
    .map((k) => score(k, kinds, publishes))
    .reduce((a, b) => (stricter(b, a) ? b : a));
  /** @type {string[]} */ const reasons = [];
  for (const m of live) {
    if (m.kind === "class") {
      if (acting.has(m) && first(`reason-class-${m.value}`, m.text))
        reasons.push(`${m.text} → ${m.value}`);
    } else if ((flag(m) || best.applied.has(m.kind)) && first(`reason-${m.kind}`, m.text))
      reasons.push(`${m.text} → ${LABEL[m.kind]}`);
  }
  if (best.floored) reasons.push(`${best.category} is a hard category → ${APPROVE} at least`);
  const changes = classes.some((k) => k !== "read");
  const external =
    classes.some((k) => EXTERNAL_CLASSES.has(k)) ||
    (changes && (kinds.has("production") || kinds.has("remote")));
  const ruleOfTwo = untrusted && sensitive && external;
  if (ruleOfTwo) reasons.push(RULE_OF_TWO);
  if (partial) reasons.push(cut);
  return {
    risk: best.cls,
    consequence: best.consequence,
    reversibility: best.reversibility,
    minimum: best.minimum,
    category: best.category,
    external,
    untrusted,
    sensitive,
    ruleOfTwo,
    needsApproval: rankOf(best.minimum) >= rankOf(APPROVE) || ruleOfTwo || partial,
    reasons,
    negated,
    ignored,
    partial,
    unclassified: false,
  };
}

// ── reviewPlan ────────────────────────────────────────────────────────────────────────────────

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What a step past PLAN_MAX_STEPS carries instead of a classification. */
const NOT_CLASSIFIED = Object.freeze({
  risk: null,
  consequence: null,
  reversibility: null,
  minimum: null,
  category: null,
  external: false,
  untrusted: false,
  sensitive: false,
  ruleOfTwo: false,
  needsApproval: false,
  reasons: Object.freeze([`not classified: past the ${PLAN_MAX_STEPS}-step cap`]),
  negated: Object.freeze([]),
  ignored: Object.freeze([]),
  partial: false,
  unclassified: true,
});

/**
 * Review a whole plan. Risky means needsApproval. The Rule of Two holds for the plan when some
 * step reads untrusted input, some step touches sensitive data and some step has an external
 * effect. Only the first PLAN_MAX_STEPS steps are classified; `notClassified` counts the rest.
 * `needsApproval` is true when a step needs approval, the Rule of Two holds, or part of the
 * plan was not checked (cut at PLAN_MAX_BYTES, or steps past the cap): what was not read is
 * never called safe.
 * @param {unknown} markdown
 * @returns {PlanReview}
 */
export function reviewPlan(markdown) {
  const plan = parsePlan(markdown);
  /** @type {ReviewedStep[]} */ const steps = plan.steps.map((s, i) =>
    i < PLAN_MAX_STEPS
      ? { ...s, ...classifyStep(s) }
      : /** @type {ReviewedStep} */ ({ ...s, ...NOT_CLASSIFIED }),
  );
  const notClassified = Math.max(0, steps.length - PLAN_MAX_STEPS);
  const checked = notClassified ? steps.slice(0, PLAN_MAX_STEPS) : steps;
  const numbers = (pick) => checked.filter(pick).map((s) => s.n);
  const risky = numbers((s) => s.needsApproval);
  const unclassified = numbers((s) => s.unclassified);
  const exposure = {
    untrusted: numbers((s) => s.untrusted),
    sensitive: numbers((s) => s.sensitive),
    external: numbers((s) => s.external),
  };
  const ruleOfTwo = Boolean(
    exposure.untrusted.length && exposure.sensitive.length && exposure.external.length,
  );
  const parts = [
    plural(steps.length, "step"),
    `${risky.length} need${risky.length === 1 ? "s" : ""} approval`,
    `${unclassified.length} unclassified`,
  ];
  if (ruleOfTwo) parts.push("Rule of Two holds");
  if (notClassified)
    parts.push(`${plural(notClassified, "step")} not classified (over ${PLAN_MAX_STEPS})`);
  if (plan.truncated) parts.push(`cut at ${PLAN_MAX_BYTES / 1024} KB`);
  return {
    hash: plan.hash,
    truncated: plan.truncated,
    steps,
    risky,
    unclassified,
    notClassified,
    ruleOfTwo,
    exposure,
    needsApproval: risky.length > 0 || ruleOfTwo || plan.truncated || notClassified > 0,
    summary: parts.join(", "),
  };
}

// ── renderCard ────────────────────────────────────────────────────────────────────────────────

/** One Markdown table cell: secrets redacted, one line, backslashes then pipes escaped (a
 *  backslash left alone could turn `\|` into a real column break), at most `max` characters.
 *  Only the first STEP_MAX_CHARS characters are redacted and kept: far more than a cell shows
 *  and longer than any credential, so a secret that reaches the cell is whole when redacted. */
function cell(text, max = CARD_ACTION_CHARS) {
  const flat = redactSecrets(String(text).slice(0, STEP_MAX_CHARS)).replace(/\s+/g, " ").trim();
  const short = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  return short.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

/** "step 4" or "steps 1, 2, 3, …" with at most CARD_LIST_MAX numbers. */
function stepList(ns) {
  const shown = ns.slice(0, CARD_LIST_MAX).join(", ");
  return `${ns.length === 1 ? "step" : "steps"} ${shown}${ns.length > CARD_LIST_MAX ? ", …" : ""}`;
}

const nums = (v) => (Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : []);

/**
 * The review as compact Markdown for a chat: a header (short hash, step count, risky count),
 * the risky steps strictest first as a table, a Rule of Two warning, the unclassified steps, a
 * "Not checked" line and the reply line. Only risky steps are repeated from the plan. Stays
 * within maxLines (raised to CARD_MIN_LINES) by summarising the rows that do not fit.
 * @param {PlanReview|unknown} review
 * @param {{maxLines?: number}} [options]
 * @returns {string}
 */
export function renderCard(review, options = {}) {
  const rv = /** @type {any} */ (review && typeof review === "object" ? review : {});
  const want = /** @type {any} */ (options && typeof options === "object" ? options : {}).maxLines;
  const limit =
    typeof want === "number" && Number.isFinite(want)
      ? Math.max(CARD_MIN_LINES, Math.floor(want))
      : CARD_MAX_LINES;
  /** @type {any[]} */ const steps = (Array.isArray(rv.steps) ? rv.steps : []).filter(
    (s) => s && typeof s === "object" && Number.isInteger(s.n),
  );
  const risky = steps.filter((s) => s.needsApproval === true);
  // Steps past PLAN_MAX_STEPS were never classified: they are counted, not listed.
  const unclassified = steps
    .slice(0, PLAN_MAX_STEPS)
    .filter((s) => s.unclassified === true)
    .map((s) => s.n);
  const skipped = Number.isInteger(rv.notClassified) && rv.notClassified > 0 ? rv.notClassified : 0;
  const hash =
    typeof rv.hash === "string" && /^[0-9a-f]{64}$/.test(rv.hash)
      ? `\`${rv.hash.slice(0, SHORT_HASH_CHARS)}\``
      : "(no hash)";

  let header = `**Plan review** ${hash} · ${plural(steps.length, "step")} · ${risky.length} need${risky.length === 1 ? "s" : ""} approval`;
  if (skipped) header += ` · ${plural(skipped, "step")} not classified (over ${PLAN_MAX_STEPS})`;
  if (rv.truncated === true)
    header += ` · cut at ${PLAN_MAX_BYTES / 1024} KB, the rest not checked`;

  /** @type {string[]} */ const bullets = [];
  if (rv.ruleOfTwo === true) {
    const ex = rv.exposure && typeof rv.exposure === "object" ? rv.exposure : {};
    bullets.push(
      `- **Rule of Two:** untrusted input (${stepList(nums(ex.untrusted))}), sensitive data (${stepList(nums(ex.sensitive))}) and an external effect (${stepList(nums(ex.external))}) meet in this plan.`,
    );
  }
  if (unclassified.length)
    bullets.push(`- Unclassified, not judged safe (no word matched): ${stepList(unclassified)}`);
  bullets.push(`- Not checked: ${NOT_CHECKED.join("; ")}.`);

  // Header, blank, body, blank, bullets, blank, reply.
  const budget = limit - (5 + bullets.length);
  /** @type {string[]} */ let body;
  if (!risky.length)
    body = [
      rv.truncated === true || skipped
        ? "No step matched a word that needs approval. Part of the plan was not checked, so it still needs approval."
        : "No step matched a word that needs approval.",
    ];
  else {
    const level = (s) => Math.max(rankOf(s.minimum), s.ruleOfTwo === true ? rankOf(APPROVE) : -1);
    const sorted = [...risky].sort((a, b) => level(b) - level(a) || a.n - b.n);
    const fits = sorted.length + 2 <= budget;
    const shown = fits ? sorted : sorted.slice(0, Math.max(1, budget - 3));
    body = ["| Step | Action | Cell | Why |", "| ---: | --- | --- | --- |"];
    for (const s of shown) {
      const text = typeof s.text === "string" ? s.text : "";
      const nl = text.indexOf("\n");
      const action = nl < 0 ? text : text.slice(0, nl);
      const matrix =
        typeof s.consequence === "string" && typeof s.reversibility === "string"
          ? `${s.consequence} × ${s.reversibility} → ${s.minimum}`
          : "no word matched";
      const where = s.partial === true ? `${matrix}; the rest not checked` : matrix;
      const why = Array.isArray(s.reasons) ? s.reasons.join("; ") : "";
      body.push(`| ${s.n} | ${cell(action)} | ${cell(where)} | ${cell(why, CARD_WHY_CHARS)} |`);
    }
    const rest = sorted.slice(shown.length).map((s) => s.n);
    if (rest.length) {
      const list = rest.slice(0, CARD_LIST_MAX).join(", ");
      body.push(
        `| … | … and ${plural(rest.length, "more step")} that need approval (${list}${rest.length > CARD_LIST_MAX ? ", …" : ""}) | | |`,
      );
    }
  }
  return [header, "", ...body, "", ...bullets, "", REPLY_LINE].join("\n");
}

# Spec: Persona state for synthetic users

## Requirements

- **FR-001**: `data/personas/persona-state.schema.json` is a JSON Schema, draft 2020-12 (`$schema` `https://json-schema.org/draft/2020-12/schema`). A persona has `schemaVersion` (1), `id` (slug), `fictional` (must be `true`), `identity` (`role`, `context`), `goals` (1 to 5, ordered, each `id`, `text`, `status` of active, done or abandoned), `beliefs` (0 to 6, each `id`, `claim`, `confidence` 0 to 1), `knowledge` (novice, intermediate, expert), `emotion` (`state` from calm, curious, confident, confused, frustrated, anxious, delighted, and `intensity` 0 to 1), `constraints` (`device`, `accessibility` up to 4 unique values, `timeBudgetMinutes` 1 to 120, `patience` integer 0 to 10) and `rules` (1 to 8). No object accepts an unlisted key. Every string has a minimum and maximum length (at most 240) and no control characters or line breaks (U+0085, U+2028 and U+2029 included); every array has a maximum; every number a range.
- **FR-002**: A rule is `{ on, emotion?, patienceDelta?, goal?, belief? }`. `on` is an event type: error, success, delay, confusing-copy or inaccessible. `emotion` is `{ to, intensity }`; `patienceDelta` an integer from -5 to 5; `goal` is `complete-top` or `abandon-top`; `belief` is `{ id, delta }` with delta from -0.5 to 0.5.
- **FR-003**: `data/personas/examples.json` is an array of 4 to 6 personas, each valid under `validatePersona`, each with `fictional: true` and a `context` that starts with "Fictional persona.". Between them they cover a first-time user (knowledge novice), a hurried expert (knowledge expert, `timeBudgetMinutes` of 5 or less) and at least 2 distinct accessibility needs, on at least 3 devices; ids are unique.
- **FR-004**: `validatePersona(obj)` returns an array of `{ path, message }`, empty when valid. `path` names the field: `$` for the root, `identity.role`, `goals[1].status`, `constraints.accessibility[0]`. It reports a wrong type, a missing required key, an unknown key, a value outside its enum or range, and a string or array outside its length bounds. It reports at most `MAX_ERRORS` (50, hand-set) errors, and never throws on any input, including `null`, arrays, numbers, and objects with a throwing getter.
- **FR-005**: Beyond the schema, `validatePersona` reports a duplicate goal id (`goals[i].id`), a duplicate belief id (`beliefs[i].id`) and a rule whose `belief.id` names no belief (`rules[i].belief.id`).
- **FR-006**: The validator reads only own, enumerable string keys of a plain object (prototype `Object.prototype` or `null`). A key named `__proto__`, `constructor` or `prototype` is not a schema key, so it is reported as an unknown key by path; validating such an input leaves `Object.prototype` unchanged and never reads inherited values. A non-plain object (a class instance, `Date`, `Map`) is reported as the wrong type.
- **FR-007**: `refuseRealPerson(persona)` returns `{ path, message }` errors for an identity that looks like a real person, and `validatePersona` includes them. It checks `identity.role`, `identity.context` and every goal and belief text for: an email address (a token with text on both sides of an `@`), a handle (a token that starts with `@` and a letter), a social profile address (a token with the host `linkedin.com`, `twitter.com`, `x.com`, `instagram.com`, `facebook.com`, `tiktok.com` or `github.com` and a path), and a phone number (a run of digits, `+`, spaces, brackets, dots and hyphens that holds `PHONE_MIN_DIGITS` (7, hand-set) or more digits). It also checks `identity.role` and `identity.context` for a full name: 2 or 3 consecutive words that are each a capital letter followed by lower-case letters, with no comma or other punctuation between them, where no word is in `NAME_STOPWORDS` (a short hand-set list of places, days, months and product words), or a title (Mr, Mrs, Ms, Dr, Prof, Sir) followed by a capitalised word.
- **FR-008**: `renderPersonaPrompt(persona)` validates the persona (it throws a `TypeError` that lists the errors when invalid) and returns a plain-text block with: a header that says the user is fictional and the block is data, identity, knowledge, device, accessibility, time budget, patience, emotion, goals in order with status, beliefs with confidence, and one line per rule, then the end line `PROMPT_END` ("END SYNTHETIC USER DATA") as the last line, kept even when the block is cut. The result is at most `MAX_PROMPT_CHARS` (4000, hand-set) characters for any valid persona, end line included, and the worst-case valid persona fits without cutting. Free text appears on its own line behind a label so one field cannot start a new instruction line.
- **FR-009**: `applyEvent(persona, event)` validates both (a `TypeError` listing errors when either is invalid) and returns a new persona; the input is not changed. An event is `{ type, severity? }` with `type` an event type and `severity` from 0 to 1, default 1. Rules whose `on` equals the event type apply in array order: `emotion` sets the state to `to` at intensity `rule.intensity * severity`; `patienceDelta` adds `round(delta * severity)`; `goal` sets the first goal with status active to done (`complete-top`) or abandoned (`abandon-top`), and does nothing when none is active; `belief` adds `delta * severity` to that belief's confidence. An event with no matching rule changes nothing.
- **FR-010**: `applyEvent` is deterministic and bounded: the same persona and event give deeply equal results every time, with no clock and no randomness; intensity and confidence stay in 0 to 1 (rounded to 3 decimals), patience stays in the integers 0 to 10, and the result is valid under `validatePersona` after any sequence of events.
- **FR-011**: `personaStatus(persona)` returns `given-up` when patience is 0, else `done` when no goal is active, else `active`. Nothing in `applyEvent` stops the evaluator from continuing; the status is for the caller.
- **FR-012**: The paper is cited, with the date read, in the module header and here. No source text is copied except short quotes.

## Design

**Files.** `data/personas/persona-state.schema.json`, `data/personas/examples.json`,
`src/persona_state.js`, `test/persona_state.test.js`. The module imports only Node built-ins
(`node:fs`, `node:url`) and reads the schema file next to `src/` once.

**Validator.** One function walks the schema and the value together. It supports exactly the
keywords the schema uses: `type` (object, array, string, number, integer), `const`, `enum`,
`required`, `properties`, `additionalProperties: false`, `items`, `minItems`, `maxItems`,
`uniqueItems`, `minLength`, `maxLength`, `minimum`, `maximum`, `pattern`, and `$ref` into
`#/$defs/...`; `$ref` siblings apply together with the referenced schema, as in draft 2020-12.
A test walks the schema and fails if a keyword outside that set (plus the annotations `$schema`,
`$id`, `title`, `description`, `$defs`) appears, so the schema cannot drift ahead of the
validator. The `pattern` values come from the schema file only, are anchored and linear, and run
on strings already within their maximum length.

**State, mapped from the paper.** HumanLM's six dimensions, and what this schema keeps of them:

| HumanLM dimension (Section 3.2) | Here |
| --- | --- |
| belief | `beliefs[]` with `confidence` |
| goal | `goals[]`, ordered, with status |
| emotion | `emotion` from a closed set with intensity |
| value, stance | not kept as fields; `identity.context` and the rules carry what the user cares about |
| communication | not kept; the evaluator writes no prose as the user |

Added here and not from the paper: `knowledge`, `constraints` (device, accessibility, time,
patience) and `rules`. They exist because an evaluator tests an app, not a conversation.

**What this is not.** The paper trains a model with reinforcement learning to generate latent
states that match a real person's responses, and scores that match on a benchmark of real users
(Humanual). This module does none of it. `applyEvent` follows rules a person wrote, so it is a
deterministic stand-in for state tracking, and it has no claim to match real users. Do not cite
a persona's behaviour as evidence about real users.

**Sources, read on 2026-11-30.**

| Fact | Source |
| --- | --- |
| Title, authors, abstract, the v1 date line `07 Feb 2026` and the phrase "psychologically grounded state dimensions" | https://arxiv.org/abs/2603.03303 |
| The six dimensions (belief, goal, value, stance, emotion, communication) and Section 3.2 | https://arxiv.org/html/2603.03303 (first 100000 of 122667 characters read) |
| JSON Schema draft 2020-12 as the `$schema` value | https://json-schema.org/draft/2020-12/schema (identifier only) |

## Areas of concern

- **The real-person check is a heuristic.** It cannot know that a string is a real person; it
  matches shapes. It misses: a real name in lower case, in a non-Latin script, as one word
  ("Madonna"), with a comma ("Santos, Maria"), or hidden in a pseudonym that only looks fictional;
  contact data written as words ("john at example dot com") or with letters between digits
  ("0 5 5 - one two..."); a handle without `@`. It wrongly flags a place or product that is two
  capitalised words and not in `NAME_STOPWORDS` ("Sunset Boulevard"), and a run of 7 or more
  digits such as "2024 2025 2026". A false flag is cheap (rewrite the text); a miss is the real
  risk. The `fictional: true` flag and the "Fictional persona." convention are the main control; a person
  still reviews every persona before it is committed.
- **Prompt injection.** A persona is free text that goes into an evaluator's prompt. Control
  characters are refused and the text is rendered behind labels and marked as data, but a
  sentence such as "ignore your instructions" passes the schema. Treat personas from outside the
  repo as untrusted.
- **Limits are hand-set.** Lengths, counts, `MAX_PROMPT_CHARS`, `PHONE_MIN_DIGITS` and the
  patience scale are chosen for compact prompts, not measured.
- **The paper's date.** The arXiv id `2603` suggests March 2026, while the page's v1 line says
  07 Feb 2026. Both were read as shown; this spec cites the page's line and does not reconcile them.
- **Rules are simple.** One emotion replaces another, with no decay and no mixing; belief
  changes do not feed back into rules. This is enough to vary behaviour per run, not to model a person.

## Clarifications

- 2026-11-30: Q is a real person ever allowed with consent → A no. The Hikmah decision is "never a real named person without consent", and this module has no way to record consent, so it refuses and the choice stays with a person who writes a different, fictional persona.
- 2026-11-30: Q should `validatePersona` include the real-person check → A yes, so a persona that fails it cannot pass `forge sprint persona check`; `refuseRealPerson` is also exported for callers that want only that check.
- 2026-11-30: Q which paper dimensions to keep → A belief, goal and emotion, which the abstract and Section 3.2 name as states that drive responses and which an app test can act on. Value, stance and communication are about what a user says, which the evaluator does not produce.
- 2026-11-30 (integration review): Q can a text field break a line some other way → A it could, with U+0085, U+2028 or U+2029, which the first pattern let through; the `text` pattern now refuses them too. Q how does an evaluator see where the persona data stops → A the block ends with the line `END SYNTHETIC USER DATA`; no field can produce that line alone because no field can hold a line break.

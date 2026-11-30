# Spec: Expected tool-call checks

## Requirements

- **FR-001**: `validateExpected(obj)` returns `{ ok, errors }` and accepts exactly the format in "Design". It refuses, with one error per problem that starts with the path of the bad field (`expected`, `mode`, `steps`, `steps[2]`, `steps[2].tool`, `steps[0].args`, `steps[0].args.path`, `steps[0].args.path.match`, `steps[1].optional`, `allowExtra`, or the unknown key's own path), each of: a value that is not an object; a mode other than `exact`, `in-order` or `any-order`; `steps` that is not an array or holds more than 256 steps; a step that is not an object, has no nonempty `tool` string, has `args` that is not an object, or has `optional` that is not a boolean; an unknown key at the top level or in a step; `allowExtra` that is not a boolean, or is `true` with mode `exact`; a matcher object with a key other than `match`, or whose `match` is not a string; a pattern refused by FR-006. `checkTrajectory` throws a `TypeError` that lists the same errors, and throws a `TypeError` naming `actual` or `actual[i].tool` / `actual[i].args` when the calls are not an array of `{ tool: nonempty string, args?: object or null }`.
- **FR-002**: Mode `exact` passes when the calls are the expected steps, in the same order and count, where an optional step may be absent: every required step is matched in order, and every call is matched to a step. A call that matches no step, or repeats a step beyond its count, is in `unexpected`. `[A optional, A]` against `[A]` passes (the alignment is optimal, not greedy).
- **FR-003**: Mode `in-order` passes when the expected steps appear in the calls as a subsequence in order (optional steps may be absent). Calls between or around them are allowed unless `allowExtra` is `false`; then a call that matches no expected step fails the check, while a repeat of an expected call does not (only `exact` limits the count).
- **FR-004**: Mode `any-order` passes when every required step is matched by its own call, in any order: one call satisfies at most one step, so a step listed twice needs two calls. `allowExtra: false` fails the check on a call that matches no expected step, as in FR-003.
- **FR-005**: A step matches a call when the tool names are equal and, for each key named in the step's `args`, the call's arguments are an object that has that key and the value matches: a plain value (string, number, boolean, null, array, or an object that is not a matcher) is compared with `util.isDeepStrictEqual`; a matcher `{ "match": "<pattern>" }` is a JavaScript regular expression, without flags, tested against the value's string form (the string itself, or its `JSON.stringify` text). Keys the step does not name are ignored. A call whose arguments are `null` or missing matches only a step without `args`.
- **FR-006**: A pattern is refused when it is longer than 256 characters, does not compile, holds a backreference (`\1` to `\9`, `\k<name>`), or repeats a group (`*`, `+`, `{n,}`, `{n,m}` with m > 1, `{n}` with n > 1) that itself holds a quantifier or an alternation, such as `(a+)+`, `(a|aa)*` or `(\w+\s?)*`. The structure check reads the pattern once, left to right, with no regular expression of its own over the pattern. A value whose string form is longer than 4096 characters never matches a pattern. Both limits are hand-set and labelled so in the code. In a test, an accepted pattern tested against a 4096-character hostile value finishes in under 2 s, and the check itself never runs a refused pattern.
- **FR-007**: `checkTrajectory` returns `{ pass, mode, matched, missing, unexpected, outOfOrder, score }`: `matched` is a list of `{ expectedIndex, actualIndex }` sorted by `expectedIndex`; `missing` and `outOfOrder` list required expected indexes; `unexpected` lists call indexes; `score` is the number of matched required steps divided by the number of required steps, and 1 when no step is required. Optional steps are never missing or out of order and never count toward the score. The same inputs give a deep-equal result on every call. More than 10000 calls is refused with a `RangeError` that names the limit.
- **FR-008**: `toolCallsFromRun(root, runId)` reads a recorded harness run through `readHarnessRun`, `listHarnessSteps` and `readHarnessStep` and returns, in step order, `{ step, tool, args, failed }` for each call the harness ran (executed or failed), with `via` when the step has one and `argsUnreadable: true` (and `args: null`) when the stored argument text does not parse as a JSON object. It leaves out denied calls and the loop's own advisor consultations, keeps an agent's `ask_advisor` call, throws when the run does not exist, was pruned, or has fewer step files than `tool.executed`/`tool.failed` events, and writes nothing: the run's record is byte-identical before and after.

## Design

All code is in `src/trajectory.js` (new). It imports `node:util` (`isDeepStrictEqual`) and three
read functions of `src/harness_trace.js`; both modules are in the feature layer.

**The expected trajectory format (JSON).**

```json
{
  "mode": "in-order",
  "steps": [
    { "tool": "read_file", "args": { "path": "src/app.js" } },
    { "tool": "read_step", "optional": true },
    { "tool": "write_file", "args": { "path": { "match": "^src/.*\\.js$" } } },
    { "tool": "run_tests" }
  ],
  "allowExtra": true
}
```

- `mode` (required): `"exact"`, `"in-order"` or `"any-order"`.
- `steps` (required): up to 256 steps, each `{ "tool": "<name>", "args"?: {…}, "optional"?: true }`.
  `args` names only the keys that matter; each value is a plain value compared by deep equality,
  or a matcher `{ "match": "<pattern>" }`. An object whose only key is `match` is always a
  matcher; to compare such an object literally, use a pattern on its JSON text instead.
- `allowExtra` (optional, boolean): for `in-order` and `any-order`, `false` fails the check on a
  call that matches no expected step; the default is `true`. `exact` never allows an extra call,
  so `allowExtra: true` with `exact` is refused rather than ignored.
- No other key is accepted, so a misspelled key (`optinal`, `allowExtras`) is an error, not a
  silently ignored field.

**The calls.** `actual` is an array of `{ tool, args }`; any other fields (such as `step`,
`failed`, `via` from `toolCallsFromRun`) are ignored. A failed call is still a call the agent
made, so it counts.

**Compiling.** `validateExpected` and `checkTrajectory` share one compile pass that checks every
field and turns each step into a predicate (regular expressions compiled once). Then a match table
`M[i][j]` (step i matches call j) is filled once.

**exact and in-order: an optimal order-preserving alignment.** A dynamic program over suffixes
finds the alignment of steps to calls that keeps both orders and matches the most required steps,
then the most optional ones: a required step weighs `E + 1` and an optional one `1`, where E is
the number of steps, so no number of optional matches outweighs one required match. The table
holds `(E + 1) × (A + 1)` 32-bit cells, at most 257 × 10001 (about 10 MB). The alignment is read
forward, taking a match whenever it is optimal, so each step gets the earliest call that keeps the
best total; this makes the result deterministic. A greedy scan would fail `[A optional, A]`
against `[A]`.

**any-order: a maximum one-to-one matching.** Augmenting paths (Kuhn's algorithm) over the match
table, required steps first and then optional ones; an augmenting path never unmatches a step,
so the required steps keep the largest possible matching. Calls are tried in index order, so the
result is deterministic. A greedy pass would fail a general step listed before a specific one.

**The result.**

- `matched`: the alignment (or matching), sorted by `expectedIndex`.
- `outOfOrder` (`exact`, `in-order`): a required step that is not matched, although a call that is
  neither matched nor already claimed matches it; it claims the earliest such call. In
  `any-order` it is always empty.
- `missing`: a required step that is neither matched nor out of order.
- `unexpected`: a call that is neither matched nor claimed by an out-of-order step. In `exact`
  that is every such call. In `in-order` and `any-order` it is only a call that matches no step
  at all; a repeat of an expected call is not counted.
- `pass`: `missing` and `outOfOrder` are empty, and `unexpected` is empty when the mode is `exact`
  or `allowExtra` is `false`.
- `score`: matched required steps / required steps; 1 when no step is required. A run can score
  1 and still fail (an extra call in `exact`); `pass` is the verdict, `score` the recall.

**The regular-expression check.** One pass over the pattern keeps a stack of open groups, each
with a flag "holds a quantifier or an alternation". An escape is skipped two characters at a time
(a `\1`–`\9` or `\k<` is refused as a backreference); a character class is skipped to its
closing `]`; `(` pushes a group (after `(?:`, `(?=`, `(?!`, `(?<=`, `(?<!`, `(?<name>` or a
modifier group); `|` and any quantifier set the flag of the innermost open group; `)` pops a group
and passes its flag to the parent. A repeating quantifier right after `)` whose group has the flag
set is refused. This refuses the exponential shapes; what remains is polynomial (see "Areas of
concern"). Each pattern is also compiled with `new RegExp(pattern)` to catch syntax errors.

**`toolCallsFromRun`.** `readHarnessRun` first (it checks the event chain and the record's file
shape); a missing `record.json` becomes "No recorded harness run". A run with `prunedAt` set
throws, because pruning deletes the step files and their arguments. Then each step listed by
`listHarnessSteps` is read in full with `readHarnessStep`. A step is skipped when it is `denied`
(only a call made inside `run_script` writes one; a direct denied call writes none, so keeping
them would make the list depend on how the call was made), or when it is an automatic advisor
consultation (`via: "advisor"` with a trigger other than `ask`: the loop asked, not the agent).
`args` is stored as text (`evidenceText(args, 4000)`), so it is parsed; text that does not parse
to an object (cut at 4000 bytes, or a redaction broke the JSON) gives `args: null` and
`argsUnreadable: true`. Last, the calls that are not `via: "advisor"` are counted against the
run's `tool.executed` and `tool.failed` events (an `ask_advisor` call logs no such event); fewer
step files than events throws, naming both counts and the run's status, because a trajectory with
a lost call could pass an `allowExtra: false` check it should fail.

## Areas of concern

- **Polynomial regular expressions.** The structure check refuses the exponential shapes, not
  every slow one: JavaScript's engine backtracks, and a pattern with several overlapping
  unbounded quantifiers (`.*a.*b.*c`) can take polynomial time on hostile input. The input is
  capped at 4096 characters and the pattern at 256, and the pattern comes from the person who
  writes the expected file, not from the run. Stated limit; anchored patterns are the advice.
- **Redaction.** The harness redacts secrets in stored arguments (`redactSecrets`), so a pattern
  is tested against the redacted text and a secret-bearing value never deep-equals its original.
  Checking a secret's value is out of scope on purpose.
- **Cut arguments.** Arguments longer than 4000 bytes are cut when stored, so `args` is `null`
  and any `args` check on that step fails closed (no false pass).
- **Pruned and incomplete runs.** Both throw instead of returning a shorter list, for the reason
  given in "Design". A run still in progress can be between an event and its step file; the
  error says the run's status.
- **Size.** The alignment table is bounded by the two limits (about 10 MB); any-order's matching
  is O(E² · A) in the worst case, at most 256 × 256 × 10000 simple steps, and far less on real
  runs, where few calls match each step.
- **The matcher shape.** `{ "match": … }` is always a matcher (stated in the format).

## Clarifications

- 2026-11-30: Q in `in-order` with `allowExtra: false`, is a repeat of an expected call an extra? → A no. An extra is a call that matches no expected step. Otherwise `in-order` with `allowExtra: false` would be the same as `exact`; `exact` is the mode that limits the count.
- 2026-11-30: Q in `any-order`, can one call satisfy two steps? → A no, one call per step, so listing a step twice asks for two calls (FR-004).
- 2026-11-30: Q does `allowExtra` apply to `exact`? → A no; `exact` never allows extras, and `allowExtra: true` with it is refused (FR-001).
- 2026-11-30: Q are denied calls part of the trajectory from a run? → A no; a direct denied call writes no step file and its arguments are not recorded (only a digest in the `gate.denied` event), so only the calls the harness ran are returned (FR-008).
- 2026-11-30: Q what order does a `run_script` call and the calls inside it take? → A step order: the script's step is numbered when it starts, so it comes first and its inner calls follow it.
- 2026-11-30: Q what is the score with no required step? → A 1 (nothing required is missing); `pass` still applies the extra-call rules.

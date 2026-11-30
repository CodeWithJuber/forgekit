# Spec: Expected tool-call checks

## Requirements

- **FR-001**: `validateExpected(obj)` returns `{ ok, errors }` and accepts exactly the format in "Design". It refuses, with one error per problem that starts with the path of the bad field (`expected`, `mode`, `steps`, `steps[2]`, `steps[2].tool`, `steps[0].args`, `steps[0].args.path`, `steps[0].args.path.match`, `steps[1].optional`, `allowExtra`, or the unknown key's own path), each of: a value that is not an object; a mode other than `exact`, `in-order` or `any-order`; `steps` that is not an array or holds more than 256 steps; a step that is not an object, has no nonempty `tool` string, has `args` that is not an object, or has `optional` that is not a boolean; an unknown key at the top level or in a step; `allowExtra` that is not a boolean, or is `true` with mode `exact`; a matcher object with a key other than `match`, or whose `match` is not a string; a pattern refused by FR-006. `checkTrajectory` throws a `TypeError` that lists the same errors, and throws a `TypeError` naming `actual` or `actual[i].tool` / `actual[i].args` when the calls are not an array of `{ tool: nonempty string, args?: object or null }`.
- **FR-002**: Mode `exact` passes when the calls are the expected steps, in the same order and count, where an optional step may be absent: every required step is matched in order, and every call is matched to a step. A call that matches no step, or repeats a step beyond its count, is in `unexpected`. `[A optional, A]` against `[A]` passes (the alignment is optimal, not greedy).
- **FR-003**: Mode `in-order` passes when the expected steps appear in the calls as a subsequence in order (optional steps may be absent). Calls between or around them are allowed unless `allowExtra` is `false`; then a call that matches no expected step fails the check, while a repeat of an expected call does not (only `exact` limits the count).
- **FR-004**: Mode `any-order` passes when every required step is matched by its own call, in any order: one call satisfies at most one step, so a step listed twice needs two calls. `allowExtra: false` fails the check on a call that matches no expected step, as in FR-003.
- **FR-005**: A step matches a call when the tool names are equal and, for each key named in the step's `args`, the call's arguments are an object that has that key and the value matches: a plain value (string, number, boolean, null, array, or an object that is not a matcher) is compared with `util.isDeepStrictEqual`; a matcher `{ "match": "<pattern>" }` is a pattern in the regular-expression subset of FR-006, with the meaning JavaScript's `RegExp` gives it (no flags, an unanchored search as `re.test`), tested against the value's string form (the string itself, or its `JSON.stringify` text). Keys the step does not name are ignored. A call whose arguments are `null` or missing matches only a step without `args`.
- **FR-006**: A pattern never runs on JavaScript's backtracking `RegExp`. The module parses it and compiles it to a Thompson NFA, which it simulates over sets of states (a Pike VM without captures), so one match costs O(NFA states × input length) for every accepted pattern. The accepted syntax, with `RegExp`'s meaning on UTF-16 code units: literal characters and escaped metacharacters; `.` (any code unit but a line terminator); classes `[...]` and `[^...]` with ranges and escapes; `\d \D \w \W \s \S`; `\t \n \v \f \r`, `\xHH`, `\uHHHH`; groups `( )` and `(?: )`; alternation `|`; the quantifiers `* + ? {n} {n,} {n,m}`, with an optional lazy `?`; and the anchors `^` and `$`. Anything else is refused with an error that starts with the field path and names the construct and its position: backreferences, lookahead and lookbehind, `\b` and `\B`, named groups, inline flags or group modifiers, `\p`, `\c`, `\0` and other escaped letters or digits, a `{` that starts no quantifier, and syntax errors. Hand-set bounds, labelled so in the code: a pattern of at most 256 characters, a counted repeat of at most 1000, at most 2048 NFA states, at most 8192 compile steps (4 × the state cap; a step is one tree node visited or one turn of a repeat's loop, a turn that adds no state included, so compile work is bounded and not only the NFA's size), and a value of at most 4096 characters (a longer value never matches). In a test, each of `.*.*.*.*.*.*x`, `.*.*x`, `a*a*x`, `\w+\w+x`, `(a|a)*x`, `a{0,1000}a{0,1000}x`, `^.*.*.*x`, `(a+)+x` and `(a*)*x` is accepted or refused, and the whole set finishes in under 2 s against a 4096-character hostile value. The near-worst accepted pattern, `a{0,1000}x` (2003 states), is checked for correctness (accepted, no match on that value, a match at the end of a long one) but not timed: its cost is linear by construction, at most `MAX_NFA_STATES` × input length, so a wall-clock limit on it measures machine load, not complexity. In a test, `(((a{0}){1000}){1000}){1000}`, `((((a{0}){1000}){1000}){1000}){1000}` and `(((){1000}){1000}){1000}`, which add no state however deep they nest, are each refused or compiled, all three in under 1 s. On 42 ordinary patterns × 49 inputs, and for `.`, `\d \D \w \W \s \S` and one class on all 65536 code units, the matcher gives the same answer as `RegExp.test`.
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

**The pattern matcher.** A recursive-descent parser (disjunction, alternative, term, atom, class)
turns the pattern into a tree of character sets, anchors, sequences, alternations and repeats.
Character sets are sorted ranges of UTF-16 code units; `\D`, `\W`, `\S`, `[^…]` and `.` are
complements over 0–0xFFFF, so a set test is a range scan. The tree compiles to instructions:
SET (consume one code unit in a set), SPLIT and JMP (free moves), BOL, EOL and MATCH. `x{n,m}`
becomes n copies of x and m − n optional copies; `x{n,}` becomes n copies and a loop.

Compiling counts its real work as it goes, never an estimate made beforehand: adding a 2049th
state is refused, and so is an 8193rd step (each node visited and each turn of a repeat's loop,
even one that adds no state). The second bound matters because a repeat of something with no
state, such as `(a{0}){1000}` or `(){1000}`, never grows the state count: an estimate counted it
as 0 states while each nested level multiplied the compile work by 1000.

The simulation keeps the list of live SET states, adds the free-move closure of each state
that consumed the current code unit, and adds the start state again at every position (an
unanchored search). A state is entered at most once per position (a stamp per state), which is
also why loops over an empty match (`(a*)*`) terminate. The work buffers are allocated once per
compiled pattern and reused. After the parser accepts a pattern, `RegExp(pattern)` is compiled
too, never run, so a pattern `RegExp` would reject is never accepted.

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

- **Matcher cost.** One match costs at most 2048 states × 4096 code units, about 8.4 million
  state visits. On the runner (Node 24, 2026-11-30, load average about 13) the near-worst
  accepted pattern, `a{0,1000}x` (2003 states), took 130–200 ms per 4096-character value, and
  ordinary patterns of a few dozen states a few milliseconds. The cap was first 4096 states:
  `a{0,1000}a{0,1000}x` (4002 states) then took 240–300 ms per value, and the regression set
  reached 1.36 s of its 2 s bound with three test runs in parallel, too thin a margin for CI, so
  the cap is 2048 and that pattern is refused. A check evaluates each step against
  each call whose tool name matches, so an expected file made of many such patterns, against many
  long values, can still add up to minutes. That cost grows linearly and is set by the person who
  writes the expected file; a value from a run cannot raise it.
- **Compile work.** Real patterns take 2 to 4 compile steps per state, so the 8192-step budget
  (4 × the state cap, hand-set) refuses only patterns that repeat something with no state many
  times, such as `((a{0}){1000}){1000}`; one level, `(a{0}){1000}`, still compiles. The worst
  accepted pattern compiles in a few milliseconds.
- **Matcher fidelity.** Our parser could read a pattern differently from `RegExp`. Guards: the
  accepted grammar is a small subset; whatever is not plainly in it is refused rather than
  guessed (a literal `{`, a class range with `\d` at an end, `\b` inside a class); the pattern is
  also compiled by `RegExp`; and the differential tests compare the answers with `RegExp.test`.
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
- 2026-11-30 (review): Q the first version ran patterns on `RegExp` behind a shape check, which accepted `.*.*.*.*.*.*x` and then hung for over 60 s on a 4096-character value. Is a quantifier-count cap enough? → A no. Measured on Node 24 against `"a".repeat(4096)`, `.*.*x`, `a*a*x`, `\w+\w+x`, `a{0,4000}a{0,4000}x` and `^.*.*.*x` each took over 20 s, so two unanchored quantifiers are already too many. Decision (Hikmah/Jev, recorded): patterns run on the module's own Thompson NFA matcher (FR-006). Rejected: V8's experimental linear engine (the `l` flag), because its switch is process-global and its behaviour is not defined when set after start-up; and running `RegExp` in a worker with a timeout, because that gives a flaky verdict under load.
- 2026-11-30 (review 2): Q the state cap was checked against an estimate that counted a repeat of a zero-size node as 0 states, so `(((a{0}){1000}){1000}){1000}` (28 characters) took 20 s to compile and each further level 1000 times more. Is fixing the estimate enough? → A no; bound the work itself. Compiling counts every node visit and every turn of a repeat's loop against `MAX_COMPILE_STEPS` (8192, hand-set) and every state added against `MAX_NFA_STATES`, both as it goes, and the estimate is removed. Collapsing zero-size repeats in the parser was left out, so the budget is the one guard and the tests reach it.

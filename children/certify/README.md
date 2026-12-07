# @codewithjuber/certify

Yes/no answers that come with a certificate, so that a second, independent piece of code can
re-check the answer without trusting the one that produced it. Node.js 22 or later, ES modules
only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. This package is
the library only: the `forge certify` command-line tool is not part of it yet.

## What it does

A proposer (a model, a person, or the built-in search) suggests an answer. A separate checker
that always terminates decides whether the certificate holds. The answer is YES or NO with a
certificate, or an honest refusal: ASK when the question's meanings disagree, DEFER when the
evidence is invalid, WAIT when a stream is not sealed, UNKNOWN when a budget ran out. Nothing is
guessed.

- **Reachability** (`./reach`). Is vertex `t` reachable from `s`? YES carries a path; NO carries
  a closed set that contains `s`, excludes `t` and has no edge leaving it.
- **State-machine equivalence** (`./fsm`). Do two Moore machines give the same output after
  every finite word? YES carries a relation between their states; NO carries a word on which
  they differ. The module also learns a machine from queries under a stated bound on the
  target's number of states.
- **Clarify first** (`./clarify`). When a question has several plausible meanings, compute the
  answer under each. If they agree, answer; if not, ask the shortest question that separates
  them, found by an exact search.
- **Signed CI receipts** (`./receipts`, `./ci-attention`). A trusted collector signs a snapshot
  of one GitHub Actions attempt with Ed25519 (`node:crypto`). The verifier pins the collector's
  public key and takes the expected scope and the clock from the operator, never from the
  receipt. `decideAttention` then answers "does this run need attention?" from a verified
  receipt, a snapshot or simulated events. The 8-state machine it uses ships as
  `data/ci_attention.json`.
- **One envelope** (`./core`, `.`). Every certificate is `{kind, version, question, answer,
  witness, assumptions, checker}`. Importing the entry point registers one independent checker
  per kind, and `checkCertificate` picks it by `kind` alone.

## Install

```sh
npm install @codewithjuber/certify
```

## Usage

Reachability, then re-checking the certificate against the graph it was found in:

```js
import { checkCertificate } from "@codewithjuber/certify";
import { decideReach, fromEdges } from "@codewithjuber/certify/reach";

const graph = fromEdges([["a", "b"], ["b", "c"], ["d", "c"]]);

const { certificate } = decideReach(graph, "a", "c");
// certificate.answer === "YES", certificate.witness === ["a", "b", "c"]
checkCertificate(certificate, { graph }); // { ok: true, reason: "a path of 2 edges runs from s to t in the given graph" }

const no = decideReach(graph, "c", "a").certificate;
// no.answer === "NO", no.witness === ["c"] (a closed set: no edge leaves it)
checkCertificate(no, { graph }); // { ok: true, ... }

checkCertificate(certificate); // { ok: false, reason: "no graph was given: ..." }
```

State-machine equivalence. A machine is `{outputs, transitions, start}`: one output per state
and one row of next states per state, one column per input symbol:

```js
import { checkCertificate } from "@codewithjuber/certify";
import { fsmCertificate } from "@codewithjuber/certify/fsm";

const parity = { outputs: ["even", "odd"], transitions: [[0, 1], [1, 0]], start: 0 };
const parityBy4 = {
  outputs: ["even", "odd", "even", "odd"],
  transitions: [[2, 1], [3, 0], [0, 3], [1, 2]],
  start: 0,
};
const same = fsmCertificate(parity, parityBy4);
// same.answer === "YES", same.witness === { relation: [[0, 0], [0, 2], [1, 1], [1, 3]] }
checkCertificate(same); // { ok: true, reason: "accepted by the fsm-equivalence checker" }

const other = { outputs: ["even", "odd"], transitions: [[0, 0], [1, 0]], start: 0 };
const differ = fsmCertificate(parity, other);
// differ.answer === "NO", differ.witness === { word: [1] }
checkCertificate(differ); // { ok: true, ... }
```

## What a certificate contains and how `check` re-verifies it

A certificate is plain JSON with seven fields: `kind` (which checker decides it), `version`,
`question`, `answer`, `witness` (the evidence), `assumptions` (a list of the premises the answer
rests on, as text) and `checker` (a name, informative only).

`checkCertificate(certificate, context)` looks the checker up by `kind`, runs it, and returns
`{ok, reason}`. It never throws. A malformed certificate, an unknown kind, a checker that throws,
returns a promise or answers anything but success all give `ok: false`.

- A **reach** certificate is re-checked by walking the witness in the graph passed as
  `context.graph`: a path must follow real edges from `s` to `t`; a closed set must contain `s`,
  exclude `t` and have every outgoing edge land inside it. Without a graph it fails.
- An **fsm-equivalence** YES is re-checked by confirming that the relation pairs the start
  states, that related states have equal outputs, and that related states stay related on every
  symbol. A NO is re-checked by running both machines on the word.
- A **ci-attention** answer built from a signed receipt checks only with the operator's own
  `{publicKey, expectedScope, now}` in the context; without them it fails. A snapshot
  certificate or a DEFER checks without context.

## Limits

- It certifies only questions that have a terminating checker. Halting is undecidable, so
  nothing here says what an arbitrary program will do.
- A certificate is about the model it was given. A graph that misses an edge, or an import the
  scanner cannot see, yields a certificate about the omission.
- A learned machine (`fsm-learned`) is exact only under its stated bound on the target's number
  of states. Finite answers can never prove that bound, so it is an assumption of the
  certificate, and nothing is claimed beyond it. The words to record grow exponentially with the
  bound, so the learner has caps.
- A signed CI receipt rests on a trusted collector, which can still be wrong. A source that
  omits a row and understates its total defeats signatures: the signature covers what the
  collector read, not what it did not see. Every receipt certificate states both limits.
- The user's intended meaning is not modelled. The clarify rule works on the meanings it is
  given.
- The 8-state CI machine equals the 68-state reference on every finite word by a proof in the
  research kit (Lean) that is not part of this package. The package re-checks the relation on
  load and all words through length 4.
- **Network.** The library makes no network calls. Collecting a receipt means reading a GitHub
  Actions attempt and its job pages through the GitHub API; that collector is in forgekit's
  command-line tool, not in this package. Here the caller supplies the rows.
- **No command-line tool yet.** `forge certify` is not part of this package.
- **Naming.** A `ci-attention` certificate's assumption text includes the package name taken
  from the brand layer. Built here, it names `@codewithjuber/certify`; built in forgekit, it
  names `forgekit`. This only changes that line of text. The checker verifies the assumptions
  field as a list of non-empty strings and does not compare their text, so a certificate made by
  either package verifies in the other.

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/certify/`, `data/` and `test/` are copied unchanged from it, and `package.json`
and `brand.json` are generated. Please open issues and pull requests at
<https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/certify/blob/main/LICENSE).

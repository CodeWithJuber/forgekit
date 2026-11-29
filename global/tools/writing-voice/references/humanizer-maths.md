# Humanizer maths: a measurable design

The humanizer method ([humanizer.md](humanizer.md)) can be turned into measures and an algorithm. Each principle becomes a number, and the rewrite becomes an optimisation with two hard constraints: the meaning does not change and no claim is added. `forge humanize` implements this design; the notes under each measure say how.

## From principles to measures

Notation: a text T has sentences s1 to sn; A is the author's own sample writing; F is the list of facts the author stands behind; E is a sentence-embedding function; C(T) is the set of claims in T (numbers, named facts, promises, expressed feelings).

| Principle | Measure | What it catches |
|---|---|---|
| Load-bearing test (P4) | Load of each sentence | Sentences that support nothing |
| Decoration is the warning sign (P3) | Decoration ratio | Hype words, contrasts against a view nobody held, uncounted groups of three |
| No pretence, backed words (P1, P5) | Backing rate | Claims, numbers and feelings with nothing behind them |
| On-target speech (P2) | Meaning kept, new claims added | Drift from what was meant; invented content |
| Reader's language (P6) | Reader-fit gap | Words the reader would not use |
| Distinct voice (P7) | Voice distance | Text that could be anyone's |

**1. Load of a sentence.** Remove the sentence and measure how much the whole changes. Pair it with redundancy, the closest match among the other sentences. A sentence is a deletion candidate when its load is low and its redundancy is high: it changes nothing and repeats something.

```latex
L_i = 1 - \cos\big(E(T),\, E(T \setminus s_i)\big), \qquad \rho_i = \max_{j \neq i} \cos\big(E(s_i),\, E(s_j)\big)
```

A stricter version counts propositions: the load of a sentence is the number of statements it makes that no other sentence already implies. U is the share of sentences that fail the load test.

*In forgekit:* E is the configured embedding provider (`FORGE_EMBED`) when one is set, otherwise a term-frequency vector with cosine, with decoration words left out. The output names the backend that served. A sentence counts as idle when it is close to another sentence (cosine at least 0.5 on term frequencies, 0.8 on embeddings) and either its load is under half that of a sentence sharing nothing with the rest, or under a quarter of its words appear nowhere else. The second test exists because a short sentence changes the whole little even when it says something new. `calibrate` replaces the half with the lowest tenth of the author's own sentences.

**2. Decoration ratio.** Count each flagged pattern k (intensifiers, hype words, "not just X but Y", adjective triads, announcing openers, restating closers), weight it, and divide by the number of sentences. A device that is literally true and loses meaning when made plain is not counted.

```latex
D = \frac{1}{n} \sum_k w_k \, c_k(T)
```

*In forgekit:* a fixed lexicon per category; a triad is not counted when the sentence also states a number.

**3. Backing rate.** The share of claims that some fact in F supports, judged by an entailment model with threshold θ.

```latex
B = \frac{\big|\{\, c \in C(T) : \max_{f \in F} p(f \Rightarrow c) \ge \theta \,\}\big|}{|C(T)|}
```

*In forgekit:* the default test is lexical. A number (digits or words: "forty" matches "40") must appear in F with the same unit ("$5" is not backed by "5 March"), and a name must appear in F; a promise needs a fact sharing at least half its content words; a feeling needs such a fact that also names the feeling. `--llm` asks a model a yes/no entailment question instead. The output says which test ran, and the lexical test misses paraphrases.

**4. Meaning kept and claims added,** between a draft T and a rewrite T'. M is the share of audited claims the rewrite still states. N is the number of claims in the rewrite that neither the draft nor the facts support. N must be zero.

```latex
M = \frac{\big|\{\, c \in C^{*}(T) : T' \Rightarrow c \,\}\big|}{|C^{*}(T)|}, \qquad N = \big|\{\, c' \in C(T') : T \nRightarrow c' \ \text{and} \ F \nRightarrow c' \,\}\big|
```

*In forgekit:* for N, a capitalised word that opens a sentence also counts as a name unless it is a common function word, so "Stripe handled it." cannot enter as a new claim. A plain statement with no number, name, promise or feeling ("the tool encrypts data") is not detected as a claim by the lexical test; read accepted edits for new wording.

**5. Reader-fit gap.** The share of content words that are not in the reader's vocabulary, taken from the reader's own messages or a word-frequency band.

```latex
R = \frac{|\{\, w \in T : w \notin V_R \,\}|}{|\text{content words of } T|}
```

*In forgekit:* V_R comes from `--reader <file>`. Without it, R is reported as not measured rather than guessed.

**6. Voice distance.** Describe style as m features: mean and spread of sentence length, rates of common function words, punctuation habits, contractions, use of "I", vocabulary variety, how sentences open. Standardise each feature against the author's own samples and average the gaps. This is the idea behind Burrows's Delta in authorship studies, pointed at one author's profile.

```latex
z_k = \frac{\varphi_k(T) - \mu_k^{A}}{\sigma_k^{A}}, \qquad V = \frac{1}{m} \sum_{k=1}^{m} |z_k|
```

The target is the author's own profile, not a universal "human" number. Two honest writers can have very different scores.

*In forgekit:* `forge humanize calibrate --author <files…>` stores the means, spreads and load threshold in `.forge/voice-profile.json`.

## The rewrite as constrained optimisation

The rewrite T' is chosen to lower one combined score while the conditions hold.

```latex
\min_{T'} \; J(T') = w_D D(T') + w_U U(T') + w_V V(T', A) + w_R R(T')
```

```latex
\text{subject to} \quad M(T, T') \ge \theta_M, \qquad N(T') = 0, \qquad B(T') = 1, \qquad |T'| \le |T|
```

In words: less decoration, fewer idle sentences, closer to the author's voice, closer to the reader's words; nothing that mattered is lost, nothing is invented, every remaining claim is backed, and the text does not grow.

### Algorithm

1. **Extract and audit claims.** Check each claim against the facts list. Unbacked claims go to the author as questions, or are deleted. Nothing is ever added to make a sentence sound better.
2. **Score the draft:** D, U, V, R and B.
3. **Propose edits** for each sentence: delete it; replace a decoration with a backed fact; swap a word for the reader's word; split or merge sentences to move the length profile toward the author's; move the main point to the front.
4. **Filter by the hard conditions.** Discard any edit that lowers M below its threshold, makes N above zero, or leaves a claim unbacked.
5. **Accept the edit that lowers J the most.** Repeat. A small beam of the best few candidates can replace the single best.
6. **Stop** when the best available improvement is below a small ε, or the last pass changed fewer than one sentence in ten, or after three passes.
7. **Force check.** If the main point is no longer stated firmly, restore the strongest true statement of it.
8. **Report** the before and after scores, each deleted claim with its reason, and the questions left for the author.

```
function rewrite(T, A, F, V_R):
  claims = extract_claims(T)
  for c in claims:
    if not backed(c, F): ask_author_or_delete(c)
  best = T
  for pass in 1..3:
    improved = false
    for s in sentences(best):
      for e in propose_edits(s):          # a language model proposes; it does not decide
        cand = apply(best, e)
        if meaning_kept(T, cand) < theta_M: continue
        if new_claims(cand, T, F) > 0:      continue
        if backing(cand, F) < 1:            continue
        if J(cand) < J(best) - epsilon:
          best = cand; improved = true
    if not improved or changed_share(best) < 0.10: break
  best = restore_main_point_if_lost(T, best)
  return best, report(T, best)
```

The language model only proposes edits. The scoring and the conditions are ordinary code, so every accepted change has a measured reason.

*In forgekit:* one model call per pass returns typed edits as JSON (delete, replace, merge with the next sentence, move to the front). An edit is accepted when it passes the conditions and either leaves fewer claims unbacked or lowers J by more than ε, so unbacked claims are worked off first and B = 1 is reached where the facts allow. When it is not, the report says so and lists the questions for the author.

## Commands

| Step | Command |
|---|---|
| Score a draft | `forge humanize score draft.md --author a1.md a2.md --reader reader.md --facts facts.md` |
| List claims as backed or unbacked, with questions for the author | `forge humanize audit draft.md --facts facts.md [--llm]` |
| Store the author's profile | `forge humanize calibrate --author a1.md a2.md a3.md` |
| Run the rewrite loop (needs an LLM provider) | `forge humanize rewrite draft.md --facts facts.md --author … --out new.md` |
| Gate a rewrite: facts kept, no taboo phrase, readable rhythm, limited drift ([rubric.md](rubric.md)) | `forge humanize check draft.md new.md --preset blog --facts facts.md` |
| Record a new AI tell for this project ([taboo-phrases.md](taboo-phrases.md)) | `forge humanize taboo add "<phrase>" --category <c>` |

## How to test it

- **Meaning:** on 50 samples, a person checks that no fact changed; the automatic new-claim count must also be zero.
- **Author test, blind:** the author ranks the original, this rewrite and a pattern-removal rewrite on "would I send this?"
- **Reader test:** time to answer one comprehension question about each version.
- **Ablation:** switch each measure off in turn to see what it contributes.
- **Calibration:** set thresholds from the author's own good writing, for example the lowest tenth of load values there.

## What it cannot claim

- No score proves a text is "human". The measures target truthful, load-bearing, personal writing.
- It is not built to get past AI-detection tools, and it must not be used to disguise who or what produced a text. Pretence is the fault the method removes.
- Embedding and entailment checks make mistakes. The hard conditions reduce meaning drift but do not remove it, so the author approves the final text.
- The parts are established methods: stylometry, entailment checking and information measures. What is new is the combination: a claim-backing condition, a deletion test for idle sentences, and distance to one author's own profile, used together as the objective of the rewrite.

# What ForgeKit retrieves within a fixed context budget

On the independent LoCoMo test, ForgeKit's lexical raw retrieval and turn-level BM25 supplied complete annotated evidence at similar rates. The prespecified analysis rejected a five-percentage-point ForgeKit advantage at 512 tokens. The conclusion depends on how uncertainty is estimated from the ten dialogues.

| Primary measure at 512 tokens | ForgeKit raw lexical | Turn-level BM25 |
| --- | ---: | ---: |
| Dialogues, each weighted equally | 10 | 10 |
| Complete annotated support, dialogue-weighted | 44.52% | 45.03% |
| Complete annotated support, pooled questions | 64/146 | 65/146 |
| Mean evidence tokens on those questions | 492.4 | 504.0 |
| Exclusive hits in the paired comparison | 12 | 13 |

The paired difference was **−0.51 percentage points**. The protocol's 95% percentile cluster-bootstrap interval was **−5.92 to +4.34 points**, just below its +5 margin. The exact two-sided sign flip for zero difference gave **p = 0.9102** (466 of 512 distinct flips). Leaving out any one dialogue moved the point estimate between −1.5 and +1.0 points. A post hoc exact enumeration of the bootstrap distribution gave −5.89 to +4.51 points. A paired Student t interval across the same ten dialogue differences gave **−6.88 to +5.86 points**, which includes the margin. These observations do not establish equivalence or a BM25 advantage. [Frozen decision rule](PROTOCOL.md) · [Independent reanalysis](results/check_primary.py)

## Where the choice of method mattered

All entries below are complete-evidence rates averaged across test clusters. The questions, per-method costs and uncertainty estimates for each budget are available in the detailed tables.

| Test at 512 tokens | ForgeKit lexical | Turn BM25 | Turn BM25 + MiniLM | Recent contiguous window |
| --- | ---: | ---: | ---: | ---: |
| Engineering, 144 answerable questions across eight incident families | 68.1% | 91.7% | 99.3% | 18.1% |
| Handoffs, 60 answerable questions across ten workspaces | 90.0% | 80.0% | 100.0% | 100.0% |
| LoCoMo, 146 answerable questions across ten dialogues | 44.5% | 45.0% | 46.9% | 1.5% |

On the 60-turn engineering histories, ForgeKit found 40/48 complete supports. It found 28/48 on the 158-turn histories and 30/48 on the 327-turn histories. Turn BM25 found 48/48, 43/48 and 41/48 respectively. Length varies with the incident wording and values. These observations cannot identify an independent effect of length. At 256 tokens on LoCoMo the gap was wider than at 512, with 27.0% for ForgeKit and 38.7% for turn BM25. Using the production depth of ten reproduced ForgeKit's 512-token evidence rate on all three corpora. [Tables for every method and budget](results/TABLES.md)

![Complete evidence recall across three output budgets and three test corpora](results/evidence-by-budget.png)

## Summaries and token use

On the short handoffs, the centroid summary delivered 45/60 complete supports in **76.1 tokens** on average. Raw ForgeKit delivered 54/60 in **290.7 tokens**. The sliding window delivered 60/60 in **388.1 tokens**. An output allowance can go unused; these numbers show the cost and coverage of each choice.

LoCoMo's official citations identify whole utterances. Scoring the entire utterance favors whole-turn methods. When the secondary diagnostic required just a five-word fragment from each correct source, ForgeKit rose from 64 to 72 hits, the rolling summary from 2 to 15, and the centroid summary from 0 to 19; turn BM25 stayed at 65. A fragment can omit the answer. On 17 questions where an annotated scalar answer appeared literally in cited text, direct retrieval from the published abstractive summaries contained the answer on 4, raw ForgeKit on 13 and turn BM25 on 9. The 17 were selected using source labels before retrieval. This is too small and selective a sample to rank general-purpose summarizers. The supplied summary router, which retrieves source turns through the best-matching abstracts, recovered complete citations for 56/146. [External annotation audit](data/external.md)

## Contradictions, missing facts and multiple citations

* **Misleading premise.** In the engineering case `eng-aster-q4`, the query repeats “slate” as the active promotion lane. At 512 tokens ForgeKit retrieved a superseded or wrong-scope lane without delivering the authoritative “linen” update. For the neutral wording `eng-aster-q1`, its output included the current answer and a distractor. Across the engineering test, 91/120 hazard-annotated questions exposed at least one stale or wrong-scope statement. A reader could still reject it. [Engineering construction](data/engineering.md)
* **Missing evidence.** Every evaluated arm supplied context on all 40 adversarial LoCoMo questions. The development-calibrated gate withheld ForgeKit results on 18/40, while retaining only 42/64 previously complete answerable results. Six missing development cases across two templates give this threshold limited support for generalization. Neither emitting context nor withholding it observes what a downstream model would say.
* **Multiple sources.** At 512 tokens ForgeKit supplied every citation on 7/57 multi-citation LoCoMo questions; turn BM25 did so on 8/57. A post hoc replay found opposite failure modes. On `locomo-conv-26-q107`, the raw window kept a question beside its confirming reply; turn search missed the cited question. On `locomo-conv-26-q95`, both used 507 tokens, but the raw window cut off the relevant last sentence and turn search retained it. Source labels can themselves omit context or contain ambiguous attribution. [Selection and audit](data/external.md)

## Evidence base and reproducibility

The full run comprised 17,892 question–method–budget measurements, with 424 test questions and 42 development questions. Of the test questions, 350 were answerable and 74 tested missing or adversarial evidence. The two authored sets are synthetic. LoCoMo was produced independently, using generated and human-curated conversations. Its ten personal-conversation histories contained 369–689 turns and approximately 11,000–21,400 body-text tokens each. No production developer transcript or downstream reader was evaluated. All study sets are now public and would need fresh holdouts for future tuning claims. [LoCoMo, ACL 2024](https://aclanthology.org/2024.acl-long.747/)

The study used up to 14 retrieval arms and exact GPT-2 BPE accounting. All 52 targeted study and production recall tests passed. Two CPU encodings of 11,108 unique inputs yielded byte-identical caches; repeated retrieval runs reproduced the trial and aggregate files. Official Python tiktoken 0.12.0 independently recounted every measured context, with zero discrepancies and zero budget overruns. Study and native source hashes, datasets, seeds, asset revisions and platform versions are recorded in the manifest. [Run archive](results/run.tar.gz) · [Reproduction commands](README.md)

The original v2.4.0 benchmark reproduced unchanged: raw recall found 20/21 middle-turn answers at rank five. On the nine questions its first-and-last-turn baseline could answer, both methods found all nine by rank five; the baseline ranked all nine first and ForgeKit ranked eight first. Mean returned text was 631 characters for that summary and 3,967 for raw recall. The release fixture and its metric remain useful as a historical regression test. [Original benchmark](../raw_recall_eval.mjs)

**Hypothesis for replication.** The replay examples suggest testing a turn-first index that expands to adjacent turns within the budget. Its value for independent grounding, stale-state resolution or generated answer accuracy remains unmeasured.

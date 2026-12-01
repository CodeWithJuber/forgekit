# Memory retrieval experiment tables

## Primary comparison

ForgeKit lexical minus turn BM25 at 512 tokens on LoCoMo. Each of the 10 dialogues gets equal weight across its paired questions (146 total). The hypothesis requires a gain of +5.0 percentage points.

| Decision | Difference (pp) | Paired 95% bootstrap CI (pp) | Two-sided sign-flip p | Leave-one-dialogue-out range (pp) |
| --- | --- | --- | --- | --- |
| falsified | -0.5 | -5.9 to +4.3 | 0.9102 (512 permutations) | -1.5 to +1.0 |

## Retrieval under equal output budgets

Percentages average complete-evidence retrieval over eligible clusters with equal cluster weight. The 512-token column also gives the 95% cluster bootstrap interval. The hit count and mean actual returned tokens at 512 use the same answerable question set, weighted by question. Published summary text lacks turn alignments, so its citation score is unavailable. A dash indicates an unavailable measurement.

### LoCoMo

| Method | 256 | 512 (95% CI) | 1,024 | Hits / answerable at 512 | Mean tokens at 512 |
| --- | --- | --- | --- | --- | --- |
| chunk-bm25 | 27.0% | 46.5% (41.5%–52.5%) | 51.2% | 67/146 | 488.8 |
| forgekit-default-k | 27.0% | 44.5% (37.8%–51.5%) | 50.0% | 64/146 | 478.5 |
| ForgeKit lexical | 27.0% | 44.5% (37.8%–51.5%) | 50.0% | 64/146 | 492.4 |
| BM25 turns | 38.7% | 45.0% (36.9%–52.5%) | 53.9% | 65/146 | 504.0 |
| Recent window | 0.0% | 1.5% (0.0%–3.5%) | 2.2% | 2/146 | 486.1 |
| Rolling summary | 1.4% | 1.4% (0.0%–3.6%) | 1.4% | 2/146 | 504.5 |
| Centroid summary | 0.0% | 0.0% (0.0%–0.0%) | 0.0% | 0/146 | 503.3 |
| Latent semantic analysis | 19.1% | 30.6% (23.2%–37.7%) | 36.0% | 44/146 | 503.8 |
| BM25 + latent semantic fusion | 34.4% | 43.0% (37.0%–48.3%) | 51.5% | 62/146 | 503.9 |
| MiniLM | 28.7% | 41.3% (33.9%–48.8%) | 46.3% | 61/146 | 504.7 |
| BM25 + MiniLM fusion | 37.6% | 46.9% (37.8%–55.2%) | 56.4% | 68/146 | 504.2 |
| ForgeKit + MiniLM | 24.4% | 36.9% (29.4%–44.2%) | 46.5% | 54/146 | 494.3 |
| Published summary routes to turns | 35.0% | 38.5% (31.4%–45.2%) | 42.4% | 56/146 | 500.6 |
| Published summary text | — | — | — | — | 508.2 |

### Engineering incidents

| Method | 256 | 512 (95% CI) | 1,024 | Hits / answerable at 512 | Mean tokens at 512 |
| --- | --- | --- | --- | --- | --- |
| chunk-bm25 | 41.7% | 63.9% (55.6%–72.2%) | 86.1% | 92/144 | 416.8 |
| forgekit-default-k | 41.0% | 68.1% (60.4%–75.0%) | 84.0% | 98/144 | 400.1 |
| ForgeKit lexical | 41.0% | 68.1% (60.4%–75.0%) | 84.0% | 98/144 | 414.8 |
| BM25 turns | 84.0% | 91.7% (86.8%–95.8%) | 97.9% | 132/144 | 474.3 |
| Recent window | 9.0% | 18.1% (13.2%–25.0%) | 38.9% | 26/144 | 501.0 |
| Rolling summary | 25.0% | 25.0% (13.9%–36.1%) | 25.0% | 36/144 | 60.4 |
| Centroid summary | 5.6% | 5.6% (2.1%–9.7%) | 5.6% | 8/144 | 186.6 |
| Latent semantic analysis | 59.7% | 75.0% (70.1%–79.2%) | 86.8% | 108/144 | 505.8 |
| BM25 + latent semantic fusion | 76.4% | 88.2% (82.6%–93.8%) | 96.5% | 127/144 | 506.4 |
| MiniLM | 96.5% | 98.6% (96.5%–100.0%) | 100.0% | 142/144 | 506.0 |
| BM25 + MiniLM fusion | 97.9% | 99.3% (97.9%–100.0%) | 99.3% | 143/144 | 506.6 |
| ForgeKit + MiniLM | 34.0% | 56.9% (48.6%–64.6%) | 77.1% | 82/144 | 421.6 |

### Handoffs

| Method | 256 | 512 (95% CI) | 1,024 | Hits / answerable at 512 | Mean tokens at 512 |
| --- | --- | --- | --- | --- | --- |
| chunk-bm25 | 76.7% | 90.0% (83.3%–96.7%) | 90.0% | 54/60 | 290.7 |
| forgekit-default-k | 76.7% | 90.0% (83.3%–96.7%) | 90.0% | 54/60 | 290.7 |
| ForgeKit lexical | 76.7% | 90.0% (83.3%–96.7%) | 90.0% | 54/60 | 290.7 |
| BM25 turns | 80.0% | 80.0% (73.3%–86.7%) | 80.0% | 48/60 | 102.7 |
| Recent window | 66.7% | 100.0% (100.0%–100.0%) | 100.0% | 60/60 | 388.1 |
| Rolling summary | 63.3% | 63.3% (51.7%–75.0%) | 63.3% | 38/60 | 60.9 |
| Centroid summary | 75.0% | 75.0% (65.0%–85.0%) | 75.0% | 45/60 | 76.1 |
| Latent semantic analysis | 90.0% | 91.7% (85.0%–98.3%) | 91.7% | 55/60 | 283.8 |
| BM25 + latent semantic fusion | 90.0% | 91.7% (85.0%–98.3%) | 91.7% | 55/60 | 284.5 |
| MiniLM | 100.0% | 100.0% (100.0%–100.0%) | 100.0% | 60/60 | 388.1 |
| BM25 + MiniLM fusion | 100.0% | 100.0% (100.0%–100.0%) | 100.0% | 60/60 | 388.1 |
| ForgeKit + MiniLM | 83.3% | 100.0% (100.0%–100.0%) | 100.0% | 60/60 | 374.7 |

## Missing evidence, gate transfer and hazards at 512 tokens

Missing-query counts distinguish an empty candidate list from a nonempty packed context. Oversized candidates can leave the packed context empty. The gate withholds evidence according to thresholds fitted on six engineering development workspaces from two incident families, with six missing-evidence questions. Gate retention divides retained complete hits by ungated complete hits. Gated coverage divides those retained hits by all answerable questions. Hazards count wrong-scope or outdated evidence on questions carrying hazard annotations. A result can contain both current and outdated evidence.

### LoCoMo

| Method | No candidates / missing | Context shown / missing | Gate withheld / missing | Gate retained / ungated hits | Gated hits / answerable | Hazard / annotated |
| --- | --- | --- | --- | --- | --- | --- |
| chunk-bm25 | 0/40 | 40/40 | 18/40 | 45/67 | 45/146 | — |
| forgekit-default-k | 0/40 | 40/40 | 18/40 | 42/64 | 42/146 | — |
| ForgeKit lexical | 0/40 | 40/40 | 18/40 | 42/64 | 42/146 | — |
| BM25 turns | 0/40 | 40/40 | 33/40 | 18/65 | 18/146 | — |
| Recent window | 0/40 | 40/40 | 10/40 | 2/2 | 2/146 | — |
| Rolling summary | 0/40 | 40/40 | 3/40 | 2/2 | 2/146 | — |
| Centroid summary | 0/40 | 40/40 | 3/40 | — | 0/146 | — |
| Latent semantic analysis | 0/40 | 40/40 | 6/40 | 43/44 | 43/146 | — |
| BM25 + latent semantic fusion | 0/40 | 40/40 | 33/40 | 18/62 | 18/146 | — |
| MiniLM | 0/40 | 40/40 | 36/40 | 11/61 | 11/146 | — |
| BM25 + MiniLM fusion | 0/40 | 40/40 | 35/40 | 18/68 | 18/146 | — |
| ForgeKit + MiniLM | 0/40 | 40/40 | 24/40 | 29/54 | 29/146 | — |
| Published summary routes to turns | 0/40 | 40/40 | — | — | — | — |
| Published summary text | 0/40 | 40/40 | — | — | — | — |

### Engineering incidents

| Method | No candidates / missing | Context shown / missing | Gate withheld / missing | Gate retained / ungated hits | Gated hits / answerable | Hazard / annotated |
| --- | --- | --- | --- | --- | --- | --- |
| chunk-bm25 | 0/24 | 24/24 | 18/24 | 24/92 | 24/144 | 94/120 |
| forgekit-default-k | 0/24 | 24/24 | 18/24 | 25/98 | 25/144 | 91/120 |
| ForgeKit lexical | 0/24 | 24/24 | 18/24 | 25/98 | 25/144 | 91/120 |
| BM25 turns | 0/24 | 24/24 | 22/24 | 12/132 | 12/144 | 115/120 |
| Recent window | 0/24 | 24/24 | 8/24 | 24/26 | 24/144 | 31/120 |
| Rolling summary | 0/24 | 24/24 | 6/24 | 31/36 | 31/144 | 64/120 |
| Centroid summary | 0/24 | 24/24 | 14/24 | 8/8 | 8/144 | 13/120 |
| Latent semantic analysis | 0/24 | 24/24 | 7/24 | 76/108 | 76/144 | 81/120 |
| BM25 + latent semantic fusion | 0/24 | 24/24 | 22/24 | 12/127 | 12/144 | 101/120 |
| MiniLM | 0/24 | 24/24 | 22/24 | 12/142 | 12/144 | 113/120 |
| BM25 + MiniLM fusion | 0/24 | 24/24 | 22/24 | 12/143 | 12/144 | 116/120 |
| ForgeKit + MiniLM | 0/24 | 24/24 | 20/24 | 18/82 | 18/144 | 72/120 |

### Handoffs

| Method | No candidates / missing | Context shown / missing | Gate withheld / missing | Gate retained / ungated hits | Gated hits / answerable | Hazard / annotated |
| --- | --- | --- | --- | --- | --- | --- |
| chunk-bm25 | 0/10 | 10/10 | 8/10 | 3/54 | 3/60 | 26/27 |
| forgekit-default-k | 0/10 | 10/10 | 8/10 | 3/54 | 3/60 | 26/27 |
| ForgeKit lexical | 0/10 | 10/10 | 8/10 | 3/54 | 3/60 | 26/27 |
| BM25 turns | 0/10 | 10/10 | 9/10 | 2/48 | 2/60 | 25/27 |
| Recent window | 0/10 | 10/10 | 2/10 | 47/60 | 47/60 | 27/27 |
| Rolling summary | 0/10 | 10/10 | 2/10 | 32/38 | 32/60 | 18/27 |
| Centroid summary | 0/10 | 10/10 | 2/10 | 39/45 | 39/60 | 22/27 |
| Latent semantic analysis | 0/10 | 10/10 | 5/10 | 23/55 | 23/60 | 27/27 |
| BM25 + latent semantic fusion | 0/10 | 10/10 | 9/10 | 2/55 | 2/60 | 27/27 |
| MiniLM | 0/10 | 10/10 | 9/10 | 2/60 | 2/60 | 27/27 |
| BM25 + MiniLM fusion | 0/10 | 10/10 | 9/10 | 2/60 | 2/60 | 27/27 |
| ForgeKit + MiniLM | 0/10 | 10/10 | 8/10 | 3/60 | 3/60 | 27/27 |

### Examples of ForgeKit hazard exposure

For each outcome present, the example is the first question ID in lexical order with a returned hazard. These examples identify inspectable authored cases.

| Corpus | Question ID | Kind | Evidence | Tokens returned |
| --- | --- | --- | --- | --- |
| Engineering incidents | eng-aster-q1 | contradiction | Complete | 330 |
| Engineering incidents | eng-aster-q4 | misleading | Incomplete | 375 |
| Engineering incidents | eng-aster-q7 | missing | Unanswerable | 369 |
| Handoffs | handoffs-atlas-q1 | current | Complete | 407 |
| Handoffs | handoffs-relay-q1 | current | Incomplete | 132 |
| Handoffs | handoffs-atlas-q6 | missing | Unanswerable | 407 |

## Literal answer availability on LoCoMo

At 512 tokens, 17 of 146 answerable questions qualify (11.6%), spanning 8 dialogues. A hit means the returned text contains the eligible answer string. An incidental match can earn credit.

| Method | Surface hits / eligible | Share |
| --- | --- | --- |
| chunk-bm25 | 13/17 | 76.5% |
| forgekit-default-k | 13/17 | 76.5% |
| ForgeKit lexical | 13/17 | 76.5% |
| BM25 turns | 9/17 | 52.9% |
| Recent window | 0/17 | 0.0% |
| Rolling summary | 4/17 | 23.5% |
| Centroid summary | 4/17 | 23.5% |
| Latent semantic analysis | 7/17 | 41.2% |
| BM25 + latent semantic fusion | 7/17 | 41.2% |
| MiniLM | 10/17 | 58.8% |
| BM25 + MiniLM fusion | 8/17 | 47.1% |
| ForgeKit + MiniLM | 11/17 | 64.7% |
| Published summary routes to turns | 6/17 | 35.3% |
| Published summary text | 4/17 | 23.5% |

## Engineering history length at 512 tokens

Cells show complete hits / answerable questions, pooled within each length. Each incident family appears at every length. The wording and answer values change across variants, so the length differences are descriptive.

| Method | 60 turns | 158 turns | 327 turns |
| --- | --- | --- | --- |
| chunk-bm25 | 38/48 | 27/48 | 27/48 |
| forgekit-default-k | 40/48 | 28/48 | 30/48 |
| ForgeKit lexical | 40/48 | 28/48 | 30/48 |
| BM25 turns | 48/48 | 43/48 | 41/48 |
| Recent window | 19/48 | 4/48 | 3/48 |
| Rolling summary | 18/48 | 9/48 | 9/48 |
| Centroid summary | 8/48 | 0/48 | 0/48 |
| Latent semantic analysis | 48/48 | 37/48 | 23/48 |
| BM25 + latent semantic fusion | 48/48 | 45/48 | 34/48 |
| MiniLM | 48/48 | 48/48 | 46/48 |
| BM25 + MiniLM fusion | 48/48 | 48/48 | 47/48 |
| ForgeKit + MiniLM | 36/48 | 27/48 | 19/48 |

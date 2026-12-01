# LoCoMo external retrieval test

Maharana, Lee, Tulyakov, Bansal, Barbieri and Fang released LoCoMo alongside their ACL 2024 paper. The authors generated the conversations with language-model agents and used human annotators during curation. This is a public evaluation collection about personal conversations. It provides an independent test of transfer beyond engineering transcripts. The ACL publication and the source release describe the collection and annotation process. [Paper](https://aclanthology.org/2024.acl-long.747/) · [Dataset](https://github.com/snap-research/locomo/tree/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376)

## Obtaining the source

The upstream repository specifies CC BY-NC 4.0. Obtain its file locally for noncommercial research subject to those terms. The study repository provides adapter code and aggregate results. It does not ship upstream conversations, questions, answer strings or generated summaries. Run the downloader from the ForgeKit root. Ordinary benchmark runs read the local file without network access. [Upstream license](https://github.com/snap-research/locomo/blob/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/LICENSE.txt)

```sh
node bench/memory_study/data/external_fetch.mjs /tmp/locomo10.json
```

For an offline machine, copy `data/locomo10.json` from commit `3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376`. Both the downloader and loader check SHA-256 `79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4`. The matching Git blob is `d95b872480b413d935821fdc3c84f8a8f5f29e73`.

## Sampling and labels

All 10 dialogues enter the test. They span 272 chronological sessions and 5,882 original turns, with 369–689 turns per dialogue. A retrieval query searches only its own complete dialogue history. Keep source speakers, timestamp metadata and whitespace-normalized utterances. Images, image-search queries and captions are excluded. The released session summaries are query-independent GPT-3.5 outputs. They are available to the two methods explicitly using the published summary. No method receives the QA array, event annotations, observations or answer key.

Of the 1,986 published questions, 4 lack evidence IDs, 9 have a missing referenced turn, and 732 additional items reference an image-bearing turn. This leaves 1,241 candidates. Some image-bearing turns also contain useful text. Excluding all of them avoids inferring whether an individual question needs the image, at the cost of selection bias. Within each dialogue and numeric source category, order candidates by the hexadecimal SHA-256 of `forgekit-locomo-v1|<id>` and take up to four. IDs use `locomo-<sample_id>-q<N>` where `N` is the 1-based position in the original QA array. The hash uses UTF-8. Selection is independent of method, score, answer-surface eligibility and question length. These fixed quotas produce a challenge set with a different category mixture from the full release.

| Native category ID | Selected | Citation scoring |
| --- | ---: | --- |
| 1 | 38 | All annotated turns |
| 2 | 40 | All annotated turns |
| 3 | 28 | All annotated turns |
| 4 | 40 | All annotated turns |
| 5 | 40 | Adversarial, no positive evidence |

For the 146 answerable items, the adapter treats the unique cited turns as a **single required set**. Fifty-seven cite multiple turns. Each quote is the complete normalized utterance. The original dataset provides dialogue IDs and an answer without minimal spans or alternative proof sets. The benchmark's strict score therefore measures complete annotated-utterance coverage. A sufficient paraphrase, an uncited alternative answer source, or a shorter extract from the cited turn can score zero. A complete cited turn can also omit context required to answer. Analyze the public and constructed suites separately. The ten dialogue clusters limit population inference.

Category 5 is marked unanswerable under the source task. Its native `adversarial_answer` is a distractor. Its cited turn may let a reader correct the false premise. It supplies no labeled harmful transcript span. External hazard rates are undefined. Emitting context and supplying an incorrect answer are distinct events.

## Secondary answer-surface diagnostic

`external-surface.mjs` accepts a simple scalar answer of at most eight Unicode word tokens that appears in at least one cited source utterance. The diagnostic normalizes NFKC and case and matches contiguous letter/number tokens on word boundaries. Its fixed filter excludes generic one-word answers, conjunctions, alternatives, and strings with common list separators. It requires at least one non-generic word containing three letters or a number with at least two digits. Only 17 of 146 answerable items in eight dialogue clusters qualify. For these questions all methods receive credit if the packed visible context contains that literal surface. The measure can credit incidental mentions or the wrong speaker, and misses valid paraphrases. It evaluates surface availability. It cannot establish answer correctness or quantify a general advantage for abstractive summaries.

## Annotation audit

A model reviewer read the native question, reference answer, cited utterances, speaker and timestamp for 19 of the 186 selected items. Sorting by SHA-256 of `forgekit-locomo-audit-v1|<id>` specified the fixed 10.2% sample. The reviewer assessed support using cited evidence before viewing any method scores. No item or gold label was changed. This was a single review without a second annotator or inter-rater estimate.

| Audited ID | Limitation visible in the citation |
| --- | --- |
| `locomo-conv-50-q1` | The speaker reports a recent trip, but the annotated date interval's lower bound is missing. |
| `locomo-conv-44-q116` | The cited scheduling reply omits the proposed activity. |
| `locomo-conv-43-q57` | An approximate duration appears without the instrument's identity. |
| `locomo-conv-41-q18` | The question asks for a possible academic degree. The supporting turn indicates an interest and allows multiple interpretations. |

Of the 19 inspected items, 14 were answerable and five were adversarial. The adversarial annotations included true accounts attributed to a different speaker and contexts compatible with part of a misleading query. This supports evaluating evidence retrieval separately from a reader's ability to check attribution and abstain. The four examples above illustrate limitations and do not estimate the dataset-wide error rate.

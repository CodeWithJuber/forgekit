# Memory retrieval under equal token budgets

This benchmark asks how often a retriever can deliver the evidence needed to answer a question within a fixed context allowance. It compares the v2.4.0 retrieval implementation with turn-level search, summaries, recency, and lexical–semantic fusion. The published run covers 424 test questions and 42 development questions at 256, 512 and 1,024 GPT-2 tokens. The six-session release fixture can still be run independently.

[Measured findings](RESULTS.md) · [All tables](results/TABLES.md) · [Paired data and manifest](results/run.tar.gz) · [Primary protocol](PROTOCOL.md) · [Sensitivity analyses](SENSITIVITY.md) · [Method specifications](methods.md)

## Inspect the published run

From the repository root, unpack the numerical results and check their digests. The archive includes per-question, per-method observations, aggregate estimates and slices, environment and corpus fingerprints, and the original benchmark's output. It contains no LoCoMo conversation text. Recomputing the primary test requires only Python's standard library.

```sh
study=bench/memory_study
work=$(mktemp -d)
mkdir "$work/published"
tar -xzf "$study/results/run.tar.gz" -C "$work/published"
(cd "$work/published" && sha256sum -c SHA256SUMS)
python3 "$study/results/check_primary.py" "$work/published/trials.jsonl.gz"
node "$study/tables.mjs" --results "$work/published"
```

## Reproduce the full experiment

Use Node 22 or newer and Python 3.11 or newer for the encoder. The measured environment used Node 24.22.3 and Python 3.12.14 on x86-64 Linux. The initial setup fetches the public tokenizer, licensed corpus, model files and Python dependencies. Retrieval and scoring then run offline. The optional Python toolchain is confined to the benchmark. Date, speaker, wording and source order come from each workspace; the scoring labels never enter the method API.

```sh
study=bench/memory_study
work=$(mktemp -d)
node "$study/tokenizer.mjs" --fetch
node "$study/data/external_fetch.mjs" "$work/locomo10.json"
python3 -m venv "$work/venv"
"$work/venv/bin/pip" install -r "$study/neural/requirements.txt"
node "$study/prepare_vectors.mjs" --external "$work/locomo10.json" --out "$work/texts.json"
"$work/venv/bin/python" "$study/neural/encode.py" --fetch --model-dir "$work/model" \
  --input "$work/texts.json" --output "$work/vectors.jsonl"
node "$study/run.mjs" --external "$work/locomo10.json" --vectors "$work/vectors.jsonl" --out "$work/run"
node "$study/tables.mjs" --results "$work/run" > "$work/TABLES.md"
node bench/raw_recall_eval.mjs --json > "$work/run/legacy.json"
node --test "$study"/*.test.mjs test/raw_recall.test.js
```

To run the two authored corpora without model weights or a Python environment, install the tokenizer once and run `node bench/memory_study/run.mjs --out /tmp/memory-authored`. Omitting the external input leaves the primary result unavailable. Omitting the vector cache drops all pretrained neural arms. An invalid input, failed checksum or missing required vector causes an error. Using the external input additionally enables its two published-summary arms. The plotting script accepts `--summary "$work/run/summary.json.gz" --out "$work/budgets.png"` with Matplotlib installed.

## Data, labels and inference

| Collection | Use | Statistical unit | Guide |
| --- | --- | --- | --- |
| Engineering incidents | Six dev and 24 test workspaces; independent incident families across splits | Incident family; three related variants per family | [Generation and split](data/engineering.md) |
| Handoffs | Ten test workspaces covering different logistical and editorial decisions | Workspace | [Authorship and labels](data/handoffs.md) |
| LoCoMo | Ten previously published dialogues; stratified deterministic sample of 186 questions | Dialogue | [License, selection, annotation audit](data/external.md) |

A gold set lists every source and quote required for one sufficient proof. Returning a quoted value from the wrong turn fails. A packet can carry both the correct decision and a superseded decision. Unanswerable questions have no positive proof. The benchmark separately records returned context, explicit empty retrieval, distractor exposure and a development-calibrated withholding decision. Only methods with original turn provenance enter the complete-evidence comparisons. Published abstract text competes on a separate literal-answer diagnostic.

The main comparison is a paired dialogue-weighted difference at 512 tokens. It has one fixed comparator, margin and decision rule. Other rankings and subgroup comparisons are descriptive. The intervals resample independent clusters, preserving within-history dependence. For auditing, the trials file includes workspace, question and cluster IDs, condition flags, actual token count, strict evidence hit, weaker citation localization, hazard and answer-surface indicators, and gate score and decision. Missing endpoints use JSON null.

The token cost includes speaker/date text when rendered and the actual separators between emitted candidates. It excludes the common question, prompt shell, metadata retained solely for scoring, computation of a summary or vector, and downstream answer generation. Model training, latency, total storage cost and end-user answer quality need separate experiments. The dataset and model have separate upstream terms. [LoCoMo paper](https://aclanthology.org/2024.acl-long.747/) · [Pinned dataset](https://github.com/snap-research/locomo/tree/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376) · [Encoder and dependencies](neural/README.md) · [v2.4.0 release comparison](https://github.com/CodeWithJuber/forgekit/pull/356)

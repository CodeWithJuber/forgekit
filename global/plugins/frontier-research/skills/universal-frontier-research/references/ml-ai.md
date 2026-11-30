# ML and AI Playbook

## Boundary diagnosis

Locate the obstruction before proposing an architecture:

- optimization: unstable gradients, poor conditioning, conflicting objectives, or reward hacking;
- representation: missing invariances, information bottlenecks, interference, or inadequate state;
- data: sparsity, contamination, leakage, label noise, shift, or unmeasured confounding;
- scaling: compute, memory, latency, data quality, or diminishing returns;
- evaluation: proxy mismatch, benchmark saturation, non-independent test sets, or selective reporting;
- agentic behavior: compounding tool errors, state corruption, non-stationary environments, or unverifiable completion.

Distinguish a real capability gap from a harness, prompting, decoding, or measurement artifact.

## Frontier ideation

Challenge implicit inductive biases and fixed/trained module boundaries. Consider differentiable relaxations of discrete bottlenecks, discrete constraints on unstable continuous systems, alternative state representations, uncertainty-aware routing, or evaluation objectives aligned with the actual failure mechanism. Use scaling and extreme sequence/width/adversarial regimes to expose where the idea should break.

## Minimum kill test

1. Build a synthetic task with a known generating rule and a cheap, non-vacuous baseline.
2. Change only the proposed mechanism. Match parameters, training tokens/examples, FLOPs, and tuning budget where relevant; if matching is impossible, report the asymmetry.
3. Predefine the primary metric, failure threshold, seeds, and ablation matrix. Include a shuffled-label, removed-component, or impossible-task control when appropriate.
4. Audit train/test contamination, evaluator leakage, hidden tool access, reward hacking, and baseline under-tuning.
5. Report variance, failure cases, inference cost, and negative results—not only the best run.

A toy success supports only a mechanistic lead. Before broader claims, test at least one natural dataset or realistic workload and compare against the strongest reproducible baseline available.

## Evidence requirements

Retrieve original papers and official artifacts for central claims. Record model/version, dataset revision, code commit, hardware or budget, prompts where relevant, and evaluation date. Do not invent benchmark values or describe an unrun ablation as completed.

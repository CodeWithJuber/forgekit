# Cross-Domain Research Contract

Use this reference whenever two or more domain playbooks are active.

## Separate the layers

Write a layer table before proposing a mechanism:

| Layer | Question | Admissible evidence | Validation standard |
| --- | --- | --- | --- |
| Formal | What is mathematically entailed? | Definitions, derivations, proofs | Proof or explicit counterexample |
| Computational | What does an implementation do? | Code, seeds, datasets, logs | Reproduction and controlled comparison |
| Empirical | What occurs in the world? | Observations and experiments | Measurement, controls, uncertainty |
| Interpretive | What does a text or historical source support? | Verified text, context, transmission, scholarship | Domain-appropriate source and contextual audit |

Add or remove layers as needed. Never let a successful layer silently validate another: a simulation does not prove physical reality, statistical association does not prove mechanism, and lexical correlation does not establish authorial intent or revelation-related claims.

## Specify the bridge

For every isomorphic mapping or analogy, record:

- source and target structures;
- objects, relations, and invariants preserved;
- objects and assumptions deliberately discarded;
- the prediction made possible only by the mapping;
- a target-domain counterexample that would break the bridge.

Use analogies to generate hypotheses, not as evidence for their truth.

## Run interface kill tests

Test the joins between domains, not only each domain separately:

- units, scales, timing, and boundary conditions;
- dataset or corpus provenance and representation choices;
- parameter identifiability and hidden degrees of freedom;
- whether a formal assumption has an empirical counterpart;
- whether an empirical pattern survives alternative formalizations;
- whether a computational label faithfully encodes the target concept.

If the bridge fails, preserve any valid single-domain result and report the failed interface as a negative result. Pivot to a different mapping only after naming the failed assumption.

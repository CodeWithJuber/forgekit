# Mathematics and Theoretical CS Playbook

## Boundary diagnosis

State definitions, quantifiers, assumptions, and the precise open implication. Identify the known barrier to existing methods—for example loss of compactness, parity obstructions, nonconstructive steps, relativization/algebrization limits, or combinatorial explosion—only after verifying it in a primary or authoritative source.

Separate:

- the full conjecture;
- solved special cases;
- the strongest known bounds;
- equivalent formulations;
- heuristic or numerical evidence;
- the new lemma that would represent real progress.

## Frontier ideation

Try dimensional reduction, duality or functorial translation, extremal and probabilistic reformulations, strengthened induction hypotheses, parameter fixing, or transport of a method across an explicitly verified equivalence. Target a constrained case, a sharper asymptotic bound, or an impossibility result before claiming a general solution.

## Minimum kill test

1. Enumerate small cases and pathological boundary cases with exact arithmetic where possible: empty/degenerate objects, `n = 0, 1, 2`, prime powers, singular matrices, disconnected graphs, noncommuting objects, and relevant extreme parameters.
2. Search for counterexamples to every proposed lemma, not only the headline claim.
3. Check dimensions/types and each use of hidden assumptions such as finiteness, commutativity, regularity, independence, or choice principles.
4. Attempt the reverse implication and known obstruction examples. Use Lean or another proof assistant when available for a lemma whose formalization clarifies dependencies.
5. Record the search space and algorithm. “No counterexample found” is evidence only about the tested finite region, never a proof.

For an alleged proof, verify every citation and theorem hypothesis, test the first nontrivial inference independently, and identify any circularity. A formally checked result must state the tool version, imported axioms, definitions, and remaining unformalized gaps.

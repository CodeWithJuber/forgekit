### Added

- **`forge research recent "<topic>"`: recent research weighed by evidence, not popularity.**
  - **Window:** only dated reports count; undated ones are excluded and counted.
  - **Chains:** near-duplicate copies and same-origin reports collapse into one provenance chain.
  - **Support:** noisy-OR corroboration over independent chains, with recency 2^(−age/half-life) and per-domain reliability from a Beta posterior that `forge research outcome` updates.
  - **Engagement:** only breaks ties between equally supported stories.
  - **Statuses:** contested stories show both sides, corrections mark a story superseded, and single-chain stories are unverified and listed to check before relaying.
  - **Diversity:** MMR and a per-origin cap.
  - **Sources and skill:** the keyless Hacker News source is built in, and hosts add their own reports with `--items`. The `recent-research` skill gives the workflow.

### Added

- **`frontier-research` plugin** in the `forge` marketplace (`/plugin install frontier-research@forge`):
  the universal-frontier-research skill for open research questions. It covers boundary mapping,
  assumption excavation, divergent hypotheses, adversarial prior-art checks and kill tests. It
  keeps an evidence ledger and labels each claim (established, contested, inference, novel
  hypothesis, negative result, unverified). It has playbooks for ML/AI, mathematics,
  biology/medicine, physics, systems engineering and Quranic studies. The plugin is opt-in and
  ships skills only (no hooks, no MCP server), so it adds nothing to sessions that do not enable
  it. `research-method` points to it for open questions.
- forgekit's own `.claude/settings.json` now offers the `frontier-research` and `mizan-mind`
  plugins at project scope.

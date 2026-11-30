# Roadmap

forgekit is a beta toolkit for shared evidence-referenced memory, heuristic change-impact
analysis, and explicit verification around coding agents — the state and checks a model does not
carry between sessions on its own, authored once and delivered as native config to every tool.
This is where it is headed.

Direction, not promises — shaped by the two field reports this project is grounded in
(the SDLC pain-point map and the ecosystem landscape). Open a Discussion to weigh in.

The *why* behind this roadmap — review findings, the Sept 2026 pain landscape, the
beta-to-prod plan, and the team-brain + JEV roadmaps — lives in
[docs/STRATEGY_2026.md](./docs/STRATEGY_2026.md).

## Now (`master`, v1.33.0)

The substrate is graded by decision math where it has been built: exemplar k-NN routing, entropy
secret detection, noisy-OR goal-drift over paths **and** the identifiers a file defines, and a
logistic specification-completeness gate. Keyword and path patterns remain in two places — the
completeness gate's features and test selection — and none of the weights is calibrated on recorded
outcomes yet; `intent/` holds the specs that replace them. Around it: docs↔code drift gating (`forge
docs check`, in CI) that now also reconciles diagrams, model prices, benchmark numbers, intra-repo
links, and roadmap freshness; a completion gate (Stop hook); and auto-release on merge. Gateway
environments are supported end to end — `ANTHROPIC_AUTH_TOKEN` recognized everywhere,
`ANTHROPIC_MODEL`/`FORGE_MODEL` model override, LiteLLM-gateway auto-classification of
`ANTHROPIC_BASE_URL`, and direct-HTTP LLM calls when the `claude` CLI is absent (`src/llm.js`). See
[CHANGELOG.md](./CHANGELOG.md).

## Shipped — Substrate v2 (P0–P3 and P5–P7, v0.5.0; P4 and P8 partial)

The plan lives in [docs/plans/substrate-v2/](./docs/plans/substrate-v2/00-overview.md)
(phase dependency graph + acceptance gates). Two phases do not meet their acceptance criteria and
are marked **partial**: P4 context assembly (budget overflow and pointer-only coverage were
reported as complete; the repair reports them) and P8 evaluation (no end-to-end cost has been
measured). Per-claim status is in [docs/status/](./docs/status/README.md). Every paper faculty and
mechanism mapped to an algorithm, unified by the **Proof-Carrying Memory (PCM)
protocol** (ADR-0006) — every stored thing is a claim that carries its evidence, earns
confidence only from independent oracles, and merges across teammates conflict-free
(git-native CRDT ledger).

## Shipped — 0.7.0

- **Zero-config provider auto-detection** — `autoDetectProvider()` probes env vars
  for LiteLLM (local + hosted gateway), OpenRouter, and Anthropic (key, auth token,
  or custom base URL); `forge init` reports what it found, no manual config needed.
  (OpenAI and Gemini detection shipped later as a low-configuration auto-detect fallback — see CHANGELOG.)
- **Hosted LiteLLM gateway** — `emitGatewayConfig()` writes a `litellm.config.yaml`
  exposing the complexity tiers as model aliases; point `ANTHROPIC_BASE_URL` at the
  proxy and every model call routes through it.
- **MCP server** — the cortex MCP server (`src/cortex_mcp.js`) exposes read-path
  tools for ledger, brain, atlas, recall, cost, substrate, and dashboard (39 MCP tools
  as of 0.8.x, including the write tools added in 0.8.0).
- **Cost dashboard** — `forge dash` serves a local HTML dashboard showing model spend,
  event timeline, and ledger health from `.forge/` data.

## Shipped — 0.6.0

- **Embeddings tier** — optional vector backend (`src/embed.js`, ADR-0005 dependency
  tier, stdlib fallback kept): `FORGE_EMBED=cmd:<command>` or
  `FORGE_EMBED=http:<url>` (OpenAI-compatible), disk-cached at
  `.forge/embed-cache.jsonl`; `forge reuse query` and `forge ledger query` replace the
  MinHash `rel` term with embedding cosine and print which backend served
  (`sim: minhash` / `sim: embed(cmd)`), degrading silently to MinHash on failure.
- **Public site redesign** — the landing page (`landing/index.html`) and generated
  status page (`scripts/build-pages.mjs` → `public/index.html`) are rebuilt on one
  8-color/4px design system and gated by `forge uicheck design` and the rendered
  `forge uicheck visual` gate; `.github/workflows/static.yml` builds and deploys an
  assembled `_site/` to GitHub Pages — landing at the site root, status page at
  `/status/`.

## Next

- **Legacy store retirement** — mostly shipped. The read-path flip (every read surface —
  cortex injection/status, the substrate advisory, routing, `recall list`, brain's
  AGENTS.md index — is a merged view (legacy ∪ ledger) via `src/ledger_read.js`) landed
  first, and the **write default has now flipped too**: `FORGE_LEDGER_ONLY` defaults on, so
  the legacy formats (`lessons/*.md`, recall/brain fact files) are no longer written and the
  ledger is the sole store. `FORGE_LEDGER_ONLY=0` is a one-release escape hatch that restores
  the file store. The only remaining step is deleting the now-dormant legacy write/read code
  once that escape hatch is removed in a later release.
- **Evidence before stronger claims** — the 2026-09-26 review's evaluation plan: an impact study
  on unseen repositories with the parser and relations frozen first, and co-edited-file prediction
  and regression-test selection reported separately; the universal router on a new scaffold, time
  split or language with real spend under an external cap, with a cascade cost model that
  conditions on earlier failures (the in-repo replay under-predicts cascade cost by 5–22%); and
  the P8 paired end-to-end cost harness. Until they run, the matching headlines stay `hypothesis` or `reported` in
  [docs/status/](./docs/status/README.md).
- **UI checks stay advisory** until a labelled set (keyboard, focus order, zoom, overflow,
  reduced motion, screen-reader names) measures their false-positive cost. OpenAI + Gemini
  provider detection (0.17.0) and the Playwright interaction loop (`forge uicheck interact`,
  0.16.0) have shipped; this list used to show both as open.
- **Advisory → gated promotions** — the measured-promotion gate has shipped
  (`src/promote.js`, generalizing the risk predictor's kill-criteria): a candidate only
  replaces a baseline when it beats it on held-out data, never by assertion. First
  application: the routing rubric's calibration check (`forge route calibrate`) — against a
  hand-labelled fixture, since no routing outcome is recorded to calibrate on; wiring real
  outcome data (a routed task's tier joined to its verification result) into it is still open.
  Remaining applications of the same gate: consolidation promotion (ʿilm→fahm) and M6 hazard
  estimates.

## Later / exploring

- `forge verify` independent-review wired into CI with provenance gating.
- Formal/semantic verification — documented as out-of-scope for now.
- Parametric learning channel (LoRA distillation) — deliberately out of scope (ADR-0006).

## Non-goals

Unbounded dependency growth — deps are selective, optional, and always backed by a
stdlib fallback path (ADR-0005). Reimplementing mature tools (skills installer,
subagent orchestration, SDD framework, SAST) — we wire the best existing ones. Bundling
a whole IDE. A hosted memory server — git _is_ the sync (see 02-team-memory.md).

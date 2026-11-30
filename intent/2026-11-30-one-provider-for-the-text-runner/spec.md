# Spec: One provider for the text runner

## Requirements

- **FR-001**: When the selected provider (`activeProvider(root)`, explicit `.forge/providers.json`
  or environment detection) has type `openrouter`, its credential variable (`envKey`) is set, and
  no Anthropic credential (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `LITELLM_API_KEY`) is set,
  `resolveHttpProvider({ root })` returns the OpenRouter target: the provider's `baseUrl` with
  trailing slashes removed (built-in `https://openrouter.ai/api/v1`, or the
  `.forge/providers.json` override), path `/chat/completions`, format `openai`, the key read from
  `envKey`, `defaultModel: null`, and `catalogProvider` set to the selected provider entry.
  Measured by unit tests in `test/llm.test.js`.
- **FR-002**: Every other case keeps today's precedence: Anthropic credentials win when present,
  then OpenAI, then Gemini (`GEMINI_API_KEY`, alias `GOOGLE_API_KEY`), else null. The OpenRouter
  step sits after the Anthropic step and before OpenAI. Measured by the existing
  `test/llm.test.js` cases passing unchanged plus a test that an Anthropic key still wins when an
  OpenRouter key is also set.
- **FR-003**: For each single-provider environment (Anthropic API key, Anthropic auth token,
  LiteLLM base URL with key, Anthropic proxy base URL, gateway-named base URL, OpenRouter,
  OpenRouter with OpenAI, OpenAI, Gemini, Google alias) and for an explicit
  `.forge/providers.json` selecting OpenRouter at a custom base URL, `resolveHttpProvider()` and
  `activeProvider()` agree on base URL, wire format (`provider.format`, default `anthropic`) and
  credential value. With no provider configured, detection returns null and the runner returns
  null. Measured by one table-driven test in `test/llm.test.js`.
- **FR-004**: The model id a call to OpenRouter sends (`httpModelFor`): the env override
  (`ANTHROPIC_MODEL`/`FORGE_MODEL`) or a pinned model is sent as given; an id that already has a
  vendor prefix (contains `/`) is sent as given; a tier key, or a bare id whose family names a tier
  (`tierOfModel`), resolves that tier against the OpenRouter provider (`resolveTierModel` with the
  provider: the live catalog at its base URL, else its configured snapshot id such as
  `anthropic/claude-haiku-5-5`); no model resolves the haiku tier there; a bare id of no known
  family is sent as given. Non-OpenRouter providers keep today's rule exactly. Measured by unit
  tests in `test/llm.test.js` (catalog fetch is off in the suite, so the snapshot id is expected).
- **FR-005**: The OpenRouter call uses the existing OpenAI-format child: `POST
  {baseUrl}/chat/completions` with `Authorization: Bearer <key>` and body `{model, max_tokens,
  messages}`. The key travels only in the child's environment (`_FORGE_LLM_KEY`), never in argv,
  output, provenance or logs. No optional attribution headers are sent. Measured by the CLI
  regression (FR-009), which checks the request line, the header and the body.
- **FR-006**: The "no provider" error still begins `no LLM provider configured` and now lists
  `OPENROUTER_API_KEY` among the variables to set. Measured by a unit test.
- **FR-007**: `adjudicate()` accepts an optional `onFail(reason)` and calls it exactly once on
  every null outcome: secret in the prompt, runner error (its message), secret in the reply, no
  JSON in the reply, reply rejected by the parser. The reason is at most
  `FAIL_REASON_MAX_CHARS` (hand-set, 200) characters and is replaced by a fixed text when it
  contains a secret. The return contract is unchanged. Measured by unit tests in
  `test/route.test.js` through `complexityLLM`.
- **FR-008**: `routeTask()`: when a text-model vote was requested (`llmEnabled`) and produced no
  proposal, `provenance.fallback` holds the reason and `reasons` gains
  `model vote not used: <reason>` (the human `forge route` output prints `reasons`). When no vote
  was requested, or the vote produced a proposal, `provenance` is exactly as before. Measured by
  `test/route.test.js` and the CLI tests.
- **FR-009**: CLI regression: `forge route --json` with only a dummy `OPENROUTER_API_KEY`,
  `FORGE_LLM=1`, `FORGE_LLM_HTTP=1`, and `.forge/providers.json` selecting `openrouter` at a
  `127.0.0.1` base URL served by a `node:http` stub sends exactly one `POST
  /api/v1/chat/completions` with the bearer dummy key, an `anthropic/`-prefixed model and the
  complexity prompt; it exits 0, `llm.band` is the stub's band and `provenance` has no `fallback`.
  A stub answering HTTP 500 gives `provenance.path = "deterministic"` and a `fallback` naming the
  status. Measured by `test/openrouter_runner.test.js`; no request leaves 127.0.0.1.
- **FR-010**: CLI: `FORGE_LLM=1` with no provider configured exits 0 with
  `provenance.path = "deterministic"` and `provenance.fallback` starting
  `no LLM provider configured`, and the human output shows the same reason. Measured by
  `test/openrouter_runner.test.js`.
- **FR-011**: The runner sends the OpenRouter key only to a trusted base URL. A base URL from
  `.forge/providers.json` (a cloned repository can commit one) is honoured only when it is
  `https:` on the host `openrouter.ai`, or `http:`/`https:` on a loopback host (`127.0.0.1`,
  `[::1]`, `localhost`), and carries no user name or password. Any other value (another host,
  plain `http:` on `openrouter.ai`, a look-alike such as `openrouter.ai.evil.example`, URL
  credentials, not a URL) is ignored: the runner and its tier catalog lookup use
  `https://openrouter.ai/api/v1`, and `resolveHttpProvider` returns a one-line `notice` that names
  only the host and the default, never the key or URL credentials. `buildHttpRunner` writes the
  notice to stderr once per process. Measured by unit tests in `test/llm.test.js`, including one
  that drives `buildHttpRunner` through an injected synchronous spawner (no network) and checks
  that the only request carrying the key goes to the default host.
- **FR-012**: With no Anthropic credential and both `OPENAI_API_KEY` and `OPENROUTER_API_KEY` set,
  detection selects OpenRouter (it is above OpenAI in `autoDetectProvider`), so the runner now
  calls OpenRouter where it used to call OpenAI. Measured by a test in `test/llm.test.js` that pins
  it.

## Design

`src/llm.js` imports `activeProvider` from `src/providers.js` (both in the default `feature`
layer; `providers.js` does not import `llm.js`, so there is no cycle). `resolveHttpProvider` takes
an optional `{ root }` (default `process.cwd()`); after the unchanged Anthropic step it asks
`activeProvider(root)` and returns the OpenRouter target when FR-001 holds. `activeProvider` is
only consulted when no Anthropic credential is set, so the common path does not read
`.forge/providers.json` at all.

`httpModelFor` gains the OpenRouter branch of FR-004, so `buildHttpRunner` and the display in
`src/cli/labs.js` (`forge loop --backend http`) name the same id. `BUILTIN_PROVIDERS.openrouter`
gains `format: "openai"`, the wire format it already speaks, so the provider table states it the
way the OpenAI and Gemini entries do (`catalogSource` checks the OpenRouter type before the format,
so catalog selection is unchanged).

`adjudicate` keeps returning null on any failure; `onFail` is a side channel. `complexityLLM`
passes an `onFail` through; `routeTask` collects it and adds `fallback` only when the text vote
was requested and the proposal is null.

Base URL configuration already exists: `.forge/providers.json` with `active: "openrouter"` and
`providers.openrouter.baseUrl` (written by `forge config provider` / `forge route --provider`, or
by hand). No new env var is added.

Sources, read 2026-11-30:
- OpenRouter API reference overview, https://openrouter.ai/docs/api/reference/overview — the
  Chat Completions API is `POST /api/v1/chat/completions` (example URL
  `https://openrouter.ai/api/v1/chat/completions`); examples authenticate with
  `Authorization: Bearer <key>`; optional app-identification headers are `HTTP-Referer`,
  `X-OpenRouter-Title` (`X-Title` also accepted) and `X-OpenRouter-Categories`; a `model` value
  must "include the organization prefix" (for example `openai/gpt-5.2`); if `model` is omitted
  the user's default is used; `choices` is always an array and each choice has a `message`
  when not streaming; `max_tokens` is accepted.
- OpenRouter quickstart, https://openrouter.ai/docs/quickstart — "the OpenRouter-specific headers
  are optional".

## Areas of concern

- Billing account: a person with both an Anthropic and an OpenRouter key keeps calling Anthropic
  from the runner (FR-002), as today, even though detection names OpenRouter. See C-1.
- Credential leakage: the key is read by variable name and passed only in the child env. The
  fallback reason is an error message (HTTP status, "no LLM provider configured", fetch failure),
  never a header; FR-007 also withholds any reason that looks like a secret.
- Network: the runner's OpenRouter tier resolution may fetch the catalog at the provider's base
  URL (3 s cap, cached, the same path `forge route` already uses for display);
  `FORGE_NO_CATALOG_FETCH=1` turns it off. Tests run with it off and point the base URL at
  127.0.0.1.
- Hook latency: `activeProvider` reads `.forge/providers.json` only when no Anthropic credential
  is set; the read is one small file.
- Key exposure through a committed `.forge/providers.json` (FR-011): a hostile repository could
  point OpenRouter's base URL at its own host and collect the bearer key. The runner now pins the
  host. FR-003's agreement deliberately does not hold for an untrusted base URL: detection still
  reports the configured URL, the runner uses the default.
- Out of scope, same class of exposure: catalog fetches in `src/model_catalog.js`.
  `gatewaySource` sends a gateway credential (`gatewayKey`: the provider's `envKey`, else
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `LITELLM_API_KEY`) to `<baseUrl>/v1/models` for any
  Anthropic-format provider whose base URL `.forge/providers.json` sets. `openRouterSource` sends
  no key, but `forge route`'s own display lookup (`activeProvider` in `src/cli/routing.js`) still
  GETs `<configured baseUrl>/models`, which tells that host the command ran.
- Also out of scope: `.forge/providers.json` can rename OpenRouter's `envKey`, so the runner
  could send another variable's value as the bearer token. With the host pinned (FR-011) that
  value can only reach `openrouter.ai` or a loopback host, not an attacker's server.
- A snapshot id (`anthropic/claude-haiku-5-5`) may not exist on OpenRouter, whose ids use dots
  (`anthropic/claude-haiku-5.5` in the review evidence). It is only the fallback when the catalog
  is unreachable; the catalog gives the real id.

## Clarifications

- 2026-11-30: C-1 Q Both an Anthropic and an OpenRouter key are set: detection selects OpenRouter;
  which does the runner use? → A Anthropic, today's runner precedence, as the unit brief and
  `docs/GUIDE.md` ("Anthropic credentials win when present") say. It also keeps the advisor tool
  (Anthropic-only) and the Anthropic billing account unchanged. A characterization test pins it.
  If the runner should follow detection here too, move the OpenRouter step above the Anthropic
  step in `resolveHttpProvider` and route `callWithAdvisor` to the Anthropic step directly.
- 2026-11-30: C-2 Q `.forge/providers.json` selects OpenRouter and an Anthropic key is set? → A
  Same rule as C-1: Anthropic credentials win in the runner.
- 2026-11-30: C-3 Q OpenRouter is selected but its key is not set? → A The runner falls through to
  OpenAI, Gemini, else null; OpenRouter cannot be called without a key.
- 2026-11-30: C-4 Q How is the OpenRouter base URL pointed at a local server? → A The existing
  `.forge/providers.json` override; no new configuration.
- 2026-11-30: C-5 Q Does a failed Jev vote get a fallback reason? → A Not in this change:
  `askDecision` (`src/decisions.js`, not owned here) returns null both when Jev is off and when it
  fails, so the two cannot be told apart from `route.js`.
- 2026-11-30: C-6 Q No Anthropic credential, but both `OPENAI_API_KEY` and `OPENROUTER_API_KEY`
  are set: which does the runner use? → A OpenRouter, because detection selects it. This is a
  behaviour change: before this change the runner used OpenAI there. Pinned by a test (FR-012).
- 2026-11-30: C-7 Q Which OpenRouter base URLs may receive the key? → A `https:` on
  `openrouter.ai`, or `http:`/`https:` on `127.0.0.1`, `[::1]` or `localhost`, with no URL
  credentials (review follow-up, 2026-11-30). Anything else falls back to the default with a
  notice (FR-011).

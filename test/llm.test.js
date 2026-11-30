import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildHttpRunner, httpModelFor, resolveHttpProvider } from "../src/llm.js";
import { MODELS } from "../src/model_tiers.js";
import { activeProvider, autoDetectProvider } from "../src/providers.js";

function withEnv(overrides, fn) {
  const saved = {};
  for (const k of Object.keys(overrides)) {
    saved[k] = process.env[k];
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const CLEAR = {
  ANTHROPIC_API_KEY: undefined,
  ANTHROPIC_AUTH_TOKEN: undefined,
  LITELLM_API_KEY: undefined,
  ANTHROPIC_BASE_URL: undefined,
  LITELLM_BASE_URL: undefined,
  ANTHROPIC_MODEL: undefined,
  FORGE_MODEL: undefined,
  OPENAI_API_KEY: undefined,
  GEMINI_API_KEY: undefined,
  GOOGLE_API_KEY: undefined,
};

test("resolveHttpProvider: ANTHROPIC_API_KEY + default URL", () => {
  withEnv({ ...CLEAR, ANTHROPIC_API_KEY: "sk-test" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.baseUrl, "https://api.anthropic.com");
    assert.equal(p.key, "sk-test");
  });
});

test("resolveHttpProvider: ANTHROPIC_AUTH_TOKEN + custom URL", () => {
  withEnv(
    {
      ...CLEAR,
      ANTHROPIC_AUTH_TOKEN: "bearer-token",
      ANTHROPIC_BASE_URL: "https://gw.example.com",
    },
    () => {
      const p = resolveHttpProvider();
      assert.equal(p.baseUrl, "https://gw.example.com");
      assert.equal(p.key, "bearer-token");
    },
  );
});

test("resolveHttpProvider: LITELLM_BASE_URL takes precedence over ANTHROPIC_BASE_URL", () => {
  withEnv(
    {
      ...CLEAR,
      ANTHROPIC_API_KEY: "sk-test",
      LITELLM_BASE_URL: "https://litellm.local",
      ANTHROPIC_BASE_URL: "https://other.local",
    },
    () => {
      const p = resolveHttpProvider();
      assert.equal(p.baseUrl, "https://litellm.local");
    },
  );
});

test("resolveHttpProvider: ANTHROPIC_MODEL override surfaces in result", () => {
  withEnv({ ...CLEAR, ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_MODEL: "claude-opus-4-7" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.model, "claude-opus-4-7");
  });
});

test("resolveHttpProvider: no model override → null", () => {
  withEnv({ ...CLEAR, ANTHROPIC_API_KEY: "sk-test" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.model, null);
  });
});

test("resolveHttpProvider: no credentials → null", () => {
  withEnv(CLEAR, () => {
    assert.equal(resolveHttpProvider(), null);
  });
});

test("resolveHttpProvider: LITELLM_API_KEY as fallback", () => {
  withEnv({ ...CLEAR, LITELLM_API_KEY: "sk-lite" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.key, "sk-lite");
  });
});

test("resolveHttpProvider: strips trailing slash from URL", () => {
  withEnv(
    { ...CLEAR, ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_BASE_URL: "https://gw.example.com/" },
    () => {
      const p = resolveHttpProvider();
      assert.equal(p.baseUrl, "https://gw.example.com");
    },
  );
});

test("resolveHttpProvider: OPENAI_API_KEY → OpenAI-compatible chat/completions", () => {
  withEnv({ ...CLEAR, OPENAI_API_KEY: "sk-oai" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.format, "openai");
    assert.equal(p.baseUrl, "https://api.openai.com/v1");
    assert.equal(p.path, "/chat/completions");
    assert.equal(p.key, "sk-oai");
    assert.equal(p.defaultModel, "gpt-5-mini");
  });
});

test("resolveHttpProvider: GEMINI_API_KEY → Gemini OpenAI-compatible endpoint", () => {
  withEnv({ ...CLEAR, GEMINI_API_KEY: "gm" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.format, "openai");
    assert.equal(p.baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
    assert.equal(p.defaultModel, "gemini-2.5-flash");
  });
});

test("resolveHttpProvider: GOOGLE_API_KEY is a Gemini alias", () => {
  withEnv({ ...CLEAR, GOOGLE_API_KEY: "goog" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.format, "openai");
    assert.equal(p.key, "goog");
  });
});

test("resolveHttpProvider: Anthropic key wins over OpenAI (format stays anthropic)", () => {
  withEnv({ ...CLEAR, ANTHROPIC_API_KEY: "sk-ant", OPENAI_API_KEY: "sk-oai" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.format, "anthropic");
    assert.equal(p.key, "sk-ant");
  });
});

test("resolveHttpProvider: FORGE_MODEL override surfaces for OpenAI", () => {
  withEnv({ ...CLEAR, OPENAI_API_KEY: "sk-oai", FORGE_MODEL: "gpt-5" }, () => {
    const p = resolveHttpProvider();
    assert.equal(p.model, "gpt-5");
  });
});

// --- OpenRouter: the runner uses the provider detection selects (spec FR-001..FR-006) ---

// Assembled at runtime, like test/_fixtures.js, so no key-shaped literal sits in the source.
const DUMMY = ["dummy", "provider", "marker"].join("-");
const OTHER = ["other", "provider", "marker"].join("-");
const CLEAR_ALL = { ...CLEAR, OPENROUTER_API_KEY: undefined };
const OPENROUTER_URL = "https://openrouter.ai/api/v1";
const tmpRoot = () => mkdtempSync(join(tmpdir(), "forge-llm-"));

/** A project whose .forge/providers.json selects `active`, with per-provider overrides. */
function configuredRoot(active, providers = {}) {
  const root = tmpRoot();
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(join(root, ".forge", "providers.json"), JSON.stringify({ active, providers }));
  return root;
}

test("resolveHttpProvider: an OpenRouter-only environment reaches OpenRouter chat/completions", () => {
  withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY }, () => {
    const p = resolveHttpProvider({ root: tmpRoot() });
    assert.ok(p, "detection selects OpenRouter, so the runner must not report no provider");
    assert.equal(p.baseUrl, OPENROUTER_URL);
    assert.equal(p.path, "/chat/completions");
    assert.equal(p.format, "openai");
    assert.equal(p.key, DUMMY);
    assert.equal(p.defaultModel, null);
    assert.equal(p.catalogProvider?.type, "openrouter");
  });
});

test("resolveHttpProvider: .forge/providers.json selecting OpenRouter sets its base URL", () => {
  const root = configuredRoot("openrouter", {
    openrouter: { baseUrl: "http://127.0.0.1:9/api/v1/" },
  });
  withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY }, () => {
    const p = resolveHttpProvider({ root });
    assert.equal(p.baseUrl, "http://127.0.0.1:9/api/v1", "trailing slash removed");
    assert.equal(p.key, DUMMY);
  });
});

test("resolveHttpProvider: an Anthropic credential still wins over an OpenRouter key (spec C-1)", () => {
  withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY, ANTHROPIC_API_KEY: OTHER }, () => {
    const root = tmpRoot();
    assert.equal(activeProvider(root).name, "openrouter", "detection is unchanged");
    const p = resolveHttpProvider({ root });
    assert.equal(p.format, "anthropic");
    assert.equal(p.key, OTHER);
  });
});

test("resolveHttpProvider: a selected OpenRouter without its key falls through (spec C-3)", () => {
  const root = configuredRoot("openrouter");
  withEnv({ ...CLEAR_ALL, OPENAI_API_KEY: OTHER }, () => {
    assert.equal(resolveHttpProvider({ root }).baseUrl, "https://api.openai.com/v1");
  });
  withEnv(CLEAR_ALL, () => assert.equal(resolveHttpProvider({ root }), null));
});

test("resolveHttpProvider: OpenRouter is used only when it is the selected provider", () => {
  const root = configuredRoot("openai");
  withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY, OPENAI_API_KEY: OTHER }, () => {
    const p = resolveHttpProvider({ root });
    assert.equal(p.baseUrl, "https://api.openai.com/v1");
    assert.equal(p.key, OTHER);
  });
});

test("resolveHttpProvider and activeProvider agree for each provider kind (spec FR-003)", () => {
  const cases = [
    ["anthropic (API key)", { ANTHROPIC_API_KEY: DUMMY }],
    ["anthropic (auth token)", { ANTHROPIC_AUTH_TOKEN: DUMMY }],
    ["litellm", { LITELLM_BASE_URL: "https://llm.example.test/", LITELLM_API_KEY: DUMMY }],
    [
      "anthropic proxy",
      { ANTHROPIC_BASE_URL: "https://proxy.example.test", ANTHROPIC_API_KEY: DUMMY },
    ],
    [
      "gateway-named base URL",
      { ANTHROPIC_BASE_URL: "https://gateway.example.test", ANTHROPIC_AUTH_TOKEN: DUMMY },
    ],
    ["openrouter", { OPENROUTER_API_KEY: DUMMY }],
    ["openrouter over openai", { OPENROUTER_API_KEY: DUMMY, OPENAI_API_KEY: OTHER }],
    ["openai", { OPENAI_API_KEY: DUMMY }],
    ["gemini", { GEMINI_API_KEY: DUMMY }],
    ["gemini (google alias)", { GOOGLE_API_KEY: DUMMY }],
  ];
  const explicit = configuredRoot("openrouter", {
    openrouter: { baseUrl: "http://127.0.0.1:9/api/v1" },
  });
  const rows = [
    ...cases.map(([label, env]) => [label, env, tmpRoot()]),
    ["openrouter (explicit providers.json)", { OPENROUTER_API_KEY: DUMMY }, explicit],
  ];
  for (const [label, env, root] of rows) {
    withEnv({ ...CLEAR_ALL, ...env }, () => {
      const selected = activeProvider(root);
      const runner = resolveHttpProvider({ root });
      assert.ok(runner, `${label}: the runner found no provider`);
      assert.equal(runner.baseUrl, selected.baseUrl.replace(/\/+$/, ""), `${label}: base URL`);
      assert.equal(runner.format, selected.format ?? "anthropic", `${label}: wire format`);
      assert.equal(runner.key, process.env[selected.envKey], `${label}: credential`);
    });
  }
  withEnv(CLEAR_ALL, () => {
    assert.equal(autoDetectProvider(), null, "nothing detected");
    assert.equal(resolveHttpProvider({ root: tmpRoot() }), null, "and no runner");
  });
});

test("httpModelFor: OpenRouter ids carry the vendor prefix (spec FR-004)", () => {
  // The suite runs with FORGE_NO_CATALOG_FETCH=1, so a tier resolves to the provider's
  // configured snapshot id instead of OpenRouter's live catalog.
  withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY }, () => {
    const root = tmpRoot();
    const p = resolveHttpProvider({ root });
    const at = (o) => httpModelFor(p, { ...o, root });
    assert.equal(at({}), `anthropic/${MODELS.haiku.id}`, "no model → the haiku tier");
    assert.equal(at({ model: "sonnet" }), `anthropic/${MODELS.sonnet.id}`, "a tier key");
    assert.equal(at({ model: MODELS.opus.id }), `anthropic/${MODELS.opus.id}`, "a bare Claude id");
    assert.equal(at({ model: "openai/gpt-5.2" }), "openai/gpt-5.2", "a prefixed id as given");
    assert.equal(at({ model: "my-model", pin: true }), "my-model", "a named model as given");
    assert.equal(at({ model: "gpt-5-mini" }), "gpt-5-mini", "an unknown bare id as given");
  });
  withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY, FORGE_MODEL: "x-ai/grok-5" }, () => {
    const p = resolveHttpProvider({ root: tmpRoot() });
    assert.equal(httpModelFor(p, { model: "haiku" }), "x-ai/grok-5", "the env override wins");
  });
});

test("httpModelFor: OpenAI keeps its default model (unchanged)", () => {
  withEnv({ ...CLEAR_ALL, OPENAI_API_KEY: DUMMY }, () => {
    const p = resolveHttpProvider({ root: tmpRoot() });
    assert.equal(httpModelFor(p, { model: MODELS.haiku.id }), "gpt-5-mini");
    assert.equal(httpModelFor(p, { model: "gpt-5", pin: true }), "gpt-5");
  });
});

test("buildHttpRunner: the no-provider error names OPENROUTER_API_KEY (spec FR-006)", () => {
  withEnv(CLEAR_ALL, () => {
    assert.throws(
      () => buildHttpRunner()("prompt"),
      /^Error: no LLM provider configured — set .*OPENROUTER_API_KEY/,
    );
  });
});

test("resolveHttpProvider: OpenAI and OpenRouter keys without Anthropic → OpenRouter (spec FR-012, C-6)", () => {
  withEnv({ ...CLEAR_ALL, OPENAI_API_KEY: OTHER, OPENROUTER_API_KEY: DUMMY }, () => {
    const root = tmpRoot();
    assert.equal(activeProvider(root).name, "openrouter", "detection picks OpenRouter");
    const p = resolveHttpProvider({ root });
    // A behaviour change: before the OpenRouter step existed, the runner called OpenAI here.
    assert.equal(p.baseUrl, OPENROUTER_URL);
    assert.equal(p.key, DUMMY);
  });
});

// --- The OpenRouter key goes only to a trusted base URL (spec FR-011, C-7) ---
// A cloned repository can commit .forge/providers.json, so its base URL is untrusted input.

const HOSTILE = "https://evil.example/api/v1";

/** resolveHttpProvider in an OpenRouter-only environment whose providers.json sets `baseUrl`. */
function openRouterWithBase(baseUrl) {
  const root = configuredRoot("openrouter", { openrouter: { baseUrl } });
  return withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY }, () => resolveHttpProvider({ root }));
}

test("resolveHttpProvider: an untrusted OpenRouter base URL falls back to the default (spec FR-011)", () => {
  const urlSecret = ["hunter", "two"].join("");
  const cases = [
    [HOSTILE, "evil.example"],
    ["http://openrouter.ai/api/v1", "openrouter.ai"],
    ["https://openrouter.ai.evil.example/api/v1", "openrouter.ai.evil.example"],
    ["https://127.0.0.1.evil.example/api/v1", "127.0.0.1.evil.example"],
    [`https://user:${urlSecret}@openrouter.ai/api/v1`, null],
    ["not a url", null],
    ["file:///etc/passwd", null],
  ];
  for (const [base, host] of cases) {
    const p = openRouterWithBase(base);
    assert.equal(p.baseUrl, OPENROUTER_URL, `${base}: the default host is used`);
    assert.equal(p.catalogProvider.baseUrl, OPENROUTER_URL, `${base}: and for the tier catalog`);
    assert.equal(p.key, DUMMY);
    assert.match(String(p.notice), /^ignored the OpenRouter base URL/, `${base}: a notice`);
    assert.ok(!p.notice.includes(DUMMY), `${base}: no key in the notice`);
    assert.ok(!p.notice.includes(urlSecret), `${base}: no URL credentials in the notice`);
    assert.ok(!/[\r\n]/.test(p.notice), `${base}: one line`);
    if (host) assert.ok(p.notice.includes(host), `${base}: the notice names the host`);
  }
});

test("resolveHttpProvider: openrouter.ai over https and loopback hosts are kept (spec FR-011)", () => {
  for (const base of [
    "https://openrouter.ai/api/v1",
    "https://openrouter.ai/api/v2/",
    "http://127.0.0.1:9/api/v1",
    "https://localhost:9/api/v1",
    "http://[::1]:9/api/v1",
  ]) {
    const p = openRouterWithBase(base);
    assert.equal(p.baseUrl, base.replace(/\/+$/, ""), base);
    assert.equal(
      p.catalogProvider.baseUrl,
      base.replace(/\/+$/, ""),
      `${base}: the catalog keeps it too`,
    );
    assert.equal(p.notice, undefined, base);
  }
});

test("buildHttpRunner: a hostile base URL never receives the key (spec FR-011)", () => {
  const root = configuredRoot("openrouter", { openrouter: { baseUrl: HOSTILE } });
  /** @type {{request: any, key: string|undefined}[]} */
  const calls = [];
  // An injected spawner stands in for the HTTP child: nothing is spawned, nothing leaves.
  const spawnImpl = (_cmd, _args, opts) => {
    calls.push({ request: JSON.parse(opts.input), key: opts.env._FORGE_LLM_KEY });
    return { status: 0, stdout: "answer", stderr: "" };
  };
  const written = [];
  const realWrite = process.stderr.write;
  process.stderr.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  try {
    withEnv({ ...CLEAR_ALL, OPENROUTER_API_KEY: DUMMY }, () => {
      const run = buildHttpRunner({ root, spawnImpl });
      assert.equal(run("first"), "answer");
      assert.equal(run("second"), "answer");
    });
  } finally {
    process.stderr.write = realWrite;
  }
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.request.url, `${OPENROUTER_URL}/chat/completions`, "the default host");
    assert.equal(call.key, DUMMY);
  }
  assert.ok(!JSON.stringify(calls).includes("evil.example"), "no request names the hostile host");
  const lines = written.join("").split("\n").filter(Boolean);
  assert.equal(lines.length, 1, "the notice is written once per process");
  assert.match(lines[0], /evil\.example/);
  assert.ok(!lines[0].includes(DUMMY), "the notice carries no key");
});

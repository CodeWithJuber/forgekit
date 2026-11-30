// forge llm — direct HTTP LLM call. Follows the embed.js child-process-fetch pattern:
// synchronous shell-out to a spawned node child so this module stays synchronous like
// every other forge faculty. The auth token travels via the child's env (_FORGE_LLM_KEY)
// — never in argv, never logged.
//
// Two wire formats are supported so a native key from any major vendor works with zero
// config: the Anthropic Messages API (default), and the OpenAI-compatible chat/completions
// API that OpenAI, Google Gemini, OpenRouter, and LiteLLM all expose.
import { spawnSync } from "node:child_process";
import { MODELS, resolveTierModel, tierOfModel } from "./model_tiers.js";
import { activeProvider } from "./providers.js";

// Anthropic Messages API — POST {baseUrl}/v1/messages, x-api-key / bearer auth.
const HTTP_CHILD_ANTHROPIC = `let raw="";process.stdin.on("data",(d)=>{raw+=d;});process.stdin.on("end",async()=>{try{const{url,model,prompt,maxTokens}=JSON.parse(raw);const key=process.env._FORGE_LLM_KEY||"";const headers={"content-type":"application/json","anthropic-version":"2023-06-01"};if(key.startsWith("Bearer "))headers.authorization=key;else if(key)headers["x-api-key"]=key;const body=JSON.stringify({model,max_tokens:maxTokens||1024,messages:[{role:"user",content:prompt}]});const res=await fetch(url,{method:"POST",headers,body});if(!res.ok){process.stderr.write("llm: http "+res.status);process.exit(1);}const data=await res.json();const text=(data.content||[]).filter(b=>b.type==="text").map(b=>b.text).join("");process.stdout.write(text);}catch(e){process.stderr.write("llm: "+(e.message||e));process.exit(1);}});`;

// OpenAI-compatible chat/completions — POST {baseUrl}/chat/completions, bearer auth.
const HTTP_CHILD_OPENAI = `let raw="";process.stdin.on("data",(d)=>{raw+=d;});process.stdin.on("end",async()=>{try{const{url,model,prompt,maxTokens}=JSON.parse(raw);const key=process.env._FORGE_LLM_KEY||"";const headers={"content-type":"application/json"};if(key)headers.authorization=key.startsWith("Bearer ")?key:"Bearer "+key;const body=JSON.stringify({model,max_tokens:maxTokens||1024,messages:[{role:"user",content:prompt}]});const res=await fetch(url,{method:"POST",headers,body});if(!res.ok){process.stderr.write("llm: http "+res.status);process.exit(1);}const data=await res.json();const c=data.choices&&data.choices[0]&&data.choices[0].message&&data.choices[0].message.content;const text=Array.isArray(c)?c.map(p=>typeof p==="string"?p:p.text||"").join(""):(c||"");process.stdout.write(text);}catch(e){process.stderr.write("llm: "+(e.message||e));process.exit(1);}});`;

// Anthropic Messages API with the server-side advisor tool (beta): the executor model may
// consult a stronger advisor mid-answer. A `pause_turn` stop means an advisor call is still
// pending; the turn resumes by sending the same conversation back with the tool still defined.
// A 400 on the first request (an advisor/executor pair the API refuses, or no beta access)
// exits 3, and the caller retries without the advisor. Prints {text, advisorCalls} as JSON.
const HTTP_CHILD_ANTHROPIC_ADVISOR = `let raw="";process.stdin.on("data",(d)=>{raw+=d;});process.stdin.on("end",async()=>{try{
const{url,model,prompt,limit,advisor,beta,version}=JSON.parse(raw);
const key=process.env._FORGE_LLM_KEY||"";
const headers=new Headers({"content-type":"application/json","anthropic-version":version,"anthropic-beta":beta});
if(key)headers.set(key.startsWith("Bearer ")?"authorization":"x-api-key",key);
const tools=[{type:"advisor_20260301",name:"advisor",model:advisor,max_uses:2}];
const messages=[{role:"user",content:prompt}];
let text="";let advisorCalls=0;
for(let turn=0;turn<4;turn++){
const res=await fetch(url,{method:"POST",headers,body:JSON.stringify({model,max_tokens:limit||1024,tools,messages})});
if(res.status===400&&turn===0){process.stderr.write("llm: advisor refused (http 400)");process.exit(3);}
if(!res.ok){process.stderr.write("llm: http "+res.status);process.exit(1);}
const data=await res.json();const content=data.content||[];
advisorCalls+=content.filter((b)=>b.type==="advisor_tool_result").length;
text+=content.filter((b)=>b.type==="text").map((b)=>b.text).join("");
if(data.stop_reason!=="pause_turn")break;
messages.push({role:"assistant",content});
}
process.stdout.write(JSON.stringify({text,advisorCalls}));
}catch(e){process.stderr.write("llm: "+(e.message||e));process.exit(1);}});`;

/** The advisor tool's beta header and the API version its documentation uses. */
export const ADVISOR_BETA = "advisor-tool-2026-03-01";
const ADVISOR_API_VERSION = "2026-10-21";

const GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai";

const OPENROUTER_URL = "https://openrouter.ai/api/v1";
// Loopback hosts a configured OpenRouter base URL may name over http or https (a local stub or
// proxy). URL.hostname spells IPv6 with brackets.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * The OpenRouter base URL the runner may send the key to. A configured base URL can come from a
 * cloned repository's providers.json, so it is honoured only when it is https on openrouter.ai,
 * or http/https on a loopback host, and carries no URL credentials. Anything else falls back to
 * the default, with a one-line notice naming the host only (never the key or URL credentials).
 * @param {unknown} configured
 * @returns {{baseUrl: string, notice?: string}}
 */
function trustedOpenRouterBase(configured) {
  const raw = String(configured ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!raw || raw === OPENROUTER_URL) return { baseUrl: OPENROUTER_URL };
  const ignore = (/** @type {string} */ why) => ({
    baseUrl: OPENROUTER_URL,
    notice: `ignored the OpenRouter base URL in the project's providers.json (${why}); the key goes to ${OPENROUTER_URL} instead`,
  });
  let url;
  try {
    url = new URL(raw);
  } catch {
    return ignore("it is not a URL");
  }
  if (url.username || url.password) return ignore("it carries credentials");
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && host === "openrouter.ai") return { baseUrl: raw };
  if ((url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(host))
    return { baseUrl: raw };
  return ignore(
    `${url.protocol.replace(/:$/, "")} on ${host || "no host"} is neither https on openrouter.ai nor a loopback host`,
  );
}

// Each notice is written once per process, not once per call.
const _noticed = new Set();

/**
 * Resolve base URL, auth key, wire format, and model override from environment.
 * Anthropic credentials win when present (forge is Claude-native). Next, OpenRouter when it is
 * the provider `activeProvider(root)` selects (explicit `.forge/providers.json`, or detection
 * from OPENROUTER_API_KEY) and its key is set: OpenRouter's OpenAI-compatible chat/completions
 * at the provider's base URL, bearer auth, vendor-prefixed model ids
 * (https://openrouter.ai/docs/api/reference/overview, read 2026-11-30). OpenAI and Gemini are
 * the zero-config fallback when they are the only key set. Returns null if no auth is available.
 * `catalogProvider` (OpenRouter only) is the selected provider entry a tier resolves against,
 * with the same trusted base URL. `notice` (OpenRouter only) says why a configured base URL was
 * ignored (see trustedOpenRouterBase).
 * @param {{root?: string}} [opts] the project whose `.forge/providers.json` is read
 * @returns {{baseUrl:string, key:string, model:string|null, format:"anthropic"|"openai", path:string, defaultModel:string|null, catalogProvider?: any, notice?: string}|null}
 */
export function resolveHttpProvider({ root = process.cwd() } = {}) {
  const modelOverride =
    process.env.ANTHROPIC_MODEL?.trim() || process.env.FORGE_MODEL?.trim() || null;

  const anthropicKey =
    process.env.ANTHROPIC_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN ||
    process.env.LITELLM_API_KEY ||
    "";
  if (anthropicKey) {
    const baseUrl = (
      process.env.LITELLM_BASE_URL ||
      process.env.ANTHROPIC_BASE_URL ||
      "https://api.anthropic.com"
    ).replace(/\/+$/, "");
    return {
      baseUrl,
      key: anthropicKey,
      model: modelOverride,
      format: "anthropic",
      path: "/v1/messages",
      defaultModel: null,
    };
  }

  // Asked only when no Anthropic credential is set, so the common path reads no config file.
  const selected = activeProvider(root);
  const openRouterKey =
    selected?.type === "openrouter" && selected.envKey ? process.env[selected.envKey] || "" : "";
  if (openRouterKey) {
    const { baseUrl, notice } = trustedOpenRouterBase(selected.baseUrl);
    return {
      baseUrl,
      key: openRouterKey,
      model: modelOverride,
      format: "openai",
      path: "/chat/completions",
      defaultModel: null,
      catalogProvider: { ...selected, baseUrl },
      ...(notice ? { notice } : {}),
    };
  }

  if (process.env.OPENAI_API_KEY) {
    return {
      baseUrl: "https://api.openai.com/v1",
      key: process.env.OPENAI_API_KEY,
      model: modelOverride,
      format: "openai",
      path: "/chat/completions",
      defaultModel: "gpt-5-mini",
    };
  }

  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (geminiKey) {
    return {
      baseUrl: GEMINI_OPENAI_URL,
      key: geminiKey,
      model: modelOverride,
      format: "openai",
      path: "/chat/completions",
      defaultModel: "gemini-2.5-flash",
    };
  }

  return null;
}

/**
 * The model a call to `provider` uses: a pinned model, else the env override, else the
 * provider's default (OpenAI and Gemini, where a Claude tier id would not exist), else `model`.
 * Null means "resolve the haiku tier".
 * On OpenRouter (`catalogProvider` set) an id must carry its vendor prefix, so a tier key or a
 * bare id of a known family resolves that tier against OpenRouter (no model at all: the haiku
 * tier) — its live catalog, else the provider's configured snapshot id. A pinned or overridden
 * model, an id that already has a prefix, or a bare id of no known family is sent as given.
 * @param {{model: string|null, defaultModel: string|null, catalogProvider?: any}} provider
 * @param {{model?: string, pin?: boolean, root?: string}} [o]
 */
export function httpModelFor(provider, { model, pin, root = process.cwd() } = {}) {
  const named = (pin && model) || provider.model || provider.defaultModel || model || null;
  const via = provider.catalogProvider;
  if (!via || (pin && model) || provider.model || named?.includes("/")) return named;
  const tier = !named ? "haiku" : MODELS[named] ? named : tierOfModel(named);
  if (!tier) return named;
  return resolveTierModel(tier, { root, provider: via })?.id ?? named;
}

/**
 * Build an HTTP-based LLM runner. Same contract as adjudicate.buildRunner:
 * returns (prompt) => string. Selects the Anthropic or OpenAI-compatible wire format
 * from the resolved provider. With no `model`, the haiku tier is resolved at call time (live
 * catalog, else the shipped snapshot) — there is no model id pinned here.
 * With `advisor` (a model id) and an Anthropic provider, the call carries the advisor tool;
 * a refused pair falls back to a plain call, so the contract stays `(prompt) => string`.
 * `pin` makes `model` win over the env override and the provider default: callers set it when
 * a person named the model, since a tier id is Anthropic-only but a named model is meant as is.
 * `root` is the project whose providers.json is read; `spawnImpl` is a test seam standing in for
 * node's spawnSync (the HTTP child), so a test can see each request without any network.
 * @param {{model?: string, timeoutMs?: number, advisor?: string, maxTokens?: number, pin?: boolean,
 *   root?: string, spawnImpl?: typeof spawnSync}} [opts]
 */
export function buildHttpRunner({
  model,
  timeoutMs = 20000,
  advisor,
  maxTokens = 1024,
  pin,
  root = process.cwd(),
  spawnImpl = spawnSync,
} = {}) {
  return (prompt) => {
    if (advisor) return callWithAdvisor(prompt, { model, timeoutMs, advisor }).text;
    const provider = resolveHttpProvider({ root });
    if (!provider)
      throw new Error(
        "no LLM provider configured — set ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, OPENROUTER_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY",
      );
    if (provider.notice && !_noticed.has(provider.notice)) {
      _noticed.add(provider.notice);
      process.stderr.write(`${provider.notice}\n`);
    }
    const child = provider.format === "openai" ? HTTP_CHILD_OPENAI : HTTP_CHILD_ANTHROPIC;
    const chosenModel =
      httpModelFor(provider, { model, pin, root }) || resolveTierModel("haiku", { root })?.id;
    const input = JSON.stringify({
      url: `${provider.baseUrl}${provider.path}`,
      model: chosenModel,
      prompt,
      maxTokens,
    });
    const r = spawnImpl(process.execPath, ["-e", child], {
      input,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, _FORGE_LLM_KEY: provider.key },
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (r.error || r.status !== 0 || !r.stdout) {
      throw new Error(r.stderr?.trim() || r.error?.message || "llm call failed");
    }
    return r.stdout;
  };
}

/**
 * One Anthropic Messages call with the advisor tool. Returns the executor's text, how many
 * advisor results came back, and whether the API refused the pair so a plain call answered.
 * Throws when no Anthropic-format provider is configured (the advisor is an Anthropic tool).
 * @param {string} prompt
 * @param {{model?: string, timeoutMs?: number, advisor: string}} opts
 * @returns {{text: string, advisorCalls: number, fellBack: boolean, model: string}}
 */
export function callWithAdvisor(prompt, { model, timeoutMs = 60000, advisor }) {
  const provider = resolveHttpProvider();
  if (provider?.format !== "anthropic")
    throw new Error(
      "the advisor tool needs the Anthropic Messages API — set ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN)",
    );
  const chosenModel =
    provider.model || model || resolveTierModel("haiku", { root: process.cwd() })?.id;
  const input = JSON.stringify({
    url: `${provider.baseUrl}${provider.path}`,
    model: chosenModel,
    prompt,
    limit: 1024,
    advisor,
    beta: ADVISOR_BETA,
    version: ADVISOR_API_VERSION,
  });
  const r = spawnSync(process.execPath, ["-e", HTTP_CHILD_ANTHROPIC_ADVISOR], {
    input,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, _FORGE_LLM_KEY: provider.key },
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (r.status === 3) {
    const text = buildHttpRunner({ model: chosenModel, timeoutMs })(prompt);
    return { text, advisorCalls: 0, fellBack: true, model: chosenModel };
  }
  if (r.error || r.status !== 0 || !r.stdout)
    throw new Error(r.stderr?.trim() || r.error?.message || "llm call failed");
  const out = JSON.parse(r.stdout);
  return {
    text: String(out.text ?? ""),
    advisorCalls: Number(out.advisorCalls) || 0,
    fellBack: false,
    model: chosenModel,
  };
}

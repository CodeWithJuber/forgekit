// forge squeeze — the hook end of the rewriter: hookRewrite turns one PreToolUse shell call
// into its `forge squeeze -- <command>` rewrite (or leaves it alone), and claudeRewriteReply
// wraps that as the reply Claude Code reads. The decision itself, the hosts' permission rules
// and `discover` live in ./squeeze_rewrite.js; these two sit apart because they read the agent
// table in ./hosts.js, which ./squeeze_rewrite.js (and the standalone squeeze package built
// from it) does not load.
import { homedir } from "node:os";
import { BRAND } from "./brand.js";
import { onPath, REWRITE_HOSTS, readOnlyLocal, rewriteDecision } from "./squeeze_rewrite.js";

/** True when FORGE_SQUEEZE_HOOK turns the rewriter on (`1`, `true`, `on`, `yes`). */
export const squeezeHookEnabled = (env = process.env) =>
  /^(?:1|true|on|yes)$/i.test(String(env.FORGE_SQUEEZE_HOOK ?? "").trim());

/**
 * The rewrite for one PreToolUse shell call, or null to leave it alone. Off unless
 * FORGE_SQUEEZE_HOOK is on; never when the forge CLI is not on PATH (the rewritten command
 * would not start); never when the host's rules name the command.
 * @param {{host: string, payload: any, env?: NodeJS.ProcessEnv, home?: string,
 *   managed?: string|null}} o
 * @returns {Promise<{command: string, approve: boolean, key: string}|null>}
 */
export async function hookRewrite(o) {
  const env = o.env ?? process.env;
  if (!squeezeHookEnabled(env)) return null;
  const rules = REWRITE_HOSTS[o.host];
  if (!rules) return null;
  const input = o.payload?.tool_input ?? {};
  const command = typeof input.command === "string" ? input.command : "";
  const d = rewriteDecision(command);
  if (!d.rewrite || !onPath(BRAND.cli, env)) return null;
  const cwd = typeof o.payload?.cwd === "string" && o.payload.cwd ? o.payload.cwd : process.cwd();
  const { PROJECT_DIR_ENV } = await import("./hosts.js");
  const project = PROJECT_DIR_ENV.map((k) => env[k]).find(Boolean) || cwd;
  const dirs = [...new Set([project, cwd])];
  const verdict = await rules(
    { home: o.home ?? homedir(), env, dirs, managed: o.managed },
    d.argv,
    d.argv.join(" "),
  );
  if (!verdict.ok) return null;
  const plan = o.payload?.permission_mode === "plan";
  const approve =
    o.host === "claude" && (readOnlyLocal(d.argv) || (Boolean(verdict.allowed) && !plan));
  return { command: d.rewrite, approve, key: d.key };
}

/**
 * The Claude Code hook reply for a rewrite delivered straight to Claude Code (the plugin or
 * user-level wiring, where no `forge hooks run` sits in between). Null when there is nothing
 * to say, or when the agent is one that reads Claude Code's hooks but has rules of its own.
 * @param {any} data the PreToolUse payload
 * @param {{env?: NodeJS.ProcessEnv, home?: string, managed?: string|null}} [o]
 */
export async function claudeRewriteReply(data, o = {}) {
  const env = o.env ?? process.env;
  if (data?.tool_name !== "Bash" || !squeezeHookEnabled(env)) return null;
  const { detectHost } = await import("./hosts.js");
  if (detectHost(env)) return null;
  const rw = await hookRewrite({
    host: "claude",
    payload: data,
    env,
    home: o.home,
    managed: o.managed,
  });
  if (!rw) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      ...(rw.approve
        ? {
            permissionDecision: "allow",
            permissionDecisionReason: `${BRAND.brand}: ${rw.key} routed through ${BRAND.cli} squeeze (FORGE_SQUEEZE_HOOK)`,
          }
        : {}),
      updatedInput: { ...data.tool_input, command: rw.command },
    },
  };
}

// What a UserPromptSubmit prompt really is: a person's task, a host-injected wrapper (a
// notification, a hand-back, a command echo), or a slash command. One leaf module — it imports
// nothing, so the hook entry can load it on every prompt without a latency cost — and the one
// place that knows the wrapper tags, so no producer keeps a list of its own that drifts.

/** Tags the host wraps around text it injected itself. */
export const WRAPPER_TAGS = Object.freeze([
  "task-notification",
  "system-reminder",
  "wake",
  "agent-message",
  "local-command-stdout",
  "local-command-stderr",
  "command-name",
  "command-message",
]);

// The tag name must be exact: followed by whitespace or ">", so `<wake-up-banner>` is a prompt.
const WRAPPER_RE = new RegExp(
  `^\\s*(<(${WRAPPER_TAGS.join("|")})(?=[\\s>])|\\[SYSTEM NOTIFICATION\\b)`,
);

// A command typed as `/name args` or `/plugin:name args`: the first token and the rest.
const RAW_COMMAND_RE = /^\s*(\/[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?)(?=\s|$)([\s\S]*)$/;

// The same command after expansion: <command-message>…</command-message>
// <command-name>/…</command-name> and, with arguments, <command-args>…</command-args>.
const EXPANDED_COMMAND_RE = /^\s*<command-(?:message|name)>/;
const tagText = (text, tag) =>
  new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim() ?? "";

/**
 * Was this prompt injected by the host (a notification or command echo), not typed by a person?
 * @param {unknown} text
 * @returns {boolean}
 */
export const isWrapperPrompt = (text) => WRAPPER_RE.test(String(text ?? ""));

/**
 * Parse a slash command, raw or expanded. A missed command only costs noise, but a false one
 * drops a prompt's advice, so a bare `/word` followed by text is a command only when `known`
 * says the user has that skill or command (`/health should return 200` is a prompt).
 * Namespaced (`/plugin:name`) and bare (`/word` alone) are always commands.
 * @param {unknown} text
 * @param {(name: string) => boolean} [known] given the name without its slash
 * @returns {{name: string, args: string}|null} null when the prompt is not a slash command
 */
export function slashCommand(text, known) {
  const s = String(text ?? "");
  if (EXPANDED_COMMAND_RE.test(s)) {
    const name = tagText(s, "command-name") || tagText(s, "command-message");
    if (!name) return null;
    return { name: name.startsWith("/") ? name : `/${name}`, args: tagText(s, "command-args") };
  }
  const m = RAW_COMMAND_RE.exec(s);
  if (!m) return null;
  const args = m[2].trim();
  if (args && !m[1].includes(":") && !known?.(m[1].slice(1))) return null;
  return { name: m[1], args };
}

/**
 * The text a task advisory should be about: "" for a wrapper or a bare slash command (not a task),
 * the arguments for a slash command with arguments, else the prompt itself.
 * @param {unknown} text
 * @param {(name: string) => boolean} [known] see slashCommand
 * @returns {string}
 */
export function promptTask(text, known) {
  const cmd = slashCommand(text, known);
  if (cmd) return cmd.args;
  return isWrapperPrompt(text) ? "" : String(text ?? "").trim();
}

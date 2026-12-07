// The normaliser behind commandHelp(): one command-registry entry in, the full help shape out.
// It imports nothing, so a package that ships a single command (with a registry of its own)
// reads its entry exactly as the full registry in src/commands.js does.
/**
 * @typedef {{flag: string, desc: string, for?: string[], values?: string[],
 *   int?: {min?: number, max?: number}, multiple?: boolean, requires?: string}} FlagEntry
 */

/**
 * @typedef {{summary:string, usage:string, flags:FlagEntry[], examples:string[], env:string[],
 *   exit:string[], strict:boolean, subcommands:string[], defaultSub:string|null}} CommandHelp
 */

/**
 * Normalized per-command help — always the full shape regardless of how the entry was
 * authored. A string entry yields its summary with empty usage/flags/examples/env.
 * @param {any} entry a registry value: a summary string or a rich object
 * @returns {CommandHelp|null} null for a missing entry
 */
export function helpOf(entry) {
  const e = entry;
  if (!e) return null;
  if (typeof e === "string")
    return {
      summary: e,
      usage: "",
      flags: [],
      examples: [],
      env: [],
      exit: [],
      strict: false,
      subcommands: [],
      defaultSub: null,
    };
  return {
    summary: e.summary ?? "",
    usage: e.usage ?? "",
    flags: Array.isArray(e.flags) ? e.flags : [],
    examples: Array.isArray(e.examples) ? e.examples : [],
    env: Array.isArray(e.env) ? e.env : [],
    // A strict command has every flag it reads listed above, so src/cli/args.js refuses any
    // other; `exit` documents its exit statuses; `subcommands` and `defaultSub` let a flag
    // name the forms it applies to (`for`).
    exit: Array.isArray(e.exit) ? e.exit : [],
    strict: e.strict === true,
    subcommands: Array.isArray(e.subcommands) ? e.subcommands : [],
    defaultSub: e.defaultSub ?? null,
  };
}

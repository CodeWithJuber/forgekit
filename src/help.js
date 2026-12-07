// forge help — per-command help rendering. cli.js advertises `forge <cmd> --help` in
// the top-level banner; this module makes that real. Help is rendered from the same
// COMMANDS table docs_check reconciles, via commandHelp() (which normalizes string and
// object entries), so a command's help can never drift from its documented existence.
import { BRAND } from "./brand.js";
import { renderCommandHelp } from "./cli/help_render.js";
import { COMMANDS, commandHelp } from "./commands.js";
import { movedPointer } from "./commands_moved.js";
import { suggest } from "./math.js";

/**
 * Print detailed help for one command: summary, usage, flags, examples, env. Falls back
 * to a "did you mean" suggestion for an unknown name. Returns an exit code (0 known,
 * 1 unknown) so the CLI can set process.exitCode.
 * @param {string} name
 * @param {Record<string, import("./commands_moved.js").MovedEntry>} [moved] moved-commands table; defaults to the real one.
 * @returns {number}
 */
export function printCommandHelp(name, moved) {
  const help = commandHelp(name);
  if (!help) {
    const pointer = movedPointer(name, moved);
    if (pointer) {
      process.stderr.write(`${pointer}\n`);
      return 1;
    }
    const near = suggest(name, Object.keys(COMMANDS));
    process.stderr.write(
      `Unknown command: ${name}${near ? ` — did you mean \`${BRAND.cli} ${near}\`?` : ""}\n` +
        `Run \`${BRAND.cli} --help\` to see all commands.\n`,
    );
    return 1;
  }
  console.log(renderCommandHelp(name, help));
  return 0;
}

// The text of one command's --help: summary, usage, flags, environment, exit status and
// examples. It imports only the brand and the formatter, so a package that ships a single
// command prints its help with the same code as the full CLI (src/help.js).
import { commandLine } from "../brand.js";
import { heading, paint } from "../fmt.js";

/**
 * The help text for a known command, without the final newline.
 * @param {string} name
 * @param {import("../command_help.js").CommandHelp} help the normalized entry (commandHelp)
 * @returns {string}
 */
export function renderCommandHelp(name, help) {
  const out = [];
  out.push(heading(commandLine(name)));
  if (help.summary) out.push(`  ${help.summary}`);
  out.push("");
  out.push(paint("Usage:", "dim"));
  out.push(`  ${help.usage || commandLine(name)}`);
  if (help.flags.length) {
    out.push("");
    out.push(paint("Flags:", "dim"));
    const w = Math.max(...help.flags.map((f) => f.flag.length));
    for (const f of help.flags) {
      const scope = f.for?.length ? `${f.for.join(", ")}: ` : "";
      const needs = f.requires ? ` (with ${f.requires})` : "";
      out.push(`  ${f.flag.padEnd(w)}  ${scope}${f.desc}${needs}`);
    }
  }
  if (help.env.length) {
    out.push("");
    out.push(paint("Environment:", "dim"));
    for (const e of help.env) out.push(`  ${e}`);
  }
  if (help.exit.length) {
    out.push("");
    out.push(paint("Exit status:", "dim"));
    for (const e of help.exit) out.push(`  ${e}`);
  }
  if (help.examples.length) {
    out.push("");
    out.push(paint("Examples:", "dim"));
    for (const ex of help.examples) out.push(`  ${ex}`);
  }
  return out.join("\n");
}

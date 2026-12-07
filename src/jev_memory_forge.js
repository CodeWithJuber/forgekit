// What forge adds to the Jev memory library and its `memory` command. The library
// (src/jev.js, src/jev_memory.js, src/jev_memory_tools.js) and the command's handler
// (src/cli/jev_memory.js) can ship on their own; these pieces need the rest of forge, so forge's
// dispatcher and MCP server pass them in:
//   - the working layer's assembler: the context assembler over the code atlas (`admit`, the
//     forge_memory_decide tool's working layer);
//   - the procedural layer (`skills`), whose learned skills status lists;
//   - the command that saves the decisions preference, named when decisions are off.
// Both domain modules load lazily, so importing this file costs nothing.
import { BRAND } from "./brand.js";

/**
 * The working layer's dry run: assemble the context block for `task` over the code atlas and
 * measure the memory admitted. @type {import("./jev_memory_tools.js").WorkingAssembler}
 */
export async function assembleWorking(root, task, { nowDay, llm, budget }) {
  const { assemble } = await import("./context.js");
  const { load: loadAtlas } = await import("./atlas.js");
  return assemble(root, task, {
    atlas: loadAtlas(root),
    nowDay,
    llm,
    measure: true,
    ...(budget ? { budget } : {}),
  });
}

/** The options forge's `memory` command passes to handleMemory. */
export const FORGE_MEMORY_OPTIONS = Object.freeze({
  assembleWorking,
  skills: true,
  enableHint: `\`${BRAND.cli} discover setup --decisions on\`, FORGE_LLM=1, or --llm`,
});

// Claude Code's /ship and /steward watches, and PR Steward, read .claude/skills/steward/SKILL.md
// as this repository's instructions for looking after a pull request. A watch pushes with git
// hooks turned off (`git -c core.hooksPath=/dev/null push`), so the commit gates never run on
// their own then; this file asks the watch to run them before each push. Forge owns only the
// block between its markers: a steward file without them is the team's own and is left alone.
// The file is rewritten only when its bytes change, because editing it ends a running watch.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "../brand.js";

export const STEWARD_TARGET = ".claude/skills/steward/SKILL.md";
const BEGIN = "<!-- forge:begin -->";
const END = "<!-- forge:end -->";
const SCRIPT_ORDER = ["lint", "check", "typecheck", "test", "build"];

/** The repo's own check commands, from package.json scripts (in a stable order). */
export function repoChecks(root) {
  const p = join(root, "package.json");
  if (!existsSync(p)) return [];
  try {
    const scripts = JSON.parse(readFileSync(p, "utf8")).scripts ?? {};
    return SCRIPT_ORDER.filter((s) => typeof scripts[s] === "string").map((s) =>
      s === "test" ? "npm test" : `npm run ${s}`,
    );
  } catch {
    return [];
  }
}

/** The forge-owned block: what to run before each push during a watch. */
export function stewardBlock(root) {
  const checks = repoChecks(root);
  return [
    BEGIN,
    "## Before every push",
    "",
    "Watch pushes run with git hooks turned off, so this repository's commit gates do not run",
    "on their own. Run them yourself before each push:",
    "",
    `1. \`${BRAND.cli} verify\` — the verdict must be PASS. INCOMPLETE and NOT_CONFIGURED are not a pass.`,
    `2. \`${BRAND.cli} precommit\` on the staged change — it stops a leaked secret.`,
    checks.length
      ? `3. This repository's own checks: ${checks.map((c) => `\`${c}\``).join(", ")}.`
      : "3. This repository's own test and lint commands.",
    "",
    "If the same check fails twice for the same reason, stop and report it instead of pushing",
    "another attempt. Never weaken or skip a test to turn a check green.",
    END,
  ].join("\n");
}

const fresh = (block) =>
  [
    "---",
    "name: steward",
    "description: How to look after pull requests in this repository during a /ship or /steward watch and for PR Steward. Read before pushing a fix.",
    "---",
    "",
    "# Looking after pull requests here",
    "",
    block,
    "",
  ].join("\n");

export default {
  tool: "Claude Code",
  emit(ctx) {
    const path = join(ctx.targetRoot, STEWARD_TARGET);
    const existing = ctx.shared.readIfExists(path);
    const block = stewardBlock(ctx.targetRoot);
    // Ours only with one begin marker followed by an end marker; anything else is the team's.
    const begin = existing === null ? -1 : existing.indexOf(BEGIN);
    const end = existing === null ? -1 : existing.indexOf(END, begin + BEGIN.length);
    if (existing !== null && (begin < 0 || end < 0))
      return {
        tool: this.tool,
        target: STEWARD_TARGET,
        action: "skipped",
        note: `your own steward skill (no ${BRAND.cli} markers) — left as it is; add a step to run \`${BRAND.cli} verify\` before each push`,
      };
    const next =
      existing === null
        ? fresh(block)
        : existing.slice(0, begin) + block + existing.slice(end + END.length);
    const action = ctx.shared.writeIfChanged(path, next);
    return {
      tool: this.tool,
      target: STEWARD_TARGET,
      action,
      note: `${BRAND.cli} verify before each /ship or /steward push`,
    };
  },
};

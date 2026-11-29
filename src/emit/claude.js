// Claude Code reads CLAUDE.md, not AGENTS.md. Emit a thin CLAUDE.md that imports
// the shared source via @AGENTS.md (first line, Windows-safe). If the repo already has its OWN
// CLAUDE.md, ADOPT it rather than skip: prepend the one-line @AGENTS.md import (idempotent) so
// Forge's shared rules actually reach Claude Code, while preserving every line the user wrote.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isManaged, MD_HEADER_RE } from "./_shared.js";

const IMPORTS_AGENTS = /^\s*@AGENTS\.md\b/m;

/**
 * The CLAUDE.md sync leaves, without writing it. Pure: the emitter writes this plan, and
 * `forge cache prefix` reads it to see the bytes Claude Code will load.
 *   adopt    a person's own CLAUDE.md, with the @AGENTS.md import prepended
 *   keep     a person's own CLAUDE.md that already imports @AGENTS.md (never rewritten)
 *   refresh  a CLAUDE.md forge generated: only its marker line is refreshed, so notes a person
 *            added below the header stay (the import is re-added if it was removed)
 *   new      no CLAUDE.md yet: the thin import file
 * @param {string|null} existing the file's current text, or null
 * @param {string} header the generated header line (mdHeader)
 * @returns {{kind: "adopt"|"keep"|"refresh"|"new", text: string}}
 */
export function planClaudeMd(existing, header) {
  if (existing !== null && !isManaged(existing)) {
    if (IMPORTS_AGENTS.test(existing)) return { kind: "keep", text: existing };
    return { kind: "adopt", text: `@AGENTS.md\n\n${existing.replace(/^﻿/, "")}` };
  }
  if (existing !== null) {
    const next = existing.replace(MD_HEADER_RE, header);
    return {
      kind: "refresh",
      text: IMPORTS_AGENTS.test(next) ? next : `@AGENTS.md\n\n${next}`,
    };
  }
  return {
    kind: "new",
    text: [
      "@AGENTS.md",
      "",
      header,
      "",
      "> Claude reads the shared rules via the import above. Add Claude-only or repo-specific notes below.",
      "",
    ].join("\n"),
  };
}

export default {
  tool: "Claude Code",
  emit(ctx) {
    const path = join(ctx.targetRoot, "CLAUDE.md");
    const plan = planClaudeMd(ctx.shared.readIfExists(path), ctx.shared.mdHeader(ctx.hash));
    // A user's own (unmanaged) CLAUDE.md: adopt it by wiring in the shared import, non-destructively.
    if (plan.kind === "keep")
      return {
        tool: this.tool,
        target: "CLAUDE.md",
        action: "unchanged",
        note: "your CLAUDE.md already imports @AGENTS.md",
      };
    if (plan.kind === "adopt") {
      writeFileSync(path, plan.text);
      return {
        tool: this.tool,
        target: "CLAUDE.md",
        action: "adopted",
        note: "prepended @AGENTS.md import to your existing CLAUDE.md (content preserved)",
      };
    }
    // A CLAUDE.md forge generated invites notes below its header, so a later sync must keep
    // them: refresh only the marker line in place, never regenerate the file around them.
    const action = ctx.shared.writeIfChanged(path, plan.text);
    return { tool: this.tool, target: "CLAUDE.md", action, note: "@AGENTS.md import" };
  },
};

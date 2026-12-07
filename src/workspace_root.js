// The canonical working tree of a folder, on its own so that a module needing only this
// answer (private workspace settings, the decisions preference, harness policy) does not
// load the evidence store in src/sources.js and everything it imports.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** Canonical working tree for repository-scoped evidence; keep standalone folders distinct. */
export function sourceWorkspaceRoot(root) {
  const tree = realpathSync(root);
  // Agent hook cwd may be a package folder. A linked worktree has a .git file.
  for (let dir = tree; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return tree;
  }
}

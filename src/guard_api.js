// The one sanctioned src → global facade (ADR 0009; intent/2026-11-29-one-repo-many-plugins-
// boundary-tests). Core modules that need the protect-paths guard's decisions import them from
// here, so test/ratchets/src-into-global.json lists this file instead of every caller.
// Re-exports exactly the guard's four decision functions and nothing else.
export {
  globMatchesSecret,
  protectPathsDecision,
  secretKind,
  toolCallDecision,
} from "../global/guards/protect-paths.mjs";

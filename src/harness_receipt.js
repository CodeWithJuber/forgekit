// forge's verify gate as the harness verifier's receipt adapter (createHarnessVerifier's
// second argument in src/harness_verify.js). `check` accepts only a signed, checkout-bound PASS
// whose authenticated suite event passed; `suites` plans the project's test suites, so
// operator file assertions stand in only for a project that has none. The harness verifier
// calls both inside withVerificationGit, so every git read here goes through the pinned git.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readBounded } from "./harness_verify.js";
import { redactSecrets } from "./secrets.js";
import { planSuites, readVerifyEvents, verifyClaim } from "./verify.js";

// The receipt is the project's (`project`, where `forge verify` ran); the tree it must match is
// the one being verified (`root`). They differ for a run in a worktree (a parallel job or an
// eval attempt): the worktree has no receipt of its own, and the project's vouches for it only
// while the worktree is exactly the tested commit and bytes, so any edit there is refused.
function checkReceipt(root, project = root) {
  const dir = join(project, ".forge");
  for (const path of [dir, join(dir, "provenance.json"), join(dir, "verify-events.jsonl")])
    if (lstatSync(path).isSymbolicLink()) throw new Error("Refusing a linked verification receipt");
  const prov = JSON.parse(
    readBounded(join(dir, "provenance.json"), 8 * 1024 * 1024).bytes.toString("utf8"),
  );
  const history = lstatSync(join(dir, "verify-events.jsonl"));
  if (!history.isFile() || history.nlink !== 1 || history.size > 32 * 1024 * 1024)
    throw new Error("Verifier history must be a bounded regular file");
  const checked = verifyClaim({ provenance: prov }, { cwd: root });
  if (
    checked.verdict !== "CONFIRMED" ||
    checked.signature !== "VALID" ||
    checked.tree !== "MATCHED" ||
    !prov.codeState?.gitAvailable ||
    !prov.codeState?.dirtyHash ||
    prov.tests?.status !== "PASS"
  )
    throw new Error(
      `A signed PASS for this checkout's current tree is required (${checked.verdict})`,
    );
  const event = readVerifyEvents(project).find(
    (e) =>
      e.runId === prov.event?.runId &&
      e.inCheckout &&
      e.authScope === "event" &&
      e.status === "PASS" &&
      e.pre?.dirtyHash === prov.codeState.dirtyHash &&
      e.post?.dirtyHash === e.pre.dirtyHash &&
      e.pre.head === prov.codeState.head &&
      e.post.head === e.pre.head,
  );
  if (!event?.suites?.length || event.suites.some((s) => s.status !== "PASS" || s.exitCode !== 0))
    throw new Error("Missing authenticated, passing suite event for this checkout");
  return {
    ok: true,
    scope: "project-suites",
    command: "forge verify --claim",
    fingerprint: prov.codeState.dirtyHash,
    output: redactSecrets(
      `Authenticated run ${event.runId}${project === root ? "" : " in the project checkout, for this worktree's identical tree"}\n${event.suites.map((s) => `${s.cwd} ${s.label} — ${s.status}, exit ${s.exitCode}`).join("\n")}`,
    ).slice(0, 10000),
  };
}

/** The receipt adapter forge's runtime passes to createHarnessVerifier. */
export const harnessReceipt = Object.freeze({
  check: checkReceipt,
  suites: (root) => planSuites(root),
});

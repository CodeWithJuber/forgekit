// signalGroup decides whether a run's process group is still there. The bench drains each
// run by polling it, so an error it does not expect must not end the whole bench: on macOS,
// kill(-pgid, 0) answers EPERM for a group whose member has exited but is not yet reaped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { signalGroup } from "../bench/hooks.mjs";

/** A process.kill stand-in that records its calls and fails with `code` (or succeeds). */
const fakeKill = (code) => {
  const calls = [];
  const kill = (pid, signal) => {
    calls.push([pid, signal]);
    if (code) throw Object.assign(new Error(`kill ${code}`), { code });
    return true;
  };
  return { kill, calls };
};

test("signalGroup: a group that answers is there, and the signal goes to the whole group", () => {
  const { kill, calls } = fakeKill(null);
  assert.equal(signalGroup(4242, 0, kill), true);
  assert.deepEqual(calls, [[-4242, 0]]);
});

test("signalGroup: ESRCH means the group is gone", () => {
  assert.equal(signalGroup(4242, 0, fakeKill("ESRCH").kill), false);
  assert.equal(signalGroup(4242, "SIGKILL", fakeKill("ESRCH").kill), false);
});

test("signalGroup: EPERM means a member is still there, for a probe and for SIGKILL", () => {
  assert.equal(signalGroup(4242, 0, fakeKill("EPERM").kill), true);
  assert.equal(signalGroup(4242, "SIGKILL", fakeKill("EPERM").kill), true);
});

test("signalGroup: any other error is not swallowed", () => {
  assert.throws(() => signalGroup(4242, 0, fakeKill("EINVAL").kill), { code: "EINVAL" });
});

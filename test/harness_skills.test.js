// Skills for supervised runs (src/harness_skills.js): propose → review → approve by digest →
// offered as a tool → run in a confined child process. Hermetic: no model, no network.
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runHarness } from "../src/harness_loop.js";
import { defaultHarnessPolicy } from "../src/harness_policy.js";
import {
  approvedSkillTools,
  approveHarnessSkill,
  listHarnessSkills,
  proposeHarnessSkills,
  removeHarnessSkill,
  runSkillSandbox,
  showHarnessSkill,
  skillProposalProblem,
} from "../src/harness_skills.js";
import { createHarnessTools } from "../src/harness_tools.js";

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "forge-skills-"));
  const before = process.env.FORGE_HOME;
  process.env.FORGE_HOME = join(dir, "home");
  const root = join(dir, "project");
  mkdirSync(root);
  t.after(() => {
    if (before === undefined) delete process.env.FORGE_HOME;
    else process.env.FORGE_HOME = before;
    rmSync(dir, { recursive: true, force: true });
  });
  return root;
}
const ADD = {
  name: "add-numbers",
  description: "Add two integers.",
  triggers: ["sum", "add"],
  inputSchema: {
    type: "object",
    properties: { a: { type: "integer" }, b: { type: "integer" } },
    required: ["a", "b"],
    additionalProperties: false,
  },
  code: "export default async function ({ a, b }) {\n  return { sum: a + b };\n}\n",
};
const sandboxDir = (t, code) => {
  const dir = mkdtempSync(join(tmpdir(), "forge-skill-box-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "skill.mjs"), code);
  return dir;
};

test("a proposal must be a closed, small, default-exporting module with no secrets", () => {
  assert.equal(skillProposalProblem(ADD), null);
  assert.match(skillProposalProblem({ ...ADD, name: "Bad Name" }), /name/);
  assert.match(skillProposalProblem({ ...ADD, code: "module.exports = 1" }), /default/);
  assert.match(skillProposalProblem({ ...ADD, code: "x".repeat(17 * 1024) }), /16 KB/);
  assert.match(
    skillProposalProblem({
      ...ADD,
      inputSchema: { ...ADD.inputSchema, additionalProperties: true },
    }),
    /closed object/,
  );
  assert.match(
    skillProposalProblem({
      ...ADD,
      inputSchema: { ...ADD.inputSchema, properties: { a: { type: "object" } }, required: [] },
    }),
    /closed object/,
  );
  const key = ["sk", "ant", "api03", "A".repeat(40)].join("-");
  assert.match(skillProposalProblem({ ...ADD, code: `export default () => "${key}";` }), /secret/);
});

test("a candidate is never callable; approval binds the reviewed bytes; an edit revokes it", (t) => {
  const root = workspace(t);
  const [stored] = proposeHarnessSkills(root, { runId: "run-1", proposals: [ADD] });
  assert.equal(stored.status, "candidate");
  assert.deepEqual(approvedSkillTools(root), [], "a candidate is not a tool");
  const shown = showHarnessSkill(root, "add-numbers");
  assert.equal(shown.digest, stored.digest);
  assert.match(shown.code, /return \{ sum: a \+ b \}/);
  assert.match(shown.skillMd, /run `run-1` after its verification passed/);
  assert.throws(() => approveHarnessSkill(root, "add-numbers", "0".repeat(64)), /changed since/);
  const approved = approveHarnessSkill(root, "add-numbers", shown.digest);
  assert.equal(approved.tool, "skill_add_numbers");
  const [tool] = approvedSkillTools(root);
  assert.equal(tool.name, "skill_add_numbers");
  assert.equal(tool.risk, "execute", "the profile tool table must allow it");
  assert.deepEqual(
    listHarnessSkills(root).approved.map((s) => s.status),
    ["approved"],
  );
  // Re-proposing the approved bytes is a no-op; a changed version is a new candidate.
  assert.equal(
    proposeHarnessSkills(root, { runId: "run-2", proposals: [ADD] })[0].status,
    "already approved",
  );
  // Tampering with the approved file withdraws the tool until it is reviewed again.
  const file = findSkillFile(join(process.env.FORGE_HOME, "harness-skills"), "add-numbers");
  appendFileSync(file, "\n// changed\n");
  assert.deepEqual(approvedSkillTools(root), []);
  assert.equal(listHarnessSkills(root).approved[0].status, "changed since approval");
  assert.equal(removeHarnessSkill(root, "add-numbers", "active").status, "removed");
  assert.deepEqual(listHarnessSkills(root).approved, []);
});

function findSkillFile(base, name) {
  const walk = (d) =>
    readdirSync(d).flatMap((e) => {
      const p = join(d, e);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return walk(base).find((p) => p.endsWith(join("active", name, "skill.mjs")));
}

test("the sandbox runs a skill with its arguments and returns JSON", async (t) => {
  const dir = sandboxDir(t, ADD.code);
  assert.deepEqual(await runSkillSandbox(dir, { a: 2, b: 3 }), { sum: 5 });
  // Through a symlinked folder too (macOS tmp is /var → /private/var): the permission model
  // checks real paths, so the sandbox must grant the resolved folder.
  const link = `${dir}-link`;
  symlinkSync(dir, link, "junction");
  t.after(() => rmSync(link, { force: true }));
  assert.deepEqual(await runSkillSandbox(link, { a: 4, b: 5 }), { sum: 9 });
});

test("the sandbox denies reads outside its folder, writes, processes and the environment", async (t) => {
  const dir = sandboxDir(
    t,
    `import { readFileSync, writeFileSync } from "node:fs";
export default async function () {
  const r = {};
  try { readFileSync(${JSON.stringify(import.meta.filename)}, "utf8"); r.read = "ALLOWED"; } catch (e) { r.read = e.code; }
  try { writeFileSync(new URL("./x.txt", import.meta.url), "x"); r.write = "ALLOWED"; } catch (e) { r.write = e.code; }
  try { (await import("node:child_process")).execFileSync(process.execPath, ["-v"]); r.exec = "ALLOWED"; } catch (e) { r.exec = e.code; }
  r.env = Object.keys(process.env).filter((k) => k.toLowerCase() !== "systemroot").length;
  return r;
}
`,
  );
  const r = await runSkillSandbox(dir, {});
  assert.deepEqual(r, {
    read: "ERR_ACCESS_DENIED",
    write: "ERR_ACCESS_DENIED",
    exec: "ERR_ACCESS_DENIED",
    env: 0,
  });
});

test("a refused API names its cause, not Node's version banner", async (t) => {
  const dir = sandboxDir(
    t,
    `import { readFileSync } from "node:fs";\nreadFileSync(${JSON.stringify(import.meta.filename)});\nexport default async () => 1;\n`,
  );
  await assert.rejects(
    runSkillSandbox(dir, {}),
    /Skill failed \(exit \d+\): .*(restricted|ERR_ACCESS_DENIED)/,
  );
});

test("the sandbox enforces its time, output and memory limits", async (t) => {
  const spin = sandboxDir(t, "export default async function () { for (;;) {} }\n");
  await assert.rejects(runSkillSandbox(spin, {}, { timeoutMs: 800 }), /time limit/);
  const loud = sandboxDir(t, 'export default async function () { return "x".repeat(200000); }\n');
  await assert.rejects(runSkillSandbox(loud, {}, { outputBytes: 1000 }), /output exceeded/);
  const hog = sandboxDir(
    t,
    "export default async function () { const a = []; for (;;) a.push(new Array(1e6).fill(7)); }\n",
  );
  await assert.rejects(
    runSkillSandbox(hog, {}, { memoryMb: 32, timeoutMs: 20000 }),
    /Skill failed|time limit/,
  );
});

const policyWith = (tools) => {
  const p = defaultHarnessPolicy();
  p.profiles.coder.tools = { ...p.profiles.coder.tools, ...tools };
  return p;
};

test("only a verified run's proposals become candidates", async (t) => {
  const root = workspace(t);
  const run = (ok, id) =>
    runHarness({
      root,
      request: { id, task: "sum two numbers", acceptance: ["a sum"], profile: "coder" },
      policy: defaultHarnessPolicy(),
      tools: createHarnessTools(),
      budget: { repairs: 0 },
      model: async (x) =>
        x.step === "checkpoint"
          ? { finalText: '{"verdict":"continue","next":"go"}', tokens: 1, costUsd: 0 }
          : { finalText: "5", skillProposals: [ADD], tokens: 1, costUsd: 0 },
      verify: async () => ({ ok, command: "fixture", output: ok ? "passed" : "failed" }),
      skills: { propose: (input) => proposeHarnessSkills(root, input) },
    });
  const failed = await run(false, "unverified");
  assert.notEqual(failed.status, "done");
  assert.deepEqual(listHarnessSkills(root).candidates, [], "an unverified run proposes nothing");
  const done = await run(true, "verified");
  assert.equal(done.status, "done", done.reason);
  assert.deepEqual(
    listHarnessSkills(root).candidates.map((c) => [c.name, c.runId]),
    [["add-numbers", "verified"]],
  );
  assert.deepEqual(done.events.find((e) => e.type === "skills.proposed").data.names, [
    "add-numbers:candidate",
  ]);
});

test("an approved skill joins the next run's toolbox and runs sandboxed through the policy", async (t) => {
  const root = workspace(t);
  proposeHarnessSkills(root, { runId: "r0", proposals: [ADD] });
  approveHarnessSkill(root, "add-numbers", showHarnessSkill(root, "add-numbers").digest);
  const tools = [...createHarnessTools(), ...approvedSkillTools(root)];
  const runWith = (policy, id) =>
    runHarness({
      root,
      request: { id, task: "sum 2 and 3", acceptance: ["a sum"], profile: "coder" },
      policy,
      tools,
      budget: { repairs: 0 },
      model: async (x) => {
        if (x.step === "checkpoint")
          return { finalText: '{"verdict":"continue","next":"go"}', tokens: 1, costUsd: 0 };
        const said = x.messages.map((m) => m.content).join("\n");
        if (said.includes('"sum":5') || said.includes("was denied"))
          return { finalText: said.includes('"sum":5') ? "5" : "denied", tokens: 1, costUsd: 0 };
        return {
          toolCalls: [{ name: "skill_add_numbers", args: { a: 2, b: 3 } }],
          tokens: 1,
          costUsd: 0,
        };
      },
      verify: async () => ({ ok: true, command: "fixture", output: "passed" }),
    });
  // Not named in the profile tool table: the policy refuses an execute-risk tool.
  const refused = await runWith(defaultHarnessPolicy(), "no-permission");
  assert.equal(refused.answer, "denied");
  assert.ok(
    refused.events.some((e) => e.type === "gate.denied" && e.data.tool === "skill_add_numbers"),
  );
  // Named as "sandbox": the call runs in the confined process.
  const allowed = await runWith(policyWith({ skill_add_numbers: "sandbox" }), "sandboxed");
  assert.equal(allowed.status, "done", allowed.reason);
  assert.equal(allowed.answer, "5");
  assert.ok(
    allowed.events.some((e) => e.type === "gate.sandbox" && e.data.tool === "skill_add_numbers"),
  );
});

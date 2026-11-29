// forge gemini's local side: outputs stay inside the repository, are never overwritten without
// --force, never follow a link, and every job is remembered so its spend can be counted.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkOutput,
  defaultName,
  JOBS_REL,
  logJob,
  readJobs,
  spentToday,
  writeOutput,
} from "../src/gemini_store.js";

const repo = () => mkdtempSync(join(tmpdir(), "forge-gemini-store-"));

test("writeOutput writes the file and a sidecar, and never overwrites without force", () => {
  const root = repo();
  const rel = writeOutput(root, "media/cat.png", Buffer.from([1, 2, 3]), { model: "m", id: "j1" });
  assert.equal(rel, join("media", "cat.png"));
  assert.deepEqual([...readFileSync(join(root, "media", "cat.png"))], [1, 2, 3]);
  assert.equal(JSON.parse(readFileSync(join(root, "media", "cat.png.json"), "utf8")).id, "j1");
  assert.throws(() => writeOutput(root, "media/cat.png", "x", {}), /exists; pass --force/);
  writeOutput(root, "media/cat.png", "new", { id: "j2" }, { force: true });
  assert.equal(readFileSync(join(root, "media", "cat.png"), "utf8"), "new");
});

test("writeOutput refuses a path or a symlinked folder that leads outside the repository", () => {
  const root = repo();
  const outside = repo();
  assert.throws(() => writeOutput(root, "../escape.png", "x", {}), /outside the repository/);
  assert.throws(() => writeOutput(root, join(outside, "a.png"), "x", {}), /outside the repository/);
  symlinkSync(outside, join(root, "link"));
  assert.throws(() => writeOutput(root, "link/a.png", "x", {}), /outside the repository/);
});

test("writeOutput with force still refuses to write through a symlinked file", () => {
  const root = repo();
  const outside = repo();
  writeFileSync(join(outside, "target.txt"), "keep");
  symlinkSync(join(outside, "target.txt"), join(root, "out.txt"));
  assert.throws(() => writeOutput(root, "out.txt", "x", {}, { force: true }), /not a plain file/);
  assert.equal(readFileSync(join(outside, "target.txt"), "utf8"), "keep");
});

test("defaultName is dated and numbered when taken", () => {
  const root = repo();
  const now = new Date("2026-11-29T14:30:05Z");
  assert.equal(defaultName(root, "image", "png", now), "gemini-image-20261129-143005.png");
  writeFileSync(join(root, "gemini-image-20261129-143005.png"), "");
  assert.equal(defaultName(root, "image", "png", now), "gemini-image-20261129-143005-1.png");
});

test("jobs fold their events, skip corrupt lines, and today's estimates add up", () => {
  const root = repo();
  logJob(root, { id: "a", kind: "image", status: "completed", estimateUsd: 0.04 });
  logJob(root, { id: "b", kind: "video", status: "in_progress", estimateUsd: 1.2 });
  logJob(root, { id: "b", status: "completed", files: ["v.mp4"] });
  mkdirSync(join(root, ".forge", "gemini"), { recursive: true });
  writeFileSync(
    join(root, JOBS_REL),
    `${readFileSync(join(root, JOBS_REL), "utf8")}not json\n{"no":"id"}\n`,
  );
  const jobs = readJobs(root);
  assert.equal(jobs.length, 2);
  const b = jobs.find((j) => j.id === "b");
  assert.equal(b?.status, "completed");
  assert.equal(b?.kind, "video");
  assert.deepEqual(b?.files, ["v.mp4"]);
  assert.equal(spentToday(root), 1.24);
  assert.equal(spentToday(root, new Date("2000-01-01T00:00:00Z")), 0);
  assert.deepEqual(readJobs(repo()), []);
});

test("checkOutput refuses before spending: outside, a symlinked folder (creating nothing), a sidecar or a dangling link in the way", () => {
  const root = repo();
  const outside = repo();
  assert.throws(() => checkOutput(root, "../x.png"), /outside the repository/);
  symlinkSync(outside, join(root, "link"));
  assert.throws(() => checkOutput(root, "link/new/x.png"), /outside the repository/);
  assert.equal(existsSync(join(outside, "new")), false, "nothing is created outside first");
  assert.throws(() => writeOutput(root, "link/new/x.png", "x", {}), /outside the repository/);
  assert.equal(existsSync(join(outside, "new")), false);
  writeFileSync(join(root, "a.png.json"), "{}");
  assert.throws(() => checkOutput(root, "a.png"), /a\.png\.json exists/);
  symlinkSync(join(outside, "nowhere.png"), join(root, "dangling.png"));
  assert.throws(() => checkOutput(root, "dangling.png"), /exists/);
  assert.throws(() => checkOutput(root, "dangling.png", { force: true }), /not a plain file/);
  assert.deepEqual(Object.keys(checkOutput(root, "media/ok.png")), ["realRoot", "target"]);
});

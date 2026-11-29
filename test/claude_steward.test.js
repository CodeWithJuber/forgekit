// The steward skill forge sync writes for Claude Code's /ship and /steward watches.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as shared from "../src/emit/_shared.js";
import steward, { repoChecks, STEWARD_TARGET, stewardBlock } from "../src/emit/claude_steward.js";

const ctxFor = (targetRoot) => ({ targetRoot, shared });

test("a fresh repo gets a steward skill that runs forge verify before each push", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-steward-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: "node --test", lint: "biome check", start: "node ." } }),
  );
  const row = steward.emit(ctxFor(root));
  assert.equal(row.action, "written");
  const md = readFileSync(join(root, STEWARD_TARGET), "utf8");
  assert.match(md, /^---\nname: steward\n/);
  assert.match(md, /`forge verify` — the verdict must be PASS/);
  assert.match(md, /`npm run lint`, `npm test`/, "the repo's own checks, in a stable order");
  assert.doesNotMatch(md, /npm run start/, "only check scripts");
  // Unchanged bytes are not rewritten: an edit would end a running watch.
  assert.equal(steward.emit(ctxFor(root)).action, "unchanged");
});

test("only the block between the markers is forge's; the team's own text stays", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-steward-"));
  const path = join(root, STEWARD_TARGET);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    "---\nname: steward\ndescription: ours\n---\n\nOur notes.\n\n<!-- forge:begin -->\nold\n<!-- forge:end -->\n\nMore notes.\n",
  );
  assert.equal(steward.emit(ctxFor(root)).action, "written");
  const md = readFileSync(path, "utf8");
  assert.match(md, /Our notes\.\n\n<!-- forge:begin -->\n## Before every push/);
  assert.match(md, /<!-- forge:end -->\n\nMore notes\.\n$/);
  assert.doesNotMatch(md, /\nold\n/);
});

test("a steward skill without markers is the team's own and is left alone", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-steward-"));
  const path = join(root, STEWARD_TARGET);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "---\nname: steward\ndescription: ours\n---\nRun make check.\n");
  const row = steward.emit(ctxFor(root));
  assert.equal(row.action, "skipped");
  assert.equal(
    readFileSync(path, "utf8"),
    "---\nname: steward\ndescription: ours\n---\nRun make check.\n",
  );
});

test("repoChecks and the block cope with no package.json", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-steward-"));
  assert.deepEqual(repoChecks(root), []);
  assert.match(stewardBlock(root), /own test and lint commands/);
});

test("markers in the wrong order are not forge's block: the file is left alone", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-steward-"));
  const path = join(root, STEWARD_TARGET);
  mkdirSync(join(path, ".."), { recursive: true });
  const text = "Ours.\n<!-- forge:end -->\nmiddle\n<!-- forge:begin -->\nend\n";
  writeFileSync(path, text);
  assert.equal(steward.emit(ctxFor(root)).action, "skipped");
  assert.equal(readFileSync(path, "utf8"), text);
});

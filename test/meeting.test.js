// forge meeting: transcript parsing (VTT, SRT, Markdown), decision/action extraction, and the
// unratified, evidence-linked ledger claims it writes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadClaims, repoLedger } from "../src/ledger_store.js";
import { extractItems, importMeeting, parseTranscript } from "../src/meeting.js";

const VTT = `WEBVTT

NOTE recorded by Claude Meetings

1
00:00:01.000 --> 00:00:04.000
<v Sara Khan>We decided to ship the retry change on Monday.</v>

2
00:00:05.000 --> 00:00:09.000
<v Omar>Omar will update the runbook.</v>

3
00:00:10.000 --> 00:00:12.000
<v Sara Khan>Thanks everyone.</v>
`;

test("WebVTT: cues, voices and line numbers; notes and timestamps are skipped", () => {
  const lines = parseTranscript(VTT, ".vtt");
  assert.deepEqual(lines[0], {
    line: 7,
    speaker: "Sara Khan",
    text: "We decided to ship the retry change on Monday.",
  });
  assert.equal(lines.length, 3);
  assert.ok(!lines.some((l) => /recorded by/.test(l.text)));
});

test("SRT and Markdown notes parse to the same shape", () => {
  const srt = parseTranscript(
    "1\n00:00:01,000 --> 00:00:02,000\nLina: Action: rotate the staging key\n",
    ".srt",
  );
  assert.deepEqual(srt, [{ line: 3, speaker: "Lina", text: "Action: rotate the staging key" }]);
  const md = parseTranscript(
    "# Sync\n\n- Decision: keep Postgres 16\n- [ ] add the backup check\n1. Ali will review the PR\n",
    ".md",
  );
  assert.deepEqual(
    md.map((l) => l.text),
    [
      "# Sync",
      "Decision: keep Postgres 16",
      "TODO: add the backup check",
      "Ali will review the PR",
    ],
  );
});

test("only a cue timing line is a timestamp, and nested tags leave nothing behind", () => {
  const vtt = [
    "WEBVTT",
    "",
    "00:00:01.000 --> 00:00:04.000 align:start",
    "<v Ana>Decision: route traffic A --> B.</v>",
    "",
    "1",
    "00:00:05,000 --> 00:00:07,000",
    "<scr<script>ipt>alert(1)</script> Action: Ben will test it.",
  ].join("\n");
  const lines = parseTranscript(vtt, ".vtt");
  assert.deepEqual(
    lines.map((l) => l.text),
    ["Decision: route traffic A --> B.", "alert(1) Action: Ben will test it."],
  );
  assert.ok(
    lines.every((l) => !/</.test(l.text)),
    "no tag survives",
  );
});

test("extractItems finds decisions and actions, with owners", () => {
  const items = extractItems([
    ...parseTranscript(VTT, ".vtt"),
    { line: 20, speaker: null, text: "Decision: keep Postgres 16" },
    { line: 21, speaker: null, text: "TODO: add the backup check" },
    { line: 22, speaker: null, text: "The weather was nice." },
  ]);
  assert.deepEqual(
    items.map((i) => [i.kind, i.text, i.owner, i.line]),
    [
      ["decision", "ship the retry change on Monday.", null, 7],
      ["action", "Omar will update the runbook.", "Omar", 11],
      ["decision", "keep Postgres 16", null, 20],
      ["action", "add the backup check", null, 21],
    ],
  );
});

test("import writes unratified fact claims citing the file, line and speaker", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-meeting-"));
  const file = join(root, "standup.vtt");
  writeFileSync(file, VTT);
  const dry = importMeeting(root, file, { dryRun: true });
  assert.equal(dry.recorded.length, 2);
  assert.equal(loadClaims(repoLedger(root)).length, 0, "a dry run writes nothing");
  const r = importMeeting(root, file, { title: "Standup", date: "2026-11-28" });
  assert.equal(r.recorded.length, 2);
  const claims = loadClaims(repoLedger(root));
  assert.equal(claims.length, 2);
  const c = claims.find((x) => x.body.type === "decision");
  assert.equal(c.kind, "fact", "not the ledger's ratified `decision` kind");
  assert.equal(c.body.meeting, "Standup");
  assert.equal(c.body.date, "2026-11-28");
  assert.equal(c.provenance.file, "standup.vtt");
  assert.equal(c.provenance.line, 7);
  assert.equal(c.provenance.speaker, "Sara Khan");
  // Same items again: content-addressed, so nothing is duplicated.
  importMeeting(root, file, { title: "Standup", date: "2026-11-28" });
  assert.equal(loadClaims(repoLedger(root)).length, 2);
});

test("forge meeting import through the CLI", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-meeting-cli-"));
  const file = join(root, "notes.md");
  writeFileSync(file, "- Decision: adopt JSON Canvas for boards\n- Sam will write the docs\n");
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "meeting", ...args], { cwd: root, encoding: "utf8" });
  const dry = run("import", file, "--dry-run", "--json");
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).recorded.length, 2);
  const real = run("import", file);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /forge ledger ratify/);
  assert.equal(run("import").status, 1);
  assert.equal(run("import", join(root, "missing.vtt")).status, 1);
});

test("control characters in a transcript never reach the terminal or the ledger", async () => {
  const { stripControl } = await import("../src/meeting.js");
  const esc = String.fromCharCode(27);
  const bell = String.fromCharCode(7);
  assert.equal(
    stripControl(`Decision: ship${esc}]0;owned${bell} it\tnow`),
    "Decision: ship]0;owned it now",
  );
  const items = extractItems(
    parseTranscript(`Decision: adopt ${esc}[31mred${esc}[0m text\n`, ".txt"),
  );
  assert.equal(items[0].text, "adopt [31mred[0m text");
  assert.ok(!items[0].text.includes(esc));
});

// forge vault on an Obsidian vault (YAML front matter, aliases, templates, free-form layout)
// and forge vault diff (word-level, since a snapshot or a git revision).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, diff, frontMatter, hunks, load, snapshot, wordDiff } from "../src/vault.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const NOW = Date.parse("2026-11-29T12:00:00Z");

function vault(files) {
  const d = mkdtempSync(join(tmpdir(), "forge-obsidian-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(d, rel)), { recursive: true });
    writeFileSync(join(d, rel), body);
  }
  return d;
}
const rules = (r) => r.findings.map((f) => `${f.rule}:${f.file ?? ""}`);

test("front matter: scalars, quoted values, inline and block lists", () => {
  const { fm, body } = frontMatter(
    '---\ntitle: "Pricing: why we changed"\ntags: [pricing, "q4"]\naliases:\n  - Pricing\n  - price change\nempty:\ndate: 2026-11-02\n---\n# Body\n',
  );
  assert.equal(fm.title, "Pricing: why we changed");
  assert.deepEqual(fm.tags, ["pricing", "q4"]);
  assert.deepEqual(fm.aliases, ["Pricing", "price change"]);
  assert.equal(fm.empty, "");
  assert.equal(fm.date, "2026-11-02");
  assert.equal(body, "# Body\n");
});

test("load: aliases and tags on each note; wiki links resolve through aliases", () => {
  const d = vault({
    ".obsidian/app.json": "{}",
    "Pricing decision.md":
      "---\naliases: [Pricing, price change]\ntags:\n  - '#pricing'\n---\n# Pricing decision\n",
    "Meeting.md": "We agreed on [[price change]] and [[Pricing|the new prices]].\n",
  });
  const notes = load(d);
  const p = notes.find((n) => n.name === "Pricing decision");
  assert.deepEqual(p.aliases, ["Pricing", "price change"]);
  assert.deepEqual(p.tags, ["pricing"]);
  const m = notes.find((n) => n.name === "Meeting");
  assert.deepEqual(
    m.links.map((l) => l.to),
    ["Pricing decision.md", "Pricing decision.md"],
  );
});

test("a free-form Obsidian vault is not held to the forge layout; broken links still are", () => {
  const d = vault({
    ".obsidian/app.json": "{}",
    ".obsidian/templates.json": '{"folder": "Templates"}',
    "Templates/Daily.md": "# {{date}}\n[[{{title}}]]\n",
    "notes/idea.md": "# An idea\nNo summary, no source.\n[[Missing note]]\n",
    "Home.md": "# Home\n",
  });
  const r = check(d, { now: NOW });
  assert.equal(r.mode, "obsidian");
  assert.deepEqual(
    r.findings.filter((f) => f.level !== "info").map((f) => f.rule),
    ["broken-link"],
  );
  assert.ok(!rules(r).some((x) => x.includes("Templates")), "templates are skipped");
  assert.ok(!rules(r).includes("index:"), "no index.md demand");
  assert.ok(r.findings.some((f) => f.rule === "unlinked"));
});

test("an Obsidian vault that uses forge's folders gets the full rules", () => {
  const d = vault({
    ".obsidian/app.json": "{}",
    "inbox/.keep": "",
    "notes/idea.md": "# An idea\n",
    "people/.keep": "",
    "projects/.keep": "",
    "sources/.keep": "",
    "daily/.keep": "",
    "index.md": "# Index\n",
  });
  const r = check(d, { now: NOW });
  assert.equal(r.mode, "obsidian+forge");
  assert.ok(
    r.findings.some((f) => f.rule === "missing-parts" && f.file === join("notes", "idea.md")),
  );
});

test("wordDiff marks only the words that changed, in git's plain form", () => {
  assert.equal(
    wordDiff("we charge 10 per month", "we charge 12 per month"),
    "we charge [-10-]{+12+} per month",
  );
  assert.equal(wordDiff("a b", "a b c"), "a b{+ c+}");
  assert.equal(wordDiff("same", "same"), "same");
  assert.deepEqual(hunks("line one\nline two\nline three", "line one\nline 2\nline three"), [
    { line: 2, words: "line [-two-]{+2+}" },
  ]);
});

test("diff since a snapshot: added, changed and removed notes", () => {
  const d = vault({ "a.md": "the price is 10\n", "b.md": "keep me\n", "gone.md": "old\n" });
  snapshot(d);
  writeFileSync(join(d, "a.md"), "the price is 12\n");
  writeFileSync(join(d, "new.md"), "fresh note\n");
  rmSync(join(d, "gone.md"));
  const r = diff(d);
  assert.equal(r.mode, "snapshot");
  assert.deepEqual(
    r.changed.map((c) => [c.file, c.status]),
    [
      ["a.md", "changed"],
      ["gone.md", "removed"],
      ["new.md", "added"],
    ],
  );
  assert.equal(r.changed[0].hunks?.[0].words, "the price is [-10-]{+12+}");
  assert.equal(
    load(d).some((n) => n.rel.includes(".forge")),
    false,
    "the snapshot is not a note",
  );
});

test("diff without a snapshot in a git repository compares with HEAD", () => {
  const d = vault({ "a.md": "status: draft\n" });
  const git = (...a) =>
    spawnSync(
      "git",
      [
        "-C",
        d,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...a,
      ],
      {
        encoding: "utf8",
      },
    );
  git("init", "-q");
  git("add", ".");
  assert.equal(git("commit", "-q", "-m", "first").status, 0);
  writeFileSync(join(d, "a.md"), "status: final\n");
  writeFileSync(join(d, "b.md"), "new\n");
  const r = diff(d);
  assert.equal(r.mode, "git");
  assert.deepEqual(
    r.changed.map((c) => [c.file, c.status]),
    [
      ["a.md", "changed"],
      ["b.md", "added"],
    ],
  );
  assert.match(r.changed[0].words ?? "", /status: \[-draft-\]\{\+final\+\}/);
  assert.throws(() => diff(d, { since: "--output=/tmp/x" }), /not a git revision/);
});

test("diff in git mode keeps notes named in Arabic or with accents", () => {
  const d = vault({ "a.md": "x\n", "ملاحظة.md": "قديم\n", "café.md": "old\n" });
  const git = (...a) =>
    spawnSync(
      "git",
      [
        "-C",
        d,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...a,
      ],
      { encoding: "utf8" },
    );
  git("init", "-q");
  git("add", ".");
  assert.equal(git("commit", "-q", "-m", "first").status, 0);
  for (const f of ["a.md", "ملاحظة.md", "café.md"]) writeFileSync(join(d, f), "new\n");
  writeFileSync(join(d, "été.md"), "added\n");
  const r = diff(d);
  assert.deepEqual(
    r.changed.map((c) => [c.file, c.status]).sort(),
    [
      ["a.md", "changed"],
      ["café.md", "changed"],
      ["ملاحظة.md", "changed"],
      ["été.md", "added"],
    ].sort(),
  );
  assert.match(r.changed.find((c) => c.file === "ملاحظة.md")?.words ?? "", /\[-قديم-\]\{\+new\+\}/);
});

test("diff without a snapshot outside git says what to run", () => {
  assert.throws(() => diff(vault({ "a.md": "x" })), /vault diff --snapshot/);
});

test("cli: vault diff --snapshot, then vault diff", () => {
  const d = vault({ "a.md": "one two\n" });
  const run = (...a) => spawnSync(process.execPath, [CLI, "vault", ...a], { encoding: "utf8" });
  assert.equal(run("diff", d, "--snapshot").status, 0);
  writeFileSync(join(d, "a.md"), "one three\n");
  const r = run("diff", d);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 note\(s\) changed/);
  assert.match(r.stdout, /one \[-two-\]\{\+three\+\}/);
  assert.equal(run("diff", d, "--snapshot", "--since", "HEAD").status, 1);
});

// forge vault: the mechanical side of a second brain in markdown, on a small fixture vault.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ask, check, digest, init, resurface } from "../src/vault.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const NOW = Date.parse("2026-11-29T12:00:00Z");
const fm = (title, date, extra = "") =>
  `---\ntitle: ${title}\ndate: ${date}\n${extra}---\n\n# ${title}\n\n`;
const note = (title, date, body) =>
  `${fm(title, date)}## Summary\n${body}\n\nSource: https://example.com/${title.toLowerCase().replace(/\W+/g, "-")}\n`;

function vault() {
  const root = mkdtempSync(join(tmpdir(), "forge-vault-"));
  const files = {
    "index.md": "# Index\n\n- Pricing: [[pricing-tiers]]\n",
    "notes/pricing-tiers.md": `${note("Pricing tiers", "2026-11-28", "Three pricing tiers: starter, team and business.")}\nLinks: [[annual-discount]] (the discount applies per tier), [[acme]] (asked for the tiers).\n`,
    "notes/annual-discount.md": `${note("Annual discount", "2026-11-27", "Annual billing gets a discount of 20%. UNVERIFIED")}\nLinks: [[pricing-tiers]], [[missing-note]].\n`,
    "notes/dup-a.md": `${note("Pricing Tiers!", "2026-11-26", "The same pricing tiers, saved twice.")}\n[[pricing-tiers]] [[annual-discount]]\n`,
    "notes/no-parts.md": "# Loose idea\n\nJust a thought about onboarding emails.\n",
    "notes/old-churn.md": `${note("Churn signals", "2025-01-10", "Customers churn in their second month.")}\n[[pricing-tiers]] [[acme]]\n`,
    "notes/forgotten.md": `${note("Forgotten idea", "2025-02-01", "A referral programme for agencies.")}\n[[pricing-tiers]] [[acme]]\n`,
    "sources/churn-report.md": `${fm("Churn report", "2025-03-01", "author: An Analyst\n")}Link: https://example.com/report\n\n## Key points\n- Too many tiers confuse customers and drive churn.\n\n[[acme]] [[old-churn]]\n`,
    "people/acme.md": `${fm("Acme", "2026-06-01")}How we met: a conference in Dubai.\n\n## Promises\n- [ ] Send the pricing sheet by Friday.\nI'll introduce them to our designer.\n`,
    "projects/launch.md": `${fm("Launch", "2026-11-29")}Goal: launch the new plans.\nStatus: active\n\n## Decisions\n- We chose annual billing for the business tier.\n\nNext step: draft the email.\n- [ ] Book the webinar.\n`,
    "inbox/raw-link.md": "https://example.com/an-article\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const rules = (r) => r.findings.map((f) => `${f.level} ${f.rule} ${f.file ?? ""}`.trim());

test("check: the monthly clean-up as errors, warnings and notes", () => {
  const r = check(vault(), { now: NOW });
  assert.equal(r.notes, 11);
  assert.deepEqual(rules(r), [
    "error broken-link notes/annual-discount.md",
    "error missing-parts notes/no-parts.md",
    "warn few-links notes/annual-discount.md",
    "warn orphan notes/forgotten.md",
    "warn few-links notes/no-parts.md",
    "warn duplicate notes/pricing-tiers.md",
    "warn orphan sources/churn-report.md",
    "info unindexed",
    "info inbox",
    "info unverified",
  ]);
  const byRule = (rule) => r.findings.find((f) => f.rule === rule);
  assert.match(byRule("broken-link").message, /\[\[missing-note\]\], which does not exist/);
  assert.equal(byRule("broken-link").line, 13);
  assert.equal(byRule("missing-parts").message, "missing: summary, source, date");
  assert.match(byRule("duplicate").message, /same title as notes\/dup-a\.md/);
  assert.match(byRule("unindexed").message, /^6 note/);
  assert.equal(r.ok, false);
});

test("check: an index over 200 lines, and a clean vault", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-vault-"));
  init(root);
  assert.deepEqual(check(root).findings, []);
  writeFileSync(join(root, "index.md"), `# Index\n${"- topic\n".repeat(205)}`);
  const long = check(root);
  assert.deepEqual(rules(long), ["warn index index.md"]);
  assert.equal(long.ok, true, "a warning does not fail the check");
});

test("init creates the folders and index once and never overwrites", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-vault-"));
  assert.deepEqual(init(root).made, [
    "inbox/",
    "notes/",
    "people/",
    "projects/",
    "sources/",
    "daily/",
    "index.md",
  ]);
  writeFileSync(join(root, "index.md"), "# My index\n");
  assert.deepEqual(init(root).made, []);
  assert.equal(readFileSync(join(root, "index.md"), "utf8"), "# My index\n");
});

test("ask returns the notes that answer, with quoted lines and paths, or nothing", () => {
  const root = vault();
  const [top] = ask("which billing for the business tier", root);
  assert.equal(top.file, join("projects", "launch.md"));
  assert.ok(top.quotes.some((q) => /annual billing/.test(q.text) && q.line === 12));
  assert.deepEqual(ask("quantum chromodynamics", root), []);
  assert.throws(() => ask("the and of", root), /no words/);
});

test("resurface brings back an old note that fits the current topic and is not linked yet", () => {
  const r = resurface(vault(), { topic: "churn tiers", now: NOW });
  assert.equal(r?.file, join("sources", "churn-report.md"));
  assert.deepEqual(r?.shared.sort(), ["churn", "tiers"]);
  assert.equal(resurface(vault(), { topic: "kubernetes", now: NOW }), null);
});

test("digest: what was filed, open promises, one connection; written once", () => {
  const root = vault();
  const day = digest("daily", root, { date: "2026-11-29", write: true });
  assert.ok(day.filed.some((f) => f.file === join("projects", "launch.md")));
  assert.deepEqual(
    day.promises.map((p) => p.text),
    [
      "- [ ] Send the pricing sheet by Friday.",
      "I'll introduce them to our designer.",
      "- [ ] Book the webinar.",
    ],
  );
  assert.ok(day.connection, "a pair of notes that share terms but do not link");
  assert.equal(day.written, true);
  const text = readFileSync(join(root, "daily", "2026-11-29.md"), "utf8");
  assert.match(text, /## Open promises\n- Send the pricing sheet by Friday\. \(people/);
  assert.equal(digest("daily", root, { date: "2026-11-29", write: true }).written, false);
  const week = digest("weekly", root, { date: "2026-11-29", write: true });
  assert.ok(week.recurring?.includes("annual"), String(week.recurring));
  assert.ok(!week.recurring?.some((t) => ["summary", "source", "https"].includes(t)));
  assert.ok(week.toCheck?.some((l) => /UNVERIFIED/.test(l.text)));
  assert.ok(existsSync(join(root, "daily", "2026-11-29-weekly.md")));
  assert.throws(() => digest(/** @type {any} */ ("monthly"), root), /daily or weekly/);
});

test("forge vault through the CLI", () => {
  const root = vault();
  const cli = (...args) =>
    spawnSync(process.execPath, [CLI, "vault", ...args], { encoding: "utf8" });
  const c = cli("check", root);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /error broken-link/);
  const fresh = mkdtempSync(join(tmpdir(), "forge-vault-"));
  assert.equal(cli("init", fresh).status, 0);
  assert.equal(cli("check", fresh).status, 0);
  const a = cli("ask", "billing for the business tier", root, "--json");
  assert.equal(JSON.parse(a.stdout)[0].file, join("projects", "launch.md"));
  assert.match(cli("ask", "quantum chromodynamics", root).stdout, /do not cover this/);
  for (const [args, want] of [
    [["ask"], /needs a "<question>"/],
    [["digest", "monthly", root], /daily or weekly/],
    [["digest", "daily", root, "--date", "29-11-2026"], /YYYY-MM-DD/],
    [["sync"], /unknown subcommand sync/],
  ]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, want);
  }
});

test("review fixes: attachments, path links, bad escapes, outside links, a missing folder, speed", () => {
  const root = vault();
  mkdirSync(join(root, "files"));
  writeFileSync(join(root, "files", "pic.png"), "png");
  writeFileSync(
    join(root, "notes", "links.md"),
    `${note("Link kinds", "2026-11-20", "Every kind of link.")}\n![a picture](../files/pic.png) [the folder](../files/) [[notes/pricing-tiers]] [[pic.png]]\n[bad escape](100%.md) [outside](../../../outside.md)\n<!-- [[inside-a-comment]] -->\n\`\`\`\n[[inside-code]]\n\`\`\`\n`,
  );
  const broken = check(root, { now: NOW }).findings.filter(
    (f) => f.file === join("notes", "links.md") && f.rule === "broken-link",
  );
  assert.deepEqual(
    broken.map((f) => f.message),
    [
      "links to 100%.md, which does not exist",
      "links to ../../../outside.md, which is outside the vault",
    ],
  );
  assert.throws(() => check(join(root, "no-such-folder")), /not a folder/);
  assert.throws(() => digest("daily", root, { date: "2026-99-99" }), /not a date/);

  // 400 notes of 300 words, nothing filed on the day: the digest stays fast.
  const big = mkdtempSync(join(tmpdir(), "forge-vault-"));
  mkdirSync(join(big, "notes"));
  const words = Array.from({ length: 900 }, (_, i) => `word${i}`);
  for (let i = 0; i < 400; i++)
    writeFileSync(
      join(big, "notes", `n${i}.md`),
      `${fm(`Note ${i}`, "2026-01-01")}${Array.from({ length: 300 }, (_, k) => words[(i * 7 + k * 13) % 900]).join(" ")}\n`,
    );
  const started = Date.now();
  digest("daily", big, { date: "2026-11-01" });
  assert.ok(Date.now() - started < 5000, `digest took ${Date.now() - started} ms`);
});

// Ratchets: counts over src/ that may only move one way. Each metric has its own JSON file
// under test/ratchets/ ({metric, rule, direction, value, recorded}) so parallel changes do
// not conflict. "max" = the measured value must not exceed `value`; "min" = must not fall
// below it. The test writes nothing: changing a value is a reviewed edit to a JSON file.
// The counting rules are textual and deterministic; the `rule` field in each JSON file is
// the same rule in words.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Without a .git folder (a source archive) there is no list of tracked files to count over.
let srcFiles = [];
let skip = false;
try {
  srcFiles = execFileSync("git", ["ls-files", "src"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: "pipe",
  })
    .split("\n")
    .filter(Boolean);
} catch (err) {
  // Only "this is not a checkout" skips. Any other git failure must fail loudly, or a CI
  // container that refuses the checkout would turn every ratchet into a silent pass.
  if (!/not a git repository/i.test(String(err?.stderr ?? err?.message ?? ""))) throw err;
  skip = "not a git repository (no .git); skipped";
}
const textCache = new Map();
/** A tracked file deleted locally without `git rm` reads as empty instead of throwing. */
const text = (f) => {
  if (!textCache.has(f)) {
    let t = "";
    try {
      t = readFileSync(join(ROOT, f), "utf8");
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    textCache.set(f, t);
  }
  return textCache.get(f);
};
const jsFiles = srcFiles.filter((f) => /\.(js|mjs)$/.test(f));

/** Each measure returns {value, files} where files lists what contributed to the count. */
const measures = {
  "readjson-definitions": () => {
    const re = /\b(?:function\s+readJson|(?:const|let|var)\s+readJson\s*=)/g;
    const files = [];
    let value = 0;
    for (const f of srcFiles) {
      const n = (text(f).match(re) || []).length;
      if (n) files.push(`${f} (${n})`);
      value += n;
    }
    return { value, files };
  },

  "git-spawn-files": () => {
    // Either an argv-style call whose program is the literal "git", or a shell-style call
    // whose command string starts with "git ". A call through a variable is invisible here.
    const re =
      /\b(?:spawnSync|execFileSync|execFile|spawn)\s*\(\s*["']git["']|(?<![.\w])(?:execSync|exec)\s*\(\s*["'`]git\s/;
    const files = srcFiles.filter((f) => re.test(text(f)));
    return { value: files.length, files };
  },

  "dir-walkers": () => {
    // A top-level function whose opening line ends in "{" and whose body runs to the next
    // line starting with "}".
    const head =
      /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*(\w+)\s*\([^\n]*\{$|const\s+(\w+)\s*=\s*(?:async\s*)?(?:function\b[^\n]*|\([^)\n]*\)\s*=>\s*)\{$)/gm;
    const files = [];
    for (const f of jsFiles) {
      const t = text(f);
      head.lastIndex = 0;
      for (let m = head.exec(t); m; m = head.exec(t)) {
        const name = m[1] || m[2];
        const end = t.indexOf("\n}", m.index);
        // The body starts AFTER the opening line, so the definition itself is never counted
        // as a call: `function walk(d) {` and `const walk = (d) => {` are treated alike.
        const body = t.slice(m.index + m[0].length, end < 0 ? t.length : end);
        if (!/\breaddir(?:Sync)?\(/.test(body)) continue;
        const recurses = new RegExp(`\\b${name}\\s*\\(`).test(body);
        const loops = /\b(?:stack|queue|todo|pending|dirs)\b\s*\.(?:pop|shift)\(/.test(body);
        if (recurses || loops) {
          files.push(`${f} (${name})`);
          break;
        }
      }
    }
    return { value: files.length, files };
  },

  "token-estimators": () => {
    const division = /(?:length|byteLength|bytes)\b[^;]*\/\s*(?:3\.5|3\.6|3|4)(?![\d.])/;
    const hits = [];
    for (const f of srcFiles) {
      const lines = text(f).split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(?:\/\/|\/\*|\*|desc:|usage:)/.test(line)) return;
        if (!division.test(line)) return;
        if (!/token/i.test(lines.slice(Math.max(0, i - 2), i + 1).join("\n"))) return;
        hits.push(`${f}:${i + 1}`);
      });
    }
    return { value: hits.length, files: hits };
  },

  "empty-catches": () => {
    const skip = new Set(["src/cortex_hook_main.js", "src/cortex_hook.js", "src/hosts.js"]);
    // Empty means nothing but whitespace and comments between the braces. The block-comment
    // part stops at the FIRST `*/`, so a comment followed by code is never taken for empty,
    // and a line comment must run to its newline, so `//…//…` has exactly one way to match
    // (the open-ended form backtracked exponentially on `catch{` + many `//`).
    const re = /catch\s*(?:\([^)]*\))?\s*\{(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)*\}/g;
    const files = [];
    let value = 0;
    for (const f of srcFiles) {
      if (skip.has(f)) continue;
      const n = (text(f).match(re) || []).length;
      if (n) files.push(`${f} (${n})`);
      value += n;
    }
    return { value, files };
  },

  "strict-commands": async () => {
    const { COMMANDS } = await import(pathToFileURL(join(ROOT, "src/commands.js")).href);
    const files = Object.entries(COMMANDS)
      .filter(([, v]) => v && typeof v === "object" && v.strict === true)
      .map(([name]) => name);
    return { value: files.length, files };
  },

  "largest-file-lines": () => {
    const sizes = srcFiles
      .map((f) => [f, text(f).replace(/\n$/, "").split("\n").length])
      .sort((a, b) => b[1] - a[1]);
    return { value: sizes[0][1], files: sizes.slice(0, 3).map(([f, n]) => `${f} (${n})`) };
  },
};

test("the empty-catch rule counts the right shapes and stays fast on hostile input", () => {
  const count = (src) => {
    textCache.set("probe.js", src);
    const files = srcFiles;
    srcFiles = ["probe.js"];
    try {
      return measures["empty-catches"]().value;
    } finally {
      srcFiles = files;
      textCache.delete("probe.js");
    }
  };
  assert.equal(count("try {} catch {}\ntry {} catch (e) {}"), 2);
  assert.equal(count("try {} catch {\n  // ignore\n}\ntry {} catch { /* why */ }"), 2);
  assert.equal(count("try {} catch { /* a */ cleanup(); }"), 0);
  assert.equal(count("try {} catch { // x\n  log(e);\n}"), 0);
  const started = Date.now();
  assert.equal(count(`catch{${"//".repeat(40)}`), 0);
  assert.ok(Date.now() - started < 1000, "no exponential backtracking");
});

for (const [name, measure] of Object.entries(measures)) {
  test(`ratchet: ${name}`, { skip }, async () => {
    const rec = JSON.parse(readFileSync(join(ROOT, "test/ratchets", `${name}.json`), "utf8"));
    assert.equal(rec.metric, name, "metric name must match the file name");
    assert.ok(rec.direction === "max" || rec.direction === "min", "direction is max or min");
    assert.ok(Number.isInteger(rec.value), "value is an integer");
    assert.ok(typeof rec.rule === "string" && rec.rule.length > 0, "rule is written in words");
    assert.match(rec.recorded, /^\d{4}-\d{2}-\d{2}$/);

    const { value, files } = await measure();
    const ok = rec.direction === "max" ? value <= rec.value : value >= rec.value;
    const shown = files.slice(0, 15).join(", ");
    assert.ok(
      ok,
      `ratchet "${name}": recorded ${rec.value} (${rec.direction}), measured ${value}. ` +
        `Rule: ${rec.rule} Counted in: ${shown}${files.length > 15 ? ", ..." : ""}`,
    );
  });
}

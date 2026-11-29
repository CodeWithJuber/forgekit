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

const srcFiles = execFileSync("git", ["ls-files", "src"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const textCache = new Map();
const text = (f) => {
  if (!textCache.has(f)) textCache.set(f, readFileSync(join(ROOT, f), "utf8"));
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
    const re = /\b(?:spawnSync|execFileSync|execFile|spawn)\s*\(\s*["']git["']/;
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
        const body = t.slice(m.index, end < 0 ? t.length : end);
        if (!/\breaddir(?:Sync)?\(/.test(body)) continue;
        const recurses = (body.match(new RegExp(`\\b${name}\\s*\\(`, "g")) || []).length > 1;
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
    const re = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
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

for (const [name, measure] of Object.entries(measures)) {
  test(`ratchet: ${name}`, async () => {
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

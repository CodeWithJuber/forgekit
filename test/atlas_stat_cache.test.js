// The atlas stat cache (intent/2026-11-30-atlas-stat-cache): a file whose size and mtime match
// the cache is neither read nor hashed, by build() or by isStale(), unless its mtime is within
// 2 s of the build. Reads are counted through the `read` option both functions take; a file is
// only ever hashed after it is read, so a read count of zero is a hash count of zero.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { build, indexedText, isStale, load } from "../src/atlas.js";

// Whole seconds, three days back: far outside the 2 s window, and the same timestamp every time
// it is set again (a fractional value could round differently on the way to the file system).
const OLD = Math.floor(Date.now() / 1000) - 3 * 86400;

const FILES = {
  "src/a.js": "import { helper } from './b.js';\nexport function alpha(x) { return helper(x); }\n",
  "src/b.js": "export function helper(x) { return x + 1; }\n",
  "tool.py": "def load_config():\n    return 1\n",
  "GUIDE.md": "# guide\n\nThe `alpha` function lives in [a](src/a.js).\n",
  "deploy.yml": "run: node src/a.js\n",
};
const COUNT = Object.keys(FILES).length;
// Same length as FILES["src/b.js"]: only the mtime can tell the edit apart.
const B_EDITED = FILES["src/b.js"].replace("x + 1", "x + 2");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "forge-atlas-stat-"));
  for (const [rel, text] of Object.entries(FILES)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    utimesSync(path, OLD, OLD);
  }
  return root;
}

/** A `read` that records every path it is asked for, as a repo-relative POSIX path. */
function counter(root) {
  /** @type {string[]} */
  const paths = [];
  const read = (/** @type {string} */ p) => {
    paths.push(relative(root, p).replaceAll("\\", "/"));
    return readFileSync(p, "utf8");
  };
  return { read, paths };
}

const atlasBytes = (root) => readFileSync(join(root, ".forge", "atlas.json"));
const cacheFile = (root) => join(root, ".forge", "atlas.cache.json");

test("FR-003: an unchanged rebuild and isStale() read no file; after one edit only that file is read", () => {
  const root = fixture();
  const cold = counter(root);
  build({ root, read: cold.read });
  assert.equal(cold.paths.length, COUNT, "a cold build reads every file");

  const warm = counter(root);
  const atlas = build({ root, read: warm.read });
  assert.deepEqual(warm.paths, [], "an unchanged rebuild reads nothing");
  const check = counter(root);
  assert.equal(isStale(root, atlas, { read: check.read }), false);
  assert.deepEqual(check.paths, [], "isStale() on an unchanged tree reads nothing");

  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD + 60, OLD + 60);
  const seen = counter(root);
  assert.equal(isStale(root, atlas, { read: seen.read }), true, "the edit makes the atlas stale");
  assert.deepEqual(seen.paths, ["src/b.js"], "isStale() reads only the file whose stat changed");

  const edit = counter(root);
  const after = build({ root, read: edit.read });
  assert.deepEqual(edit.paths, ["src/b.js"], "the rebuild reads exactly the edited file");
  assert.equal(indexedText(after, "src/b.js", B_EDITED), true, "the edit is indexed");
  const again = counter(root);
  assert.equal(isStale(root, after, { read: again.read }), false);
  assert.deepEqual(again.paths, [], "and the next check reads nothing again");
});

test("FR-001: the cache records each file's size and mtime", () => {
  const root = fixture();
  build({ root });
  const lines = readFileSync(cacheFile(root), "utf8").split("\n");
  assert.equal(lines.length, 2, "a stat-table line, then the per-file entries");
  const { stats } = JSON.parse(lines[0]);
  for (const rel of Object.keys(FILES)) {
    const st = statSync(join(root, rel));
    assert.equal(stats[rel]?.size, st.size, `${rel} size`);
    assert.equal(stats[rel]?.mtimeMs, st.mtimeMs, `${rel} mtime`);
  }
});

test("FR-001: a same-size edit that keeps an mtime within 2 s of the build is re-hashed", () => {
  const root = fixture();
  const b = join(root, "src/b.js");
  // What a file system with 1 s mtime steps leaves after an edit in the same second as the
  // build: the new content under the old size and the old mtime.
  const recent = new Date(Date.now() - 500);
  utimesSync(b, recent, recent);
  const atlas = build({ root });
  writeFileSync(b, B_EDITED);
  utimesSync(b, recent, recent);

  const check = counter(root);
  assert.equal(isStale(root, atlas, { read: check.read }), true, "isStale() sees the edit");
  assert.deepEqual(check.paths, ["src/b.js"]);
  const rebuild = counter(root);
  const after = build({ root, read: rebuild.read });
  assert.deepEqual(rebuild.paths, ["src/b.js"], "only the file inside the window is re-hashed");
  assert.equal(indexedText(after, "src/b.js", B_EDITED), true, "the edit is indexed");
});

test("FR-001 stated limit: a same-size edit that restores an old mtime is not seen until the file changes again", () => {
  const root = fixture();
  const atlas = build({ root });
  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD, OLD); // `touch -d` back to the old time after the edit

  assert.equal(isStale(root, atlas), false, "size and mtime match outside the window");
  const missed = build({ root });
  assert.equal(indexedText(missed, "src/b.js", B_EDITED), false, "the old content stays indexed");

  utimesSync(b, OLD + 60, OLD + 60);
  assert.equal(isStale(root, missed), true, "the next mtime change is seen");
  assert.equal(indexedText(build({ root }), "src/b.js", B_EDITED), true);
});

test("FR-002: atlas.json from a rebuild is byte-identical to a cold build of the same tree", () => {
  const root = fixture();
  build({ root });
  const cold = atlasBytes(root);
  const warm = counter(root);
  build({ root, read: warm.read });
  assert.deepEqual(warm.paths, [], "every file came from the cache");
  assert.ok(atlasBytes(root).equals(cold), "unchanged rebuild = cold build, byte for byte");

  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD + 60, OLD + 60);
  build({ root });
  const incremental = atlasBytes(root);
  rmSync(join(root, ".forge"), { recursive: true, force: true });
  build({ root });
  assert.ok(
    atlasBytes(root).equals(incremental),
    "rebuild after an edit = cold build of the result",
  );
});

test("FR-004: isStale() still compares by content when its atlas is older than the cache", () => {
  const root = fixture();
  const old = build({ root });
  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD + 60, OLD + 60);
  build({ root }); // the cache now holds the new stat and hash of src/b.js
  assert.equal(isStale(root, old), true, "the older atlas does not match the tree");
  assert.equal(isStale(root, load(root)), false, "the atlas on disk does");
  rmSync(join(root, "tool.py"));
  assert.equal(isStale(root, load(root)), true, "a deleted file is still stale");
});

test("FR-005: a cache from before the stat table is accepted, re-hashed once, then skipped", () => {
  const root = fixture();
  build({ root });
  const before = atlasBytes(root);
  // The format before this change: the per-file entries alone, on one line. A marker symbol in
  // one entry shows the rebuild reused the old extraction instead of discarding the cache.
  const entries = JSON.parse(readFileSync(cacheFile(root), "utf8").split("\n")[1]);
  const marker = { ...entries.entries["src/b.js"].data.symbols[0], name: "fromOldCache" };
  entries.entries["src/b.js"].data.symbols.push(marker);
  writeFileSync(cacheFile(root), JSON.stringify(entries));

  const check = counter(root);
  assert.equal(isStale(root, load(root), { read: check.read }), false, "the answer is unchanged");
  assert.equal(check.paths.length, COUNT, "without a stat table every file is hashed");

  const once = counter(root);
  const atlas = build({ root, read: once.read });
  assert.equal(once.paths.length, COUNT, "every entry is re-hashed once");
  assert.ok(
    atlas.symbols.some((s) => s.name === "fromOldCache"),
    "the old cache's extraction was reused",
  );
  const next = counter(root);
  build({ root, read: next.read });
  assert.deepEqual(next.paths, [], "the stat data is recorded for the next build");

  // Without the marker the output is the same as before the cache was rewritten.
  rmSync(join(root, ".forge"), { recursive: true, force: true });
  build({ root });
  assert.ok(atlasBytes(root).equals(before));
});

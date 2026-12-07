// The atlas stat cache (intent/2026-11-30-atlas-stat-cache): a file whose size, mtime, ctime and
// inode match the cache is neither read nor hashed, by build() or by isStale(), unless its mtime
// or ctime is within 2 s of the build that recorded them. Reads are counted through the `read`
// option both functions take; a file is only ever hashed after it is read, so a read count of
// zero is a hash count of zero. Writing a fixture sets every ctime to "now", which no test can
// move back, so builds that must skip reads take their start from LATER: a clock 5 s ahead.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { build, indexedText, isStale, load } from "../src/atlas.js";
import { BRAND } from "../src/brand.js";

// Whole seconds, three days back: far outside the 2 s window, and the same timestamp every time
// it is set again (a fractional value could round differently on the way to the file system).
const OLD = Math.floor(Date.now() / 1000) - 3 * 86400;
const LATER = () => Date.now() + 5000;

const FILES = {
  "src/a.js": "import { helper } from './b.js';\nexport function alpha(x) { return helper(x); }\n",
  "src/b.js": "export function helper(x) { return x + 1; }\n",
  "tool.py": "def load_config():\n    return 1\n",
  "GUIDE.md": "# guide\n\nThe `alpha` function lives in [a](src/a.js).\n",
  "deploy.yml": "run: node src/a.js\n",
};
const COUNT = Object.keys(FILES).length;
// Same length as FILES["src/b.js"]: only the stat times or the inode can tell the edit apart.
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

const atlasBytes = (root) => readFileSync(join(root, BRAND.dir, "atlas.json"));
const cacheFile = (root) => join(root, BRAND.dir, "atlas.cache.json");

test("FR-003: an unchanged rebuild and isStale() read no file; after one edit only that file is read", () => {
  const root = fixture();
  const cold = counter(root);
  build({ root, read: cold.read, now: LATER });
  assert.equal(cold.paths.length, COUNT, "a cold build reads every file");

  const warm = counter(root);
  const atlas = build({ root, read: warm.read, now: LATER });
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
  const after = build({ root, read: edit.read, now: LATER });
  assert.deepEqual(edit.paths, ["src/b.js"], "the rebuild reads exactly the edited file");
  assert.equal(indexedText(after, "src/b.js", B_EDITED), true, "the edit is indexed");
  const again = counter(root);
  assert.equal(isStale(root, after, { read: again.read }), false);
  assert.deepEqual(again.paths, [], "and the next check reads nothing again");
});

test("FR-001: the cache records each file's size, mtime, ctime and inode", () => {
  const root = fixture();
  build({ root });
  const lines = readFileSync(cacheFile(root), "utf8").split("\n");
  assert.equal(lines.length, 2, "a stat-table line, then the per-file entries");
  const { stats } = JSON.parse(lines[0]);
  for (const rel of Object.keys(FILES)) {
    const st = statSync(join(root, rel));
    assert.equal(stats[rel]?.size, st.size, `${rel} size`);
    assert.equal(stats[rel]?.mtimeMs, st.mtimeMs, `${rel} mtime`);
    assert.equal(stats[rel]?.ctimeMs, st.ctimeMs, `${rel} ctime`);
    assert.equal(stats[rel]?.ino, st.ino, `${rel} inode`);
  }
});

test("FR-001: a file changed within 2 s before the build that recorded it is re-hashed", () => {
  const root = fixture(); // every ctime is "now"
  build({ root });
  const inside = counter(root);
  assert.equal(isStale(root, load(root), { read: inside.read }), false);
  assert.equal(inside.paths.length, COUNT, "every ctime is inside the window: all are read");

  const rebuild = counter(root);
  build({ root, read: rebuild.read, now: LATER });
  assert.equal(rebuild.paths.length, COUNT, "the stats it recorded were inside the window too");
  const outside = counter(root);
  assert.equal(isStale(root, load(root), { read: outside.read }), false);
  assert.deepEqual(outside.paths, [], "recorded 5 s later, the same stats are trusted");
});

test("FR-001: a stat equal to the recorded one is not trusted inside the window", () => {
  // What a file system with 1 s time steps leaves after an edit in the same step as the build:
  // new content under the size, times and inode the build recorded. Here the edit is made first
  // and the cache is given its stat, which is the same state.
  const root = fixture();
  const atlas = build({ root, now: LATER });
  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  const st = statSync(b);
  const [head, entries] = readFileSync(cacheFile(root), "utf8").split("\n");
  const table = JSON.parse(head);
  const recorded = table.stats["src/b.js"];
  table.stats["src/b.js"] = { ...recorded, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };

  table.written = Date.now();
  writeFileSync(cacheFile(root), `${JSON.stringify(table)}\n${entries}`);
  const check = counter(root);
  assert.equal(isStale(root, atlas, { read: check.read }), true, "isStale() sees the edit");
  // Every fixture file is inside this window, so others may be read before src/b.js.
  assert.ok(check.paths.includes("src/b.js"), "the file is read, not taken from its stat");

  table.written = Date.now() + 5000;
  writeFileSync(cacheFile(root), `${JSON.stringify(table)}\n${entries}`);
  assert.equal(isStale(root, atlas), false, "outside the window the stat alone decides");
});

test("FR-001: a same-size edit that restores the old mtime is seen, because ctime moved", () => {
  const root = fixture();
  const atlas = build({ root, now: LATER });
  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD, OLD); // `touch -d`, `tar`, `cp -p` or `rsync -a` putting the old time back
  assert.equal(statSync(b).mtimeMs, OLD * 1000, "size and mtime are the recorded ones");

  const check = counter(root);
  assert.equal(isStale(root, atlas, { read: check.read }), true, "isStale() sees the edit");
  assert.deepEqual(check.paths, ["src/b.js"]);
  const rebuild = counter(root);
  const after = build({ root, read: rebuild.read, now: LATER });
  assert.deepEqual(rebuild.paths, ["src/b.js"]);
  assert.equal(indexedText(after, "src/b.js", B_EDITED), true, "the edit is indexed");
});

test("FR-001: a file replaced by a rename is seen even with the old size and mtime", () => {
  const root = fixture();
  // The replacement is written before the build, so its own times are as old as the others.
  const spare = mkdtempSync(join(tmpdir(), "forge-atlas-spare-"));
  const next = join(spare, "b.js");
  writeFileSync(next, B_EDITED);
  utimesSync(next, OLD, OLD);
  const atlas = build({ root, now: LATER });
  const b = join(root, "src/b.js");
  renameSync(next, b); // an editor's save-by-rename
  assert.notEqual(
    statSync(b).ino,
    JSON.parse(readFileSync(cacheFile(root), "utf8").split("\n")[0]).stats["src/b.js"].ino,
  );

  assert.equal(isStale(root, atlas), true, "a new inode is a changed file");
  assert.equal(indexedText(build({ root, now: LATER }), "src/b.js", B_EDITED), true);
});

test("FR-001: a recorded inode that differs is enough to re-read the file", () => {
  // On ext4 and tmpfs a rename also moves ctime, so the test above passes on ctime alone. Here
  // the stat table differs from the file in its inode only.
  const root = fixture();
  const atlas = build({ root, now: LATER });
  const [head, entries] = readFileSync(cacheFile(root), "utf8").split("\n");
  const table = JSON.parse(head);
  // -1, not +1: inode numbers above 2^53 (overlayfs xino, NTFS file ids) can round back.
  table.stats["src/b.js"].ino = -1;
  writeFileSync(cacheFile(root), `${JSON.stringify(table)}\n${entries}`);
  const check = counter(root);
  assert.equal(isStale(root, atlas, { read: check.read }), false, "the content is unchanged");
  assert.deepEqual(check.paths, ["src/b.js"], "but the file is read, not taken from its stat");
});

test("FR-002: atlas.json from a rebuild is byte-identical to a cold build of the same tree", () => {
  const root = fixture();
  build({ root, now: LATER });
  const cold = atlasBytes(root);
  const warm = counter(root);
  build({ root, read: warm.read, now: LATER });
  assert.deepEqual(warm.paths, [], "every file came from the cache");
  assert.ok(atlasBytes(root).equals(cold), "unchanged rebuild = cold build, byte for byte");

  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD + 60, OLD + 60);
  build({ root });
  const incremental = atlasBytes(root);
  rmSync(join(root, BRAND.dir), { recursive: true, force: true });
  build({ root });
  assert.ok(
    atlasBytes(root).equals(incremental),
    "rebuild after an edit = cold build of the result",
  );
});

test("FR-004: isStale() still compares by content when its atlas is older than the cache", () => {
  const root = fixture();
  // Outside the window, so the stat of src/b.js alone would say "unchanged": only the hash the
  // stat table pairs with it can tell that `old` indexed other content.
  const old = build({ root, now: LATER });
  const b = join(root, "src/b.js");
  writeFileSync(b, B_EDITED);
  utimesSync(b, OLD + 60, OLD + 60);
  build({ root, now: LATER }); // the cache now holds the new stat and hash of src/b.js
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
  const atlas = build({ root, read: once.read, now: LATER });
  assert.equal(once.paths.length, COUNT, "every entry is re-hashed once");
  assert.ok(
    atlas.symbols.some((s) => s.name === "fromOldCache"),
    "the old cache's extraction was reused",
  );
  const next = counter(root);
  build({ root, read: next.read, now: LATER });
  assert.deepEqual(next.paths, [], "the stat data is recorded for the next build");

  // A stat table from the first version of the cache had no ctime and no inode.
  const [head, rest] = readFileSync(cacheFile(root), "utf8").split("\n");
  const table = JSON.parse(head);
  for (const st of Object.values(table.stats)) {
    delete st.ctimeMs;
    delete st.ino;
  }
  writeFileSync(cacheFile(root), `${JSON.stringify(table)}\n${rest}`);
  const upgrade = counter(root);
  build({ root, read: upgrade.read, now: LATER });
  assert.equal(upgrade.paths.length, COUNT, "a stat without ctime and inode is never trusted");
  const settled = counter(root);
  build({ root, read: settled.read, now: LATER });
  assert.deepEqual(settled.paths, [], "and the next build records them");

  // Without the marker the output is the same as before the cache was rewritten.
  rmSync(join(root, BRAND.dir), { recursive: true, force: true });
  build({ root });
  assert.ok(atlasBytes(root).equals(before));
});

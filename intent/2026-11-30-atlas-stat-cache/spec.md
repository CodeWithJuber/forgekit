# Spec: Atlas stat cache

## Requirements

- **FR-001**: The atlas cache also records each file's size, modification time (mtime), change time (ctime) and inode. On a rebuild, a file whose size, mtime, ctime and inode all match its cache entry is neither read nor hashed, unless its mtime or ctime is within 2 seconds of the moment the cache was written: such a file is re-hashed, because on file systems that store times in 1 or 2 second steps an edit in the same step as the build keeps the old times. The 2-second window is hand-set, and the code says so in a comment. A same-size edit that puts the old mtime back is seen, because ctime moved; a file replaced by a rename is seen, because its inode differs.
- **FR-002**: An unchanged rebuild writes an `atlas.json` byte-identical to a cold build of the same tree; a test compares the bytes.
- **FR-003**: On a fixture repository whose files have mtimes well in the past (set with `fs.utimesSync`), an unchanged rebuild reads or hashes zero source files, and after one file's content and mtime change, exactly one file is read; a test counts the reads through the `read` option of `build()`.
- **FR-004**: `isStale()` uses the same stat check, so on an unchanged tree it reads no source file and does not parse the per-file cache entries; its answer is unchanged in every case the existing atlas tests cover.
- **FR-005**: A cache file written before this change (no stat table), or with a stat table that has no ctime or inode, is still accepted: its entries are re-hashed once, their extraction is reused when the hash matches, and the next build records the stat data.
- **FR-006**: `node bench/atlas_stale.mjs` prints, for this repository, the median of 7 runs (after 1 warmup) of a cold build, an unchanged rebuild and `isStale()`.

## Design

All code changes are in `src/atlas.js`.

**Where the stat data lives.** `.forge/atlas.cache.json` gets a first line, the stat table:
`{"version":V,"written":T,"stats":{"<file>":{"size":…,"mtimeMs":…,"ctimeMs":…,"ino":…,"hash":"…"}}}`. The second
line is the cache as it is today, `{"version":V,"entries":{…}}`. JSON text never contains a raw
newline, so the first newline ends the stat table. A cache without that line is the old
single-line format.

**Where the stat comes from.** The walk in `inventory()` already calls `statSync` on every entry;
it now keeps the result next to each file path, so `build()` does not stat a file twice. That
stat is taken before the file is read.

**The window.** `written` is the time the build started, taken before the walk. A file may be
taken as unchanged only when its size, `mtimeMs`, `ctimeMs` and `ino` equal the recorded ones and
the later of its mtime and ctime is more than 2000 ms before `written` (`RACY_MS`, hand-set: FAT
stores times in 2 s steps, ext3 and HFS+ in 1 s steps). A program can set mtime (`touch -d`,
`tar`, `cp -p`, `rsync -a`) but, on POSIX systems, not ctime, and every write or `utimes` call
moves ctime, so a content change shows in ctime even when the old mtime is put back. A rename over the file
(`mv`, an editor's save-by-rename) gives it a different inode. `build()` takes an optional
`now()` for its start time, so tests do not have to wait 2 s after writing a fixture, whose
ctimes are always "now". Every other file is read and hashed as before, and its extraction is reused
when the hash matches the cache entry, as today.

**`build()`** reads the whole cache as before (it needs the entries), then for each file either
reuses the entry (stat match outside the window, and the stat table's hash equals the entry's
hash) or reads, hashes and, if needed, extracts. It writes the two-line cache. `atlas.json` is
built from the same per-file data in the same order, so it does not change.

**`isStale()`** reads only the first line of the cache, through a file descriptor in 64 KB
chunks, and gives up after the first chunk when the file does not start with the new header
(an old or other-version cache), so it never parses the per-file entries. For each indexed file
it calls `statSync`; a missing file is stale as before. It skips the read only when the stat
matches outside the window AND the stat table's hash equals the `fileHashes` entry of the atlas
it was given, so an atlas older than the cache is still compared by content. The inventory walk
that finds added or removed files is unchanged.

**The seam for counting reads.** `build()` and `isStale()` take an optional `read(path)` that
returns a file's text; the default is `readFileSync(path, "utf8")`. This matches the injected
`run` and `verify` of `impact()`. Existing callers pass nothing and behave as before.

**Benchmark.** `bench/atlas_stale.mjs` copies the repository to a temporary folder the way
`bench/bench.mjs` does (without `node_modules`, `bench/` and dot-entries) but keeps the
timestamps, then prints median and max per row. It writes nothing into the repository.

## Areas of concern

- **Stated limit.** A file system that reports stale or constant times (some NFS attribute caching, some FUSE mounts) can hide an edit until the file changes again. So can a Windows program that sets the NTFS change time back after an edit (`SetFileInformationByHandle`); POSIX has no call that sets ctime. Deleting `.forge/atlas.cache.json` forces a full re-read. A test pins that a stat equal to the recorded one is trusted outside the window, so a change to that rule is deliberate.
- **Clock skew.** The window compares file times with the process clock. On a network file system whose clock runs more than 2 s behind, an edit in the same time step as the build can be missed, as in the limit above.
- **ctime moves without a content change** (`chmod`, `chown`, a new hard link). Such a file is read and hashed once more; the answer stays right.
- **Cache format.** An older forgekit that reads the new two-line cache fails to parse it and does a cold build (only after a downgrade). The new code reads the old format (FR-005).
- **Cost of the stat table.** Parsing the whole 23.7 MB cache in `isStale()` would take about 740 ms, more than today's 283 ms; that is why the table is a separate first line that `isStale()` reads on its own (180 KB for 1240 files, measured).
- **Unreadable file.** `chmod 000` moves ctime, so the next build reads the file, fails, and drops it, as before this change.
- **Racy files after a fresh checkout.** Files written within 2 s of a build are re-hashed on the next check; that costs one read each, never a wrong answer.

## Clarifications

- 2026-11-30: Q where does the stat data live → A in `.forge/atlas.cache.json`, on its own first line. Not in the per-file entries, because `isStale()` would then parse the whole cache (see "Cost of the stat table"). Not in `atlas.json`, which may be committed and must stay byte-identical. Not in a new file, because `.forge/.gitignore` lists `atlas.cache.json` and a new file would need a change to `src/gitignore.js`, outside this change.
- 2026-11-30: Q what is "the moment the cache was written" → A the time the build started, taken before the walk. It is never later than the write, so the window re-hashes every file the requirement names, and also a file edited while a long build runs (its stat was taken before it was read).
- 2026-11-30: Q how are reads counted → A through the optional `read` option of `build()` and `isStale()`; every read of a source file goes through it, and a file is hashed only after it is read.
- 2026-11-30 (review): Q the first version compared size and mtime only, so `touch -d`, `tar`, `cp -p` or `rsync -a` restoring an old mtime after a same-size edit hid the edit → A compare ctime and inode as well; ctime cannot be set by a program, and the inode changes on a rename over the file. A stat entry without them (from that first version) never matches, so those files are re-hashed once.

// Bounded, race-checked reads of one file inside a workspace. A leaf module (Node built-ins
// only) so the prompt hook, the verify gate, the test-integrity check and the harness config
// reader share one read path without importing each other.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

// The path must refer to ordinary bytes under the canonical root. A fixed-size read
// keeps the bound even when a different process appends to a file during the read.
export function readWorkspaceText(root, rel, maxBytes) {
  let fd;
  try {
    if (rel.split(/[\\/]/).includes("..") || isAbsolute(rel)) return null;
    const path = join(root, rel);
    if (realpathSync(path) !== path) return null;
    const before = lstatSync(path);
    if (!before.isFile() || before.size > maxBytes) return null;
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > maxBytes ||
      stat.dev !== before.dev ||
      stat.ino !== before.ino ||
      realpathSync(path) !== path
    )
      return null;
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!read) return null;
      offset += read;
    }
    const after = fstatSync(fd);
    return after.size === stat.size &&
      after.mtimeMs === stat.mtimeMs &&
      after.ctimeMs === stat.ctimeMs
      ? bytes.toString("utf8")
      : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

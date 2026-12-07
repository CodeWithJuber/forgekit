// Normalize a path to POSIX separators. Node's path.relative()/join() emit `\` on Windows,
// but the graph/atlas/scope layers use repo-relative paths as MAP KEYS, NODE IDS, and values
// compared against `/`-joined strings (in code and tests). Backslash keys silently miss those
// lookups on Windows. Canonicalizing to `/` makes every comparison portable; it's a no-op on
// POSIX (no `\` in the path) and safe on Windows (fs/join accept `/`).
export const toPosix = (p) => String(p).replaceAll("\\", "/");

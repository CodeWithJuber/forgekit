// forge release-check — what a build or publish folder would hand to everyone who downloads it.
// Read-only and offline: it walks the folder and reports, by path and count, what usually leaks
// in a release by accident. That means source maps that carry the original source
// (`sourcesContent`, including maps inlined as data URLs), `sourceMappingURL` lines that point at
// them, `.env` files, private keys and registry tokens, debug symbols, a `.git` folder, and
// secret-shaped strings in text files. It never prints a secret, only where one is.
import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { hasSecret } from "./secrets.js";

export const MAX_FILES = 20000;
const TEXT_CAP = 1_000_000; // bytes read from a text file for the secret scan
const MAP_CAP = 50_000_000; // a source map is read whole, up to this size
const TEXT_EXT = new Set(
  ".js .mjs .cjs .ts .jsx .tsx .css .html .htm .json .txt .md .yml .yaml .toml .ini .cfg .conf .xml .env .properties .sh .py .rb .php .go .java .kt .swift .svg".split(
    " ",
  ),
);
const SCRIPT_EXT = new Set([".js", ".mjs", ".cjs", ".css"]);
const DEBUG_EXT = new Set([".pdb", ".dwo", ".dwp", ".debug", ".sym"]);
const KEY_NAMES = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|key|p12|pfx|keystore|jks))$/i;
const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/;
const ENV_FILE = /^\.env(?:\..+)?$/i;
const ENV_EXAMPLE = /\.(?:example|sample|template|dist)$/i;
const TOKEN_RC = /^\.(?:npmrc|pypirc|netrc|yarnrc(?:\.yml)?)$/i;
const MAP_URL = /[#@]\s*sourceMappingURL\s*=\s*(\S+)/;

/** Up to `cap` bytes of a file, from its start, or (with `fromEnd`) its last `cap` bytes. */
function read(file, cap, fromEnd = false) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(cap, size);
    const buf = Buffer.alloc(len);
    let pos = 0;
    const start = fromEnd ? size - len : 0;
    while (pos < len) {
      const n = readSync(fd, buf, pos, len - pos, start + pos);
      if (!n) break;
      pos += n;
    }
    return buf.subarray(0, pos).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
const head = (file, cap) => read(file, cap);

/** How many original sources a source map (JSON text) carries in `sourcesContent`. */
export function embeddedSources(json) {
  try {
    const m = JSON.parse(json);
    const maps = Array.isArray(m.sections) ? m.sections.map((s) => s.map ?? {}) : [m];
    return maps.reduce(
      (n, x) =>
        n +
        (Array.isArray(x.sourcesContent)
          ? x.sourcesContent.filter((c) => typeof c === "string" && c.length).length
          : 0),
      0,
    );
  } catch {
    return -1;
  }
}

/**
 * Scan a release folder.
 * @param {string} dir
 * @param {{maxFiles?: number}} [o]
 */
export function releaseCheck(dir, { maxFiles = MAX_FILES } = {}) {
  /** @type {{level: "error"|"warn", kind: string, path: string, detail: string}[]} */
  const findings = [];
  const add = (level, kind, path, detail) => findings.push({ level, kind, path, detail });
  let files = 0;
  let truncated = false;
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch (err) {
      // The release folder itself must be readable; a folder inside it that is not is reported.
      if (d === dir) throw err;
      add("warn", "unreadable", `${relative(dir, d).split(sep).join("/")}/`, "could not be read");
      return;
    }
    for (const e of entries) {
      if (files >= maxFiles) {
        truncated = true;
        return;
      }
      const p = join(d, e.name);
      const rel = relative(dir, p).split(sep).join("/");
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (e.name === ".git") {
          add("warn", "git", `${rel}/`, "a .git folder ships the whole history");
          continue;
        }
        if (e.name === "node_modules") continue;
        if (/\.dSYM$/i.test(e.name)) {
          add("warn", "debug-symbols", `${rel}/`, "macOS debug symbols");
          continue;
        }
        walk(p);
        continue;
      }
      if (!e.isFile()) continue;
      files++;
      try {
        const name = e.name;
        const ext = extname(name).toLowerCase();
        const size = lstatSync(p).size;
        if (ENV_FILE.test(name) && !ENV_EXAMPLE.test(name))
          add("error", "env-file", rel, "an environment file; these usually hold credentials");
        if (KEY_NAMES.test(name) && !/\.pub$/i.test(name)) {
          const text = head(p, 4096);
          if (PRIVATE_KEY.test(text)) add("error", "private-key", rel, "a private key");
          else if (/\.(?:p12|pfx|keystore|jks)$/i.test(name))
            add("error", "private-key", rel, "a key store");
        }
        if (TOKEN_RC.test(name) && /_auth|token|password/i.test(head(p, 65536)))
          add("error", "registry-token", rel, "a registry or login file with a credential");
        if (DEBUG_EXT.has(ext)) add("warn", "debug-symbols", rel, "a debug symbol file");
        if (ext === ".map") {
          const n = size <= MAP_CAP ? embeddedSources(head(p, MAP_CAP)) : -1;
          if (n > 0) add("error", "source-map", rel, `carries the original source of ${n} file(s)`);
          else add("warn", "source-map", rel, "a source map (it reveals file paths and structure)");
        }
        if (SCRIPT_EXT.has(ext)) {
          const tail = read(p, 4096, true);
          const m = tail.match(MAP_URL);
          if (m) {
            const url = m[1].replace(/\*\/$/, "");
            const inline = url.match(/^data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)/);
            if (inline) {
              const n = embeddedSources(Buffer.from(inline[1], "base64").toString("utf8"));
              add(
                n > 0 ? "error" : "warn",
                "source-map",
                rel,
                n > 0
                  ? `an inline source map with the original source of ${n} file(s)`
                  : "an inline source map",
              );
            } else
              add(
                "warn",
                "source-map-url",
                rel,
                // Without its query or fragment: a signed URL's token is a secret too.
                `points at ${url.replace(/[?#].*$/, "").slice(0, 80)}`,
              );
          }
        }
        const textLike = TEXT_EXT.has(ext) || ENV_FILE.test(name) || TOKEN_RC.test(name);
        if (textLike && !findings.some((f) => f.path === rel && f.level === "error")) {
          const text = head(p, Math.min(size, TEXT_CAP));
          if (PRIVATE_KEY.test(text)) add("error", "private-key", rel, "contains a private key");
          else if (ext !== ".map" && hasSecret(text, { entropy: false }))
            add("error", "secret", rel, "contains a credential-shaped string");
        }
      } catch {
        // One file that cannot be read (permissions, a race) is reported, not fatal.
        add("warn", "unreadable", rel, "could not be read");
      }
    }
  };
  walk(dir);
  const counts = {
    error: findings.filter((f) => f.level === "error").length,
    warn: findings.filter((f) => f.level === "warn").length,
  };
  return { dir: basename(dir) || dir, files, truncated, findings, counts };
}

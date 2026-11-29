// forge cortex skills — the skills forge-cortex serves over MCP, in three shapes from one
// catalog: Agent Skills through the `io.modelcontextprotocol/skills` extension (skills/list,
// skills/get, files read with resources/read at skill://<name>/<path>), every file as a plain
// resource, and every skill as a prompt whose message is the SKILL.md body.
//
// The catalog is the package's own skills (global/tools/<name>/SKILL.md) followed by the
// repository's .claude/skills. Discovery and frontmatter come from skill_audit.js; this module
// adds what serving needs: the file manifest with sha256 digests and sizes computed from the
// bytes served, and a path rule that keeps every read inside its skill folder. A file whose
// real path leaves the folder (a symlink to elsewhere) is not in the manifest and is refused on
// read, as are `..`, empty and absolute segments. A skill folder must itself resolve inside the
// tree it was found in (the package for shipped skills, the repository for its own), so a
// symlinked folder cannot publish an arbitrary directory that happens to hold a SKILL.md.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative } from "node:path";
import { BRAND } from "./brand.js";
import { discoverSkills, parseSkillFile } from "./skill_audit.js";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
export const SKILL_SCHEME = "skill://";

// The extension's ceiling per skill, SKILL.md included. A larger skill is not served at all:
// a manifest must be complete, so it cannot be cut to fit.
export const MAX_SKILL_FILES = 512;
export const MAX_SKILL_BYTES = 16 * 1024 * 1024;
// skill_audit's folder walk stops at this many supporting files; reaching it means the walk may
// have been cut short, so the manifest could be incomplete.
const WALK_CAP = 500;
// Agent Skills names: lowercase letters and digits in hyphen-joined runs, at most 64 characters.
// Anything else cannot be the directory segment of a skill:// URI.
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const MIME = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".csv": "text/csv",
  ".xml": "application/xml",
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".ts": "text/x-typescript",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The bytes as text when they are valid UTF-8 without a NUL byte, else null (sent as a blob). */
function asText(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

const inside = (base, path) => {
  const rel = relative(base, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const realOrNull = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
};

const encodePath = (rel) => rel.split("/").map(encodeURIComponent).join("/");

/** "code-modernization" → "Code modernization": a display title when the frontmatter has none. */
const titleOf = (meta, name) =>
  String(meta.title ?? "").trim() ||
  name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, " ");

/**
 * The directories skills are served from, each with the tree a skill folder must resolve in.
 * @param {string} root the repository forge-cortex serves
 */
export function skillSources(root) {
  return [
    { dir: join(BRAND.root, "global", "tools"), base: BRAND.root },
    { dir: join(root, ".claude", "skills"), base: root },
  ];
}

/**
 * One file as it is served: its bytes, digest, size and type. Null when it cannot be read or
 * its real path leaves the skill folder.
 * @param {string} realDir the skill folder's real path
 * @param {string} path the file's path through the skill folder
 */
function servedFile(realDir, path) {
  const real = realOrNull(path);
  if (!real || !inside(realDir, real)) return null;
  let bytes;
  try {
    bytes = readFileSync(real);
  } catch {
    return null;
  }
  const text = asText(bytes);
  const type = MIME[extname(path).toLowerCase()];
  return {
    bytes,
    text,
    size: bytes.length,
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    mimeType: type ?? (text === null ? "application/octet-stream" : "text/plain"),
  };
}

/**
 * @typedef {{rel: string, uri: string, path: string, size: number, digest: string,
 *   mimeType: string}} ServedEntry
 * @typedef {{name: string, uri: string, dir: string, realDir: string,
 *   frontmatter: Record<string, string>, title: string, description: string, body: string,
 *   files: ServedEntry[]}} ServedSkill
 */

/**
 * Every skill forge-cortex serves, in catalog order. A name is served once: the package's
 * own skill wins over a repository skill of the same name, so a checkout cannot silently
 * replace a shipped skill under its URI.
 * @param {string} root
 * @param {{only?: string}} [opts] `only`: build just the skill of that name (one read needs one
 *   manifest, not the whole catalog's digests)
 * @returns {ServedSkill[]}
 */
export function servedSkills(root, { only } = {}) {
  /** @type {ServedSkill[]} */
  const out = [];
  const names = new Set();
  for (const { dir, base } of skillSources(root)) {
    const realBase = realOrNull(base);
    if (!realBase) continue;
    for (const skill of discoverSkills([dir])) {
      const realDir = realOrNull(skill.dir);
      if (!realDir || !inside(realBase, realDir)) continue;
      const main = servedFile(realDir, join(skill.dir, "SKILL.md"));
      if (!main || main.text === null) continue;
      // The frontmatter is parsed from the bytes served, so a host comparing it field by field
      // with the file it reads finds the same values.
      const { meta, body } = parseSkillFile(main.text);
      const name = String(meta.name ?? "").trim();
      const description = String(meta.description ?? "").trim();
      if (!NAME_RE.test(name) || name.length > 64 || !description || names.has(name)) continue;
      if (only !== undefined && name !== only) continue;
      if (skill.files.length >= WALK_CAP) continue;
      /** @type {ServedEntry[]} */
      const files = [
        {
          rel: "SKILL.md",
          uri: `${SKILL_SCHEME}${name}/SKILL.md`,
          path: join(skill.dir, "SKILL.md"),
          size: main.size,
          digest: main.digest,
          mimeType: main.mimeType,
        },
      ];
      let total = main.size;
      for (const f of skill.files) {
        const path = join(skill.dir, ...f.path.split("/"));
        const served = servedFile(realDir, path);
        if (!served) continue;
        total += served.size;
        files.push({
          rel: f.path,
          uri: `${SKILL_SCHEME}${name}/${encodePath(f.path)}`,
          path,
          size: served.size,
          digest: served.digest,
          mimeType: served.mimeType,
        });
      }
      if (files.length > MAX_SKILL_FILES || total > MAX_SKILL_BYTES) continue;
      names.add(name);
      out.push({
        name,
        uri: files[0].uri,
        dir: skill.dir,
        realDir,
        frontmatter: meta,
        title: titleOf(meta, name),
        description,
        body,
        files,
      });
    }
  }
  return out;
}

/** The skills/list (and skills/get) entry: the SKILL.md URI, its frontmatter and the manifest. */
export const skillEntry = (skill) => ({
  uri: skill.uri,
  frontmatter: { ...skill.frontmatter },
  resources: skill.files.map((f) => ({ uri: f.uri, digest: f.digest, size: f.size })),
});

/**
 * Split a skill:// URI into the skill name and a relative path, refusing anything that could
 * name a file outside the folder: `.`/`..`, empty segments (an absolute path), backslashes,
 * NUL, drive letters, a query or a fragment, also when percent-encoded.
 * @param {unknown} uri
 * @returns {{name: string, rel: string} | null}
 */
export function parseSkillUri(uri) {
  if (typeof uri !== "string" || uri.length > 4096 || !uri.startsWith(SKILL_SCHEME)) return null;
  const rest = uri.slice(SKILL_SCHEME.length);
  if (/[?#\\\0]/.test(rest)) return null;
  const [name, ...segments] = rest.split("/");
  if (!NAME_RE.test(name) || !segments.length) return null;
  const decoded = [];
  for (const segment of segments) {
    let d;
    try {
      d = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (!d || d === "." || d === ".." || /[/\\\0]/.test(d) || /^[A-Za-z]:/.test(d)) return null;
    decoded.push(d);
  }
  return { name, rel: decoded.join("/") };
}

/**
 * One served file's contents for resources/read, or null when the URI names no served file.
 * The manifest decides what exists; the real path is checked again at read time, so a file
 * swapped for an escaping symlink after listing is refused too.
 * @param {string} root
 * @param {unknown} uri
 */
export function readSkillResource(root, uri) {
  const parsed = parseSkillUri(uri);
  if (!parsed) return null;
  const [skill] = servedSkills(root, { only: parsed.name });
  const entry = skill?.files.find((f) => f.rel === parsed.rel);
  if (!entry) return null;
  const served = servedFile(skill.realDir, entry.path);
  if (!served) return null;
  return served.text === null
    ? { uri: entry.uri, mimeType: served.mimeType, blob: served.bytes.toString("base64") }
    : { uri: entry.uri, mimeType: served.mimeType, text: served.text };
}

/** Every served file as a resources/list entry. */
export const skillResources = (skills) =>
  skills.flatMap((s) =>
    s.files.map((f) => ({
      uri: f.uri,
      name: `${s.name}/${f.rel}`,
      ...(f.rel === "SKILL.md"
        ? { title: `${s.title} skill`, description: s.description }
        : { title: `${s.title} skill: ${f.rel}` }),
      mimeType: f.mimeType,
      size: f.size,
    })),
  );

export const SKILL_RESOURCE_TEMPLATES = [
  {
    uriTemplate: `${SKILL_SCHEME}{name}/{+path}`,
    name: "skill-file",
    title: "Skill file",
    description:
      "A file in one of the skills this server lists: SKILL.md or a supporting file named by its path inside the skill folder.",
  },
];

const TASK_ARGUMENT = {
  name: "task",
  description: "What you want done with this skill; appended to the instructions as the goal.",
  required: false,
};

/** Every skill as a prompts/list entry. */
export const skillPrompts = (skills) =>
  skills.map((s) => ({
    name: s.name,
    title: s.title,
    description: s.description,
    arguments: [TASK_ARGUMENT],
  }));

/**
 * The prompts/get result for one skill: one user message holding the SKILL.md body and, when a
 * task is given, that task as the goal. Null for a name no skill has.
 * @param {ServedSkill[]} skills
 * @param {string} name
 * @param {string} [task]
 */
export function skillPrompt(skills, name, task = "") {
  const skill = skills.find((s) => s.name === name);
  if (!skill) return null;
  const goal = String(task).trim();
  const body = skill.body.replace(/^\s*\n/, "").trimEnd();
  return {
    description: skill.description,
    messages: [
      {
        role: "user",
        content: { type: "text", text: goal ? `${body}\n\n## Goal\n\n${goal}\n` : `${body}\n` },
      },
    ],
  };
}

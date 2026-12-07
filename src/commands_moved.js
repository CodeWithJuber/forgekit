// Commands that left forgekit for a package of their own (ADR 0012, FR-005). A command is
// listed here from the start, but nothing is printed until the owner has published the
// package and set `published`, so forgekit never says a package exists before it does.
import { BRAND } from "./brand.js";

/**
 * @typedef {object} MovedEntry
 * @property {string} pkg npm package the command moved to.
 * @property {string} bin the package's executable name.
 * @property {string | null} published child version once published, else null.
 * @property {string | null} removeIn forgekit version that deletes the command (set with `published`).
 * @property {string | null} removed forgekit version that deleted it, null while it still exists.
 *   That release also deletes the child's `children/<name>/` folder: the child's own repository
 *   is its source from then on, and this entry stays for the pointer.
 */

/** @type {Readonly<Record<string, Readonly<MovedEntry>>>} */
export const MOVED = Object.freeze({
  appstore: Object.freeze({
    pkg: "@codewithjuber/appstore-check",
    bin: "appstore-check",
    published: null,
    removeIn: null,
    removed: null,
  }),
  "mail-audit": Object.freeze({
    pkg: "@codewithjuber/mail-audit",
    bin: "mail-audit",
    published: null,
    removeIn: null,
    removed: null,
  }),
});

/**
 * One stderr line for a command that still runs here but now also lives in its own package.
 * Null until the package is published, and again once the command has been removed.
 * @param {string} cmd
 * @param {Record<string, MovedEntry>} [table]
 * @returns {string | null}
 */
export function movedNotice(cmd, table = MOVED) {
  const e = Object.hasOwn(table, cmd) ? table[cmd] : undefined;
  if (!e?.published || e.removed) return null;
  return `\`${BRAND.cli} ${cmd}\` now lives in \`${e.pkg}\`; run \`npx ${e.pkg} …\`. It leaves ${BRAND.cli} in ${e.removeIn}.`;
}

/**
 * One line for a command that has been deleted, to print instead of "unknown command".
 * @param {string} cmd
 * @param {Record<string, MovedEntry>} [table]
 * @returns {string | null}
 */
export function movedPointer(cmd, table = MOVED) {
  const e = Object.hasOwn(table, cmd) ? table[cmd] : undefined;
  if (!e?.removed) return null;
  return `\`${BRAND.cli} ${cmd}\` left ${BRAND.cli} in ${e.removed}; run \`npx ${e.pkg} …\` instead.`;
}

/**
 * Problems in a moved-commands table, checked against the live command table.
 * @param {Record<string, MovedEntry>} table
 * @param {Record<string, unknown>} commands
 * @returns {string[]}
 */
export function checkMoved(table, commands) {
  const problems = [];
  for (const [name, e] of Object.entries(table)) {
    if (e.published && !e.removeIn) problems.push(`${name}: published is set but removeIn is not`);
    if (e.removed && !e.published) problems.push(`${name}: removed is set but published is not`);
    const present = Object.hasOwn(commands, name);
    if (!e.removed && !present) problems.push(`${name}: not removed, but it is not in COMMANDS`);
    if (e.removed && present)
      problems.push(`${name}: marked removed in ${e.removed}, but it is still in COMMANDS`);
  }
  return problems;
}

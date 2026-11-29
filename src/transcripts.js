// Claude Code's own session transcripts: one JSONL file per session under
// <config>/projects/<project-slug>/. The config folder is CLAUDE_CONFIG_DIR when set (as Claude
// Code itself reads it), else ~/.claude. The slug is the session's working directory with every
// character that is not a letter or digit turned into "-". Read-only; nothing is sent anywhere.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The folder that holds one sub-folder of transcripts per project. */
export function claudeProjectsDir(env = process.env, home = homedir()) {
  return join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
}

/** The transcript folder name Claude Code uses for a working directory. */
export const projectSlug = (cwd) => String(cwd).replace(/[^A-Za-z0-9]/g, "-");

/**
 * Call `fn(entry, {project, file})` for every parsed line of every transcript. `project`
 * keeps one project folder; `contains` skips lines without that substring before parsing
 * (the cheap prefilter the spend estimate relies on). Unreadable files and lines are skipped.
 * @param {(entry: any, where: {project: string, file: string}) => void} fn
 * @param {{dir?: string, project?: string, contains?: string}} [opts]
 * @returns {{sessions: number, found: boolean}}
 */
export function forEachTranscriptLine(fn, { dir = claudeProjectsDir(), project, contains } = {}) {
  if (!existsSync(dir)) return { sessions: 0, found: false };
  let sessions = 0;
  for (const p of readdirSync(dir)) {
    if (project && p !== project) continue;
    let files;
    try {
      files = readdirSync(join(dir, p));
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      sessions++;
      let text;
      try {
        text = readFileSync(join(dir, p, f), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line || (contains && !line.includes(contains))) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        fn(entry, { project: p, file: f });
      }
    }
  }
  return { sessions, found: true };
}

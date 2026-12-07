// squeeze rewrite (src/squeeze_rewrite.js): a plain command with a filter becomes
// `<squeeze> -- <command>`; pipelines, lists, redirections, quotes and the rest are left
// exactly as they were; the hosts' permission rules are read the way each host reads them; and
// `discover` finds in a session log what squeezing would have saved. The agent hook that
// applies the rewrite is tested in test/squeeze_hook.test.js.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commandLine } from "../src/brand.js";
import {
  claudeRuleMatches,
  discoverMissed,
  readOnlyLocal,
  renderDiscover,
  rewriteDecision,
} from "../src/squeeze_rewrite.js";
import { projectSlug } from "../src/transcripts.js";
import { FIXTURES } from "./_squeeze_fixtures.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The squeeze command line as typed here: after the CLI's name, or alone in the package. */
const SQ = commandLine("squeeze");
const tmp = (t, prefix = "squeeze-rw-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const fixture = (name) => /** @type {any} */ (FIXTURES.find((f) => f.name === name));

// ── which commands are rewritten ────────────────────────────────────────────────────────

test("rewriteDecision rewrites a plain command whose program has a filter", () => {
  for (const cmd of [
    "git status",
    "git diff --stat HEAD~3",
    "git log -20 --format=fuller",
    "cargo test --workspace",
    "npm install",
    "kubectl -n prod get pods",
    "ls -la src",
    "grep -rn TODO src",
    "terraform plan -out=plan.bin",
    "pytest -q tests/test_parser.py",
    "ls -lh src", // -h is human-readable here, not help
    "ls -h",
  ]) {
    const d = rewriteDecision(cmd);
    assert.equal(d.rewrite, `${SQ} -- ${cmd}`, cmd);
  }
  assert.equal(rewriteDecision("  git   status  ").rewrite, `${SQ} -- git status`);
});

test("rewriteDecision leaves pipelines, lists, redirections, subshells, quotes and env alone", () => {
  const cases = {
    "git status | head -5": /shell syntax/,
    "git log --oneline | grep fix": /shell syntax/,
    "git status && git diff": /shell syntax/,
    "git add . ; git commit -m wip": /shell syntax/,
    "npm test || true": /shell syntax/,
    "git log > out.txt": /shell syntax/,
    "cat < input.txt": /shell syntax/,
    "cargo build 2>&1": /shell syntax/,
    "(cd src && ls)": /shell syntax/,
    "ls $(pwd)": /shell syntax/,
    "echo `date`": /shell syntax/,
    "ls $HOME": /shell syntax/,
    'grep "foo bar" src': /shell syntax/,
    "grep 'needle' src": /shell syntax/,
    "ls *.js": /shell syntax/,
    "ls ~/src": /shell syntax/,
    "git status &": /shell syntax/,
    "git log\ngit status": /shell syntax/,
    "FOO=1 npm install": /environment assignment/,
    "./node_modules/.bin/jest": /program given by path/,
    [`${SQ} -- git status`]: /already squeezed/,
    "git log --help": /help flag/,
    "git log -h": /help flag/,
    "tail -f server.log": /streams or waits/,
    "kubectl logs -f web-1": /streams or waits/,
    "kubectl get pods -w": /streams or waits/,
    "docker logs --follow web": /streams or waits/,
    "git add -p": /streams or waits/,
    "git commit --interactive": /streams or waits/,
    psql: /interactive psql/,
    cat: /reads standard input/,
    "npm test": /no dedicated filter/,
    "rm -rf build": /no dedicated filter/,
    "": /empty/,
  };
  for (const [cmd, why] of Object.entries(cases)) {
    const d = rewriteDecision(cmd);
    assert.equal(d.rewrite, null, cmd);
    assert.match(d.reason, why, `${cmd}: ${d.reason}`);
  }
  // `git log --follow` follows renames; it does not stream.
  assert.ok(rewriteDecision("git log --follow src/a.js").rewrite);
  assert.ok(rewriteDecision("psql -c select").rewrite);
});

test("readOnlyLocal: local inspections only, nothing outside the project or that writes", () => {
  const yes = [
    "git status",
    "git log -5",
    "git diff HEAD~1",
    "ls -la src",
    "grep -rn TODO src",
    "cat README.md",
    "find . -name x.js",
    "tree -L 2",
  ];
  const no = [
    "git push",
    "npm install",
    "cat /etc/passwd",
    "cat ../other/secret.txt",
    "ls C:/Users",
    "git -c core.pager=less log",
    "git diff --output=patch.diff",
    "find . -name x -delete",
    "find . -exec rm {} ;",
    "rg --pre=./decode.sh secret",
    "tree -o listing.txt",
    "kubectl get pods",
    "npx eslint .",
  ];
  for (const c of yes) assert.equal(readOnlyLocal(c.split(" ")), true, c);
  for (const c of no) assert.equal(readOnlyLocal(c.split(" ")), false, c);
});

test("claudeRuleMatches follows Claude Code's Bash rule forms", () => {
  assert.equal(claudeRuleMatches(undefined, "anything"), true);
  assert.equal(claudeRuleMatches("git push:*", "git push origin main"), true);
  assert.equal(claudeRuleMatches("git push:*", "git push"), true);
  assert.equal(claudeRuleMatches("git push:*", "git pushx"), false);
  assert.equal(claudeRuleMatches("npm run test", "npm run test"), true);
  assert.equal(claudeRuleMatches("npm run test", "npm run test -- -u"), false);
  assert.equal(claudeRuleMatches("git * main", "git push origin main"), true);
});

// ── discover ────────────────────────────────────────────────────────────────────────────

/** One Claude Code session: Bash calls and their recorded results, as the CLI logs them. */
function sessionLog(calls) {
  const lines = [];
  calls.forEach(([command, stdout], i) => {
    lines.push(
      JSON.stringify({
        type: "assistant",
        sessionId: "s1",
        message: {
          id: `m${i}`,
          content: [{ type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command } }],
        },
      }),
    );
    if (stdout !== null)
      lines.push(
        JSON.stringify({
          type: "user",
          sessionId: "s1",
          message: {
            content: [{ type: "tool_result", tool_use_id: `toolu_${i}`, content: stdout }],
          },
          toolUseResult: { stdout, stderr: "", interrupted: false },
        }),
      );
  });
  lines.push(
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "done" }] } }),
  );
  return `${lines.join("\n")}\n`;
}

test("discover: finds the commands the hook would have rewritten and what squeezing them saves", (t) => {
  const home = tmp(t);
  // Claude Code names the folder after its own working directory: the real path, which is also
  // what the CLI below sees as its cwd when TMPDIR sits behind a symlink.
  const root = realpathSync.native(tmp(t, "squeeze-proj-"));
  const logs = join(home, ".claude", "projects", projectSlug(root));
  mkdirSync(logs, { recursive: true });
  writeFileSync(
    join(logs, "s1.jsonl"),
    sessionLog([
      ["git log -8", fixture("git log").raw],
      ["git diff", fixture("git diff").raw],
      ["git status | head -3", "On branch main\n"],
      [`${SQ} -- cargo test`, "ok\n"],
      ["npm test", "all good\n"],
      ["kubectl get pods", null],
    ]),
  );
  const r = discoverMissed({ roots: [root], home });
  assert.equal(r.bashCommands, 6);
  assert.equal(r.rewritable, 3);
  assert.equal(r.alreadySqueezed, 1);
  assert.equal(r.measured, 2);
  assert.ok(r.savedTokens > 600 && r.savedPct > 50, JSON.stringify(r));
  assert.deepEqual(
    r.commands.map((c) => c.cmd),
    ["git log", "git diff", "kubectl get"],
  );
  const text = renderDiscover(r);
  assert.match(
    text,
    /6 Bash commands in 1 sessions · 3 the hook would rewrite · 1 already squeezed/,
  );
  assert.match(text, /FORGE_SQUEEZE_HOOK=1/);
  // Without the hook (the standalone package), the report says to run them through squeeze.
  const plain = renderDiscover(r, { hook: false });
  assert.match(plain, /3 squeeze has a filter for · 1 already squeezed/);
  assert.ok(plain.endsWith(`Run them as \`${SQ} -- <command>\`.`), plain);
  assert.doesNotMatch(plain, /FORGE_SQUEEZE_HOOK/);
  assert.match(
    renderDiscover(discoverMissed({ roots: [tmp(t)], home })),
    /No Claude Code session logs/,
  );

  // Through the CLI, from the project folder.
  const RUNNER = `import { handleSqueeze } from ${JSON.stringify(new URL("../src/cli/squeeze.js", import.meta.url).href)};
await handleSqueeze(process.argv.slice(1));`;
  const cli = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", RUNNER, "squeeze", "discover", "--json"],
    {
      cwd: root,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
    },
  );
  assert.equal(cli.status, 0, cli.stderr);
  const j = JSON.parse(cli.stdout);
  assert.equal(j.rewritable, 3);
  assert.equal(j.savedTokens, r.savedTokens);
});

test("squeeze rewrite prints the rewritten command, or exits 1 when it is left alone", () => {
  const RUNNER = `import { handleSqueeze } from ${JSON.stringify(new URL("../src/cli/squeeze.js", import.meta.url).href)};
await handleSqueeze(process.argv.slice(1));`;
  const cli = (args) =>
    spawnSync(process.execPath, ["--input-type=module", "-e", RUNNER, "squeeze", ...args], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, PATH: `${process.env.PATH}${delimiter}` },
    });
  const yes = cli(["rewrite", "git status"]);
  assert.equal(yes.status, 0, yes.stderr);
  assert.equal(yes.stdout, `${SQ} -- git status\n`);
  const no = cli(["rewrite", "git status | head"]);
  assert.equal(no.status, 1);
  assert.equal(no.stdout, "");
  assert.match(no.stderr, /left alone: shell syntax/);
  const quoted = cli(["rewrite", 'grep "x y" src']);
  assert.equal(quoted.status, 1);
  const json = JSON.parse(cli(["rewrite", "git status && git diff", "--json"]).stdout);
  assert.equal(json.rewrite, null);
});

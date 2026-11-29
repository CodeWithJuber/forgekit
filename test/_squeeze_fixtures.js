// Realistic command output for the per-command squeeze filters (test/squeeze_filters.test.js).
// Each fixture is what the tool prints when piped (no TTY), written inline; `keep` lists the
// facts the squeezed text must still state, `drop` what it must no longer carry. The same set
// measures the savings quoted in the changelog.

const range = (n) => Array.from({ length: n }, (_, i) => i);
const hex = (i, len = 40) =>
  ((i + 1) * 2654435761).toString(16).padStart(8, "0").repeat(6).slice(0, len);

// ── git ─────────────────────────────────────────────────────────────────────────────────

const gitStatus = `On branch feature/parser
Your branch is ahead of 'origin/feature/parser' by 3 commits.
  (use "git push" to publish your local commits)

Changes to be committed:
  (use "git restore --staged <file>..." to unstage)
	modified:   src/parser/expression.js
	new file:   src/parser/lexer.js
	renamed:    src/old_tokens.js -> src/parser/tokens.js

Changes not staged for commit:
  (use "git add <file>..." to update what will be committed)
  (use "git restore <file>..." to discard changes in working directory)
	modified:   README.md
	modified:   src/cli.js
	deleted:    docs/legacy-grammar.md

Untracked files:
  (use "git add <file>..." to include in what will be committed)
	notes/parser-todo.md
	scratch/

`;

const authors = [
  "Ada Lovelace <ada@example.com>",
  "Grace Hopper <grace@example.com>",
  "Linus Torvalds <linus@example.com>",
];
const subjects = [
  "parser: handle trailing commas in argument lists",
  "lexer: emit a token for the optional chaining operator",
  "cli: print the failing rule id with --explain",
  "docs: describe the precedence table",
  "test: cover nested template literals",
  "fix: off-by-one in the column of an unterminated string",
  "chore: bump the fixture generator seed",
  "refactor: split the expression parser by precedence level",
];
const gitLog = subjects
  .map(
    (s, i) => `commit ${hex(i)}${i === 0 ? " (HEAD -> feature/parser, origin/feature/parser)" : ""}
Author: ${authors[i % 3]}
Date:   Mon Nov ${10 + i} 14:${String(10 + i).padStart(2, "0")}:07 2026 +0100

    ${s}

    The change keeps the public API as it was; callers that relied on the
    old behaviour get a deprecation warning for one release.

    Refs: #${400 + i}
`,
  )
  .join("\n");

const ctxLines = (from, n, prefix = "  ") =>
  range(n).map((i) => ` ${prefix}const step${from + i} = compute(${from + i}, options);`);
const gitDiff = [
  "diff --git a/src/parser/expression.js b/src/parser/expression.js",
  "index 83db48f..bf269f4 100644",
  "--- a/src/parser/expression.js",
  "+++ b/src/parser/expression.js",
  "@@ -40,13 +40,14 @@ export function parseExpression(tokens, options) {",
  ...ctxLines(40, 6),
  "-  const right = parseUnary(tokens, options);",
  "+  const right = parseUnary(tokens, { ...options, allowTrailingComma: true });",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: diff text of a JS template literal
  "+  if (!right) throw new SyntaxError(`expected an operand at ${tokens.position}`);",
  ...ctxLines(47, 6),
  "@@ -120,9 +121,9 @@ function precedenceOf(op) {",
  ...ctxLines(120, 4),
  "-    case '??': return 1;",
  "+    case '??': return 2;",
  ...ctxLines(125, 4),
  "diff --git a/src/parser/lexer.js b/src/parser/lexer.js",
  "new file mode 100644",
  "index 0000000..e69de29",
  "--- /dev/null",
  "+++ b/src/parser/lexer.js",
  "@@ -0,0 +1,3 @@",
  "+export function lex(source) {",
  "+  return [...tokenize(source)];",
  "+}",
  "diff --git a/package-lock.json b/package-lock.json",
  "index 1a2b3c4..5d6e7f8 100644",
  "--- a/package-lock.json",
  "+++ b/package-lock.json",
  "@@ -1,12 +1,12 @@",
  ...range(5).map((i) => `   "dep-${i}": "1.${i}.0",`),
  '-  "lodash": "4.17.20",',
  '+  "lodash": "4.17.21",',
  ...range(6).map((i) => `   "dep-${i + 5}": "2.${i}.0",`),
  "",
].join("\n");

const gitShow = `commit ${hex(42)}
Author: Grace Hopper <grace@example.com>
Date:   Tue Nov 18 09:12:44 2026 +0100

    fix: off-by-one in the column of an unterminated string

    The column was counted from 1 for the opening quote but from 0 for
    everything else, so the caret pointed one character too far left.

${gitDiff}`;

const gitPush = `Enumerating objects: 23, done.
Counting objects: 100% (23/23), done.
Delta compression using up to 8 threads
Compressing objects: 100% (12/12), done.
Writing objects: 100% (14/14), 3.91 KiB | 3.91 MiB/s, done.
Total 14 (delta 9), reused 0 (delta 0), pack-reused 0
remote: Resolving deltas: 100% (9/9), completed with 7 local objects.
remote:
remote: Create a pull request for 'feature/parser' on GitHub by visiting:
remote:      https://github.com/example/compiler/pull/new/feature/parser
remote:
To github.com:example/compiler.git
 * [new branch]      feature/parser -> feature/parser
branch 'feature/parser' set up to track 'origin/feature/parser'.
`;

const gitPushRejected = `To github.com:example/compiler.git
 ! [rejected]        main -> main (fetch first)
error: failed to push some refs to 'github.com:example/compiler.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. This is usually caused by another repository pushing to
hint: the same ref. If you want to integrate the remote changes, use
hint: 'git pull' before pushing again.
hint: See the 'Note about fast-forwards' in 'git push --help' for details.
`;

const gitCommit = `[feature/parser 4f1c2a9] parser: handle trailing commas in argument lists
 7 files changed, 212 insertions(+), 38 deletions(-)
 create mode 100644 src/parser/lexer.js
 create mode 100644 src/parser/tokens.js
 create mode 100644 test/parser/lexer.test.js
 create mode 100644 test/parser/tokens.test.js
 create mode 100644 test/fixtures/trailing-commas.js
 rename src/{old_tokens.js => parser/tokens.js} (100%)
`;

const gitPull = `remote: Enumerating objects: 41, done.
remote: Counting objects: 100% (41/41), done.
remote: Compressing objects: 100% (17/17), done.
remote: Total 29 (delta 14), reused 21 (delta 9), pack-reused 0
Unpacking objects: 100% (29/29), 9.30 KiB | 1.16 MiB/s, done.
From github.com:example/compiler
   1a2b3c4..9f8e7d6  main       -> origin/main
Updating 1a2b3c4..9f8e7d6
Fast-forward
 src/cli.js                    | 14 ++++++++------
 src/parser/expression.js      | 41 +++++++++++++++++++++++++++++++----------
 src/parser/precedence.js      | 22 ++++++++++++++++++++++
 test/parser/expression.test.js | 37 ++++++++++++++++++++++++++++++++++++
 4 files changed, 96 insertions(+), 18 deletions(-)
 create mode 100644 src/parser/precedence.js
`;

const gitFetch = `remote: Enumerating objects: 112, done.
remote: Counting objects: 100% (112/112), done.
remote: Compressing objects: 100% (40/40), done.
remote: Total 87 (delta 51), reused 66 (delta 38), pack-reused 0
Receiving objects: 100% (87/87), 41.70 KiB | 2.08 MiB/s, done.
Resolving deltas: 100% (51/51), completed with 19 local objects.
From github.com:example/compiler
   9f8e7d6..c0ffee1  main            -> origin/main
   2b4d6f8..7a9c1e3  release/2.x     -> origin/release/2.x
 * [new branch]      feature/macros  -> origin/feature/macros
 * [new tag]         v2.4.0          -> v2.4.0
`;

const gitStash = range(6)
  .map((i) => `stash@{${i}}: WIP on feature/parser: ${hex(i + 9, 7)} ${subjects[i]}`)
  .join("\n");
const gitStashPatch = `${gitStash.split("\n")[0]}
diff --git a/src/cli.js b/src/cli.js
index 1111111..2222222 100644
--- a/src/cli.js
+++ b/src/cli.js
@@ -1,3 +1,3 @@
-const debug = false;
+const debug = true;
 export { debug };
${gitStash.split("\n").slice(1).join("\n")}
`;

const lsTreeFiles = [
  "README.md",
  "package.json",
  ...range(9).map((i) => `src/parser/part${i}.js`),
  ...range(7).map((i) => `src/cli/command${i}.js`),
  ...range(6).map((i) => `test/parser/part${i}.test.js`),
];
const gitLsTree = lsTreeFiles.map((p, i) => `100644 blob ${hex(i + 100)}\t${p}`).join("\n");

// ── GitHub CLI ──────────────────────────────────────────────────────────────────────────

const ghPrView = `title:	parser: handle trailing commas in argument lists
state:	OPEN
author:	ada-lovelace
labels:	parser, needs-review
assignees:
reviewers:	grace-hopper (Requested), linus (Approved)
projects:
milestone:	v2.5
number:	412
url:	https://github.com/example/compiler/pull/412
additions:	212
deletions:	38
auto-merge:	disabled
--
<!-- Thanks for the PR! Please fill in every section of this template. -->
<!-- Describe what changed and why. Link the issue it closes. -->

## Summary

Trailing commas are now accepted in call arguments and parameter lists, as
the spec allows since ES2017.

![screenshot of the new error message](https://user-images.example.com/1234/abcd.png)

## Checklist

<!-- Tick every box before asking for review. -->
- [x] Tests added
- [x] Docs updated
- [ ] Changelog entry



Closes #401
`;

const ghIssueView = `title:	Parser rejects trailing comma in arrow function parameters
state:	OPEN
author:	octo-user
labels:	bug, parser
comments:	4
assignees:	ada-lovelace
projects:
milestone:
number:	401
--
<!-- Please search existing issues before filing a new one. -->
<!-- Fill in the template below. -->

**Steps to reproduce**

\`\`\`js
const f = (a, b,) => a + b;
\`\`\`

**Expected**: parses.
**Actual**: \`SyntaxError: unexpected token ')' at 1:17\`



<details>
<summary>Environment</summary>

node 22.11.0, compiler 2.4.0

</details>
`;

const checkNames = [
  "build (ubuntu-latest)",
  "build (macos-latest)",
  "build (windows-latest)",
  "unit tests (node 20)",
  "unit tests (node 22)",
  "lint",
  "typecheck",
  "docs",
  "e2e (chromium)",
  "e2e (firefox)",
  "coverage",
  "bundle size",
  "CodeQL",
];
const ghPrChecks = checkNames
  .map((n, i) => {
    const state =
      n === "lint" || n === "e2e (firefox)"
        ? "fail"
        : n === "coverage"
          ? "pending"
          : n === "CodeQL"
            ? "skipping"
            : "pass";
    return `${n}\t${state}\t${i + 1}m${(i * 7) % 60}s\thttps://github.com/example/compiler/actions/runs/88${i}0/job/99${i}1\t`;
  })
  .join("\n");

const ghRunList = range(12)
  .map(
    (i) =>
      `completed\t${i % 5 === 2 ? "failure" : "success"}\t${subjects[i % subjects.length]}\t${i % 2 ? "CI" : "Release"}\t${i % 3 ? "main" : "feature/parser"}\tpush\t1${String(900000 + i * 37).padStart(9, "0")}\t${i + 2}m${i}s\t2026-11-${String(10 + i).padStart(2, "0")}T10:${String(i).padStart(2, "0")}:00Z`,
  )
  .join("\n");

// ── builds, tests, linters ──────────────────────────────────────────────────────────────

const crates = [
  "libc",
  "cfg-if",
  "memchr",
  "unicode-ident",
  "proc-macro2",
  "quote",
  "syn",
  "serde_derive",
  "serde",
  "itoa",
  "ryu",
  "serde_json",
  "regex-syntax",
  "aho-corasick",
  "regex-automata",
  "regex",
  "once_cell",
  "log",
  "bitflags",
  "smallvec",
];
const unusedVar = (file, line) => `warning: unused variable: \`span\`
 --> ${file}:${line}:9
  |
${line} |     let span = token.span();
  |         ^^^^ help: if this is intentional, prefix it with an underscore: \`_span\`
  |
  = note: \`#[warn(unused_variables)]\` on by default
`;
const cargoBuild = `${crates.map((c, i) => `   Compiling ${c} v${1 + (i % 3)}.${i}.${(i * 7) % 10}`).join("\n")}
   Compiling compiler v2.4.0 (/home/dev/compiler)
${unusedVar("src/lexer.rs", 41)}
${unusedVar("src/parser.rs", 118)}
${unusedVar("src/codegen.rs", 77)}
${unusedVar("src/emit.rs", 203)}
error[E0308]: mismatched types
  --> src/parser.rs:212:24
   |
212 |         return Some(precedence);
   |                ---- ^^^^^^^^^^ expected \`u8\`, found \`usize\`
   |                |
   |                arguments to this enum variant are incorrect
   |
help: you can convert a \`usize\` to a \`u8\` and panic if the converted value doesn't fit
   |
212 |         return Some(precedence.try_into().unwrap());
   |                               ++++++++++++++++++++

warning: \`compiler\` (lib) generated 4 warnings
error: could not compile \`compiler\` (lib) due to 1 previous error; 4 warnings emitted
`;

const cargoTest = `${crates
  .slice(0, 12)
  .map((c, i) => `   Compiling ${c} v1.${i}.0`)
  .join("\n")}
    Finished \`test\` profile [unoptimized + debuginfo] target(s) in 8.41s
     Running unittests src/lib.rs (target/debug/deps/compiler-3f2a1b0c9d8e7f6a)

running 40 tests
${range(40)
  .map((i) => `test parser::tests::case_${i} ... ${i === 17 ? "FAILED" : "ok"}`)
  .join("\n")}

failures:

---- parser::tests::case_17 stdout ----
thread 'parser::tests::case_17' panicked at src/parser.rs:530:9:
assertion \`left == right\` failed
  left: Some(Comma)
 right: None
note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace


failures:
    parser::tests::case_17

test result: FAILED. 39 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.03s

error: test failed, to rerun pass \`--lib\`
`;

const jestRun = `${range(10)
  .map(
    (i) => `PASS src/parser/part${i}.test.js
  console.log
    tokens: [ 'const', 'x', '=', '${i}' ]

      at Object.<anonymous> (src/parser/part${i}.test.js:12:13)
`,
  )
  .join("\n")}
FAIL src/parser/expression.test.js
  ● parseExpression › accepts a trailing comma in a call

    expect(received).toEqual(expected) // deep equality

    - Expected  - 1
    + Received  + 1

      Object {
    -   "args": 2,
    +   "args": 3,
      }

      18 |     const ast = parseExpression(lex("f(a, b,)"));
      19 |     expect(ast.args.length).toEqual(2);
    > 20 |     expect(ast).toEqual({ callee: "f", args: 2 });
         |                 ^
      21 |   });

      at Object.toEqual (src/parser/expression.test.js:20:17)

Test Suites: 1 failed, 10 passed, 11 total
Tests:       1 failed, 63 passed, 64 total
Snapshots:   0 total
Time:        4.212 s
Ran all test suites.
`;

const tscRun = `src/parser/expression.ts(41,9): error TS2322: Type 'string' is not assignable to type 'number'.
src/parser/expression.ts(77,14): error TS2345: Argument of type 'Token | undefined' is not assignable to parameter of type 'Token'.
  Type 'undefined' is not assignable to type 'Token'.
src/parser/expression.ts(118,3): error TS7030: Not all code paths return a value.
src/cli/main.ts(12,24): error TS2307: Cannot find module './commands/explain' or its corresponding type declarations.
src/cli/main.ts(30,11): error TS2339: Property 'explain' does not exist on type 'Options'.
src/codegen/emit.ts(203,5): error TS2554: Expected 2 arguments, but got 1.
src/codegen/emit.ts(240,18): error TS18048: 'node.parent' is possibly 'undefined'.

Found 7 errors in 3 files.

Errors  Files
     3  src/parser/expression.ts:41
     2  src/cli/main.ts:12
     2  src/codegen/emit.ts:203
`;

const eslintFiles = [
  "src/parser/expression.js",
  "src/parser/lexer.js",
  "src/cli/main.js",
  "src/codegen/emit.js",
];
const eslintRun = `${eslintFiles
  .map(
    (f, k) => `/home/dev/compiler/${f}
   ${3 + k}:10  error    'unusedHelper' is defined but never used          no-unused-vars
  ${12 + k}:5   warning  Unexpected console statement                    no-console
  ${30 + k}:1   warning  Unexpected console statement                    no-console
  ${44 + k}:22  error    Expected '===' and instead saw '=='              eqeqeq
`,
  )
  .join("\n")}
✖ 16 problems (8 errors, 8 warnings)
  0 errors and 4 warnings potentially fixable with the \`--fix\` option.
`;

const pytestRun = `============================= test session starts ==============================
platform linux -- Python 3.12.7, pytest-8.3.3, pluggy-1.5.0
cachedir: .pytest_cache
rootdir: /home/dev/compiler-py
configfile: pyproject.toml
plugins: cov-5.0.0, xdist-3.6.1, hypothesis-6.112.1
collected 48 items

${range(6)
  .map(
    (i) =>
      `tests/test_part${i}.py ${i === 3 ? "....F..." : "........"}                                     [ ${String((i + 1) * 16).padStart(2)}%]`,
  )
  .join("\n")}

=================================== FAILURES ===================================
_____________________________ test_trailing_comma ______________________________

    def test_trailing_comma():
        ast = parse("f(a, b,)")
>       assert len(ast.args) == 2
E       AssertionError: assert 3 == 2
E        +  where 3 = len([Name('a'), Name('b'), Empty()])

tests/test_part3.py:41: AssertionError
=========================== short test summary info ============================
FAILED tests/test_part3.py::test_trailing_comma - AssertionError: assert 3 == 2
========================= 1 failed, 47 passed in 1.84s =========================
`;

const mypyRun = `${range(4)
  .map(
    (
      i,
    ) => `src/compiler/parser.py:${40 + i * 9}: error: Incompatible return value type (got "str | None", expected "str")  [return-value]
src/compiler/parser.py:${41 + i * 9}: note: Revealed type is "builtins.str | None"`,
  )
  .join("\n")}
src/compiler/lexer.py:12: error: Module "compiler.tokens" has no attribute "TokenKind"  [attr-defined]
src/compiler/lexer.py:58: error: Argument 1 to "emit" has incompatible type "int"; expected "Token"  [arg-type]
src/compiler/codegen.py:203: error: Missing return statement  [return]
Found 7 errors in 3 files (checked 24 source files)
`;

const ruffRun = `${range(6)
  .map(
    (i) => `F401 [*] \`os\` imported but unused
 --> src/compiler/part${i}.py:${i + 1}:8
  |
${i + 1} | import os
  |        ^^
  |
help: Remove unused import: \`os\`
`,
  )
  .join("\n")}
E501 Line too long (104 > 88)
  --> src/compiler/parser.py:77:89
   |
77 |     raise ParseError(f"expected an operand after {operator!r} at line {line}, column {column}")
   |                                                                                         ^^^^^^^^^^^^^^^^
   |

Found 7 errors.
[*] 6 fixable with the \`--fix\` option.
`;

const goTest = `${range(8)
  .map((i) => `go: downloading github.com/example/lib${i} v1.${i}.0`)
  .join("\n")}
=== RUN   TestLexer
--- PASS: TestLexer (0.00s)
${range(20)
  .map((i) => `=== RUN   TestParse/case_${i}\n    --- PASS: TestParse/case_${i} (0.00s)`)
  .join("\n")}
=== RUN   TestTrailingComma
    parser_test.go:41: got 3 args, want 2
--- FAIL: TestTrailingComma (0.00s)
FAIL
FAIL	github.com/example/compiler/parser	0.012s
ok  	github.com/example/compiler/lexer	0.004s
FAIL
`;

const golangci = `${range(5)
  .map(
    (
      i,
    ) => `parser/part${i}.go:${10 + i}:2: Error return value of \`w.Flush\` is not checked (errcheck)
	w.Flush()
	^`,
  )
  .join("\n")}
lexer/lexer.go:88:6: func \`isHex\` is unused (unused)
func isHex(c byte) bool {
     ^
codegen/emit.go:41:9: ineffectual assignment to err (ineffassign)
	n, err := w.Write(buf)
	   ^
7 issues:
* errcheck: 5
* ineffassign: 1
* unused: 1
`;

const rspecRun = `Randomized with seed 41733
${".".repeat(60)}F${".".repeat(40)}

Failures:

  1) Parser accepts a trailing comma in a call
     Failure/Error: expect(ast.args.size).to eq(2)

       expected: 2
            got: 3

       (compared using ==)
     # ./spec/parser_spec.rb:41:in \`block (2 levels) in <top (required)>'
     # /usr/local/bundle/gems/rspec-core-3.13.0/lib/rspec/core/example.rb:263:in \`instance_exec'
     # /usr/local/bundle/gems/rspec-core-3.13.0/lib/rspec/core/example.rb:263:in \`block in run'
     # /usr/local/bundle/gems/rspec-core-3.13.0/lib/rspec/core/hooks.rb:486:in \`block in run_around_example_hooks_for'

Finished in 0.41273 seconds (files took 0.31 seconds to load)
101 examples, 1 failure

Failed examples:

rspec ./spec/parser_spec.rb:38 # Parser accepts a trailing comma in a call
`;

const rubocopRun = `Inspecting 14 files
..C..C..W.C...

Offenses:

${range(4)
  .map(
    (
      i,
    ) => `app/parser/part${i}.rb:${3 + i}:5: C: [Correctable] Style/StringLiterals: Prefer single-quoted strings when you don't need string interpolation or special symbols.
    puts "token #{i}"
         ^^^^^^^^^^^`,
  )
  .join("\n")}
app/parser/lexer.rb:10:1: W: Lint/UselessAssignment: Useless assignment to variable - span.
span = token.span
^^^^

14 files inspected, 5 offenses detected, 4 offenses autocorrectable
`;

const dotnetDiag = (sev, code, file, line, msg) =>
  `/home/dev/Compiler/${file}(${line},17): ${sev} ${code}: ${msg} [/home/dev/Compiler/Compiler.csproj]`;
const dotnetDiags = [
  dotnetDiag(
    "warning",
    "CS8618",
    "Parser.cs",
    12,
    "Non-nullable property 'Tokens' must contain a non-null value when exiting constructor.",
  ),
  dotnetDiag("warning", "CS0168", "Lexer.cs", 88, "The variable 'ex' is declared but never used"),
  dotnetDiag(
    "error",
    "CS0103",
    "Codegen.cs",
    41,
    "The name 'emitter' does not exist in the current context",
  ),
];
const dotnetBuild = `MSBuild version 17.11.4+37f1a1c8f for .NET
  Determining projects to restore...
  All projects are up-to-date for restore.
${dotnetDiags.join("\n")}

Build FAILED.

${dotnetDiags.join("\n")}
    2 Warning(s)
    1 Error(s)

Time Elapsed 00:00:03.41
`;

const makeRun = `make[1]: Entering directory '/home/dev/compiler/build'
${range(18)
  .map((i) => `gcc -O2 -Wall -Wextra -Iinclude -c src/unit${i}.c -o build/unit${i}.o`)
  .join("\n")}
src/unit7.c: In function 'emit_token':
src/unit7.c:41:12: error: 'TOKEN_COMMA' undeclared (first use in this function)
   41 |     return TOKEN_COMMA;
      |            ^~~~~~~~~~~
make[1]: *** [Makefile:23: build/unit7.o] Error 1
make[1]: Leaving directory '/home/dev/compiler/build'
make: *** [Makefile:12: all] Error 2
`;

// ── package installs ────────────────────────────────────────────────────────────────────

const npmInstall = `npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory. Do not use it. Check out lru-cache if you want a good and tested way to coalesce async requests by a key value, which is much more comprehensive and powerful.
npm warn deprecated rimraf@3.0.2: Rimraf versions prior to v4 are no longer supported
npm warn deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported
npm warn deprecated @humanwhocodes/object-schema@2.0.3: Use @eslint/object-schema instead
npm warn deprecated @humanwhocodes/config-array@0.13.0: Use @eslint/config-array instead

added 412 packages, and audited 413 packages in 9s

117 packages are looking for funding
  run \`npm fund\` for details

3 vulnerabilities (1 moderate, 2 high)

To address all issues, run:
  npm audit fix

Run \`npm audit\` for details.
`;

const pnpmInstall = `Packages: +214
++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++
Progress: resolved 214, reused 201, downloaded 13, added 214, done
 WARN  3 deprecated subdependencies found: glob@7.2.3, inflight@1.0.6, rimraf@3.0.2

dependencies:
+ react 18.3.1
+ react-dom 18.3.1

devDependencies:
+ typescript 5.6.3
+ vitest 2.1.4

Done in 6.2s
`;

const pipInstall = `Collecting requests==2.32.3
  Downloading requests-2.32.3-py3-none-any.whl.metadata (4.6 kB)
Collecting charset-normalizer<4,>=2 (from requests==2.32.3)
  Downloading charset_normalizer-3.4.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl.metadata (34 kB)
Collecting idna<4,>=2.5 (from requests==2.32.3)
  Using cached idna-3.10-py3-none-any.whl.metadata (10 kB)
Requirement already satisfied: urllib3<3,>=1.21.1 in ./.venv/lib/python3.12/site-packages (from requests==2.32.3) (2.2.3)
Requirement already satisfied: certifi>=2017.4.17 in ./.venv/lib/python3.12/site-packages (from requests==2.32.3) (2024.8.30)
Downloading requests-2.32.3-py3-none-any.whl (64 kB)
Downloading charset_normalizer-3.4.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl (143 kB)
Using cached idna-3.10-py3-none-any.whl (70 kB)
Installing collected packages: idna, charset-normalizer, requests
Successfully installed charset-normalizer-3.4.0 idna-3.10 requests-2.32.3
`;

const pipFailed = `Collecting tensorflow==1.15
ERROR: Could not find a version that satisfies the requirement tensorflow==1.15 (from versions: 2.16.1, 2.16.2, 2.17.0, 2.17.1, 2.18.0)
ERROR: No matching distribution found for tensorflow==1.15
`;

const poetryInstall = `Installing dependencies from lock file

Package operations: 6 installs, 1 update, 0 removals

  - Installing certifi (2024.8.30)
  - Installing charset-normalizer (3.4.0)
  - Installing idna (3.10)
  - Installing urllib3 (2.2.3)
  - Installing requests (2.32.3)
  - Updating pytest (8.3.2 -> 8.3.3)
  - Installing compiler-py (0.4.0)

Writing lock file
`;

const uvAdd = `Resolved 18 packages in 211ms
   Built compiler-py @ file:///home/dev/compiler-py
Prepared 4 packages in 1.12s
Uninstalled 1 package in 3ms
Installed 4 packages in 9ms
 + certifi==2024.8.30
 + charset-normalizer==3.4.0
 ~ compiler-py==0.4.0 (from file:///home/dev/compiler-py)
 + idna==3.10
 + requests==2.32.3
`;

const cargoAdd = `    Updating crates.io index
      Adding serde v1.0.215 to dependencies
             Features:
             + derive
             + serde_derive
             + std
             - alloc
             - rc
             - unstable
    Updating crates.io index
     Locking 3 packages to latest compatible versions
      Adding serde_derive v1.0.215
`;

const yarnInstall = `yarn install v1.22.22
[1/4] Resolving packages...
[2/4] Fetching packages...
[3/4] Linking dependencies...
warning " > react-dom@18.3.1" has unmet peer dependency "react@^18.3.1".
[4/4] Building fresh packages...
success Saved lockfile.
success Saved 3 new dependencies.
info Direct dependencies
├─ react-dom@18.3.1
└─ react@18.3.1
info All dependencies
├─ js-tokens@4.0.0
├─ loose-envify@1.4.0
├─ react-dom@18.3.1
├─ react@18.3.1
└─ scheduler@0.23.2
Done in 3.61s.
`;

const pnpmList = `Legend: production dependency, optional only, dev only

compiler@2.4.0 /home/dev/compiler (PRIVATE)

dependencies:
${range(8)
  .map(
    (i) => `dep-${i} 1.${i}.0
├── loose-envify 1.4.0
├─┬ scheduler 0.23.2
│ └── js-tokens 4.0.0
└── object-assign 4.1.1`,
  )
  .join("\n")}

devDependencies:
${range(6)
  .map((i) => `devdep-${i} 3.${i}.1\n└── tslib 2.8.1`)
  .join("\n")}
`;

const pnpmOutdated = `┌────────────────────┬─────────┬────────┐
│ Package            │ Current │ Latest │
├────────────────────┼─────────┼────────┤
│ typescript (dev)   │ 5.4.5   │ 5.6.3  │
├────────────────────┼─────────┼────────┤
│ vitest (dev)       │ 1.6.0   │ 2.1.4  │
├────────────────────┼─────────┼────────┤
│ react              │ 18.2.0  │ 18.3.1 │
├────────────────────┼─────────┼────────┤
│ react-dom          │ 18.2.0  │ 18.3.1 │
└────────────────────┴─────────┴────────┘
`;

// ── containers, clusters, infrastructure ────────────────────────────────────────────────

const dockerPs = `CONTAINER ID   IMAGE                    COMMAND                  CREATED        STATUS                    PORTS                                       NAMES
a1b2c3d4e5f6   nginx:1.27-alpine        "/docker-entrypoint.…"   2 hours ago    Up 2 hours                0.0.0.0:8080->80/tcp, :::8080->80/tcp       web
b2c3d4e5f6a7   postgres:16              "docker-entrypoint.s…"   2 hours ago    Up 2 hours (healthy)      0.0.0.0:5432->5432/tcp, :::5432->5432/tcp   db
c3d4e5f6a7b8   redis:7.4                "docker-entrypoint.s…"   2 hours ago    Up 2 hours                6379/tcp                                    cache
d4e5f6a7b8c9   example/worker:2.4.0     "node dist/worker.js"    2 hours ago    Restarting (1) 4 s ago                                                worker
`;

const dockerImages = `REPOSITORY        TAG           IMAGE ID       CREATED        SIZE
example/worker    2.4.0         3f2a1b0c9d8e   2 hours ago    212MB
example/worker    latest        3f2a1b0c9d8e   2 hours ago    212MB
nginx             1.27-alpine   1a2b3c4d5e6f   3 weeks ago    48.3MB
postgres          16            2b3c4d5e6f7a   4 weeks ago    432MB
redis             7.4           3c4d5e6f7a8b   5 weeks ago    117MB
`;

const dockerLogs = `${range(160)
  .map(
    (i) =>
      `2026-11-29T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.${String(i * 7).padStart(3, "0")}Z info  GET /api/health 200 ${1 + (i % 9)}ms`,
  )
  .join("\n")}
2026-11-29T10:02:41.112Z error connection to db:5432 refused (ECONNREFUSED), retrying in 5s
${range(60)
  .map(
    (i) =>
      `2026-11-29T10:03:${String(i).padStart(2, "0")}.000Z info  job ${4000 + i} processed in ${10 + i}ms`,
  )
  .join("\n")}
`;

const kubectlGet = `NAME                      READY   STATUS             RESTARTS        AGE
${range(26)
  .map((i) => `web-7d9f8c6b5-${hex(i, 5)}      1/1     Running            0               3d4h`)
  .join("\n")}
worker-5c4b3a2d1-x9z8y    0/1     CrashLoopBackOff   14 (2m ago)     47m
migrate-29384-abcd1       0/1     Error              0               12m
`;

const helmList = `NAME          	NAMESPACE 	REVISION	UPDATED                                	STATUS  	CHART              	APP VERSION
compiler-api  	production	41      	2026-11-28 17:02:11.418263 +0000 UTC   	deployed	compiler-api-2.4.0 	2.4.0
compiler-web  	production	38      	2026-11-28 17:04:55.002871 +0000 UTC   	deployed	compiler-web-2.4.0 	2.4.0
ingress-nginx 	ingress   	12      	2026-10-02 09:41:37.774102 +0000 UTC   	deployed	ingress-nginx-4.11.3	1.11.3
redis         	production	7       	2026-09-15 12:00:03.191045 +0000 UTC   	failed  	redis-20.2.1       	7.4.1
`;

const terraformPlan = `${range(14)
  .map((i) => `aws_security_group_rule.ingress_${i}: Refreshing state... [id=sgrule-${hex(i, 10)}]`)
  .join("\n")}
aws_instance.web: Refreshing state... [id=i-0abc123def4567890]

Terraform used the selected providers to generate the following execution
plan. Resource actions are indicated with the following symbols:
  + create
  ~ update in-place
  - destroy

Terraform will perform the following actions:

  # aws_instance.web will be updated in-place
  ~ resource "aws_instance" "web" {
        id                                   = "i-0abc123def4567890"
      ~ instance_type                        = "t3.micro" -> "t3.small"
        tags                                 = {
            "Name" = "web"
        }
        # (31 unchanged attributes hidden)

        # (8 unchanged blocks hidden)
    }

  # aws_s3_bucket.logs will be created
  + resource "aws_s3_bucket" "logs" {
      + acceleration_status         = (known after apply)
      + acl                         = (known after apply)
      + arn                         = (known after apply)
      + bucket                      = "compiler-build-logs"
      + bucket_domain_name          = (known after apply)
      + force_destroy               = false
      + hosted_zone_id              = (known after apply)
      + id                          = (known after apply)
      + region                      = (known after apply)
    }

  # aws_iam_role.legacy will be destroyed
  - resource "aws_iam_role" "legacy" {
      - arn                   = "arn:aws:iam::123456789012:role/legacy" -> null
      - name                  = "legacy" -> null
      - path                  = "/" -> null
    }

Plan: 1 to add, 1 to change, 1 to destroy.

─────────────────────────────────────────────────────────────────────────────

Note: You didn't use the -out option to save this plan, so Terraform can't
guarantee to take exactly these actions if you run "terraform apply" now.
`;

// ── files ───────────────────────────────────────────────────────────────────────────────

const lsLong = `total 184
drwxr-xr-x  12 dev dev  4096 Nov 29 10:02 .
drwxr-xr-x   5 dev dev  4096 Nov 20 08:11 ..
drwxr-xr-x   8 dev dev  4096 Nov 29 10:01 .git
-rw-r--r--   1 dev dev   412 Nov 10 09:00 .gitignore
-rw-r--r--   1 dev dev  1071 Nov 10 09:00 LICENSE
-rw-r--r--   1 dev dev  8214 Nov 28 16:40 README.md
drwxr-xr-x   4 dev dev  4096 Nov 25 12:00 docs
drwxr-xr-x 218 dev dev 12288 Nov 29 09:58 node_modules
-rw-r--r--   1 dev dev 98211 Nov 29 09:58 package-lock.json
-rw-r--r--   1 dev dev  1532 Nov 28 16:40 package.json
drwxr-xr-x   6 dev dev  4096 Nov 29 10:01 src
drwxr-xr-x   4 dev dev  4096 Nov 27 18:20 test
-rw-r--r--   1 dev dev   402 Nov 10 09:00 tsconfig.json
`;

const findRun = [
  ...range(14).map((i) => `./src/parser/part${i}.js`),
  ...range(9).map((i) => `./src/cli/command${i}.js`),
  ...range(11).map((i) => `./test/parser/part${i}.test.js`),
  "find: './private': Permission denied",
].join("\n");

const treeRun = `.
├── README.md
├── package.json
├── src
│   ├── cli
${range(6)
  .map((i) => `│   │   ├── command${i}.js`)
  .join("\n")}
│   │   └── main.js
│   └── parser
${range(13)
  .map((i) => `│       ├── part${i}.js`)
  .join("\n")}
│       └── index.js
└── test
${range(10)
  .map((i) => `    ├── part${i}.test.js`)
  .join("\n")}
    └── setup.js

5 directories, 34 files
`;

const grepRun = [
  ...range(24).map(
    (i) =>
      `src/parser/part${i % 4}.js:${10 + i}:    const token = tokens.next(); // TODO(parser): handle the trailing comma case once the grammar settles, see the design note in docs/grammar.md#trailing-commas for the full discussion`,
  ),
  ...range(5).map(
    (i) => `src/cli/main.js:${100 + i}:  // TODO(parser): wire --explain into the error printer`,
  ),
].join("\n");

const diffRun = `--- docs/grammar-old.md	2026-11-01 10:00:00.000000000 +0100
+++ docs/grammar.md	2026-11-29 10:00:00.000000000 +0100
@@ -1,14 +1,14 @@
${range(6)
  .map((i) => ` Line ${i} of the grammar description stays the same in both versions.`)
  .join("\n")}
-Trailing commas are rejected in every list.
+Trailing commas are accepted in argument and parameter lists.
${range(7)
  .map((i) => ` Line ${i + 7} of the grammar description stays the same in both versions.`)
  .join("\n")}
`;

const wcRun = `${range(50)
  .map((i) => `${String(40 + ((i * 37) % 900)).padStart(7)} src/module${i}.js`)
  .join("\n")}
${String(25113).padStart(7)} total
`;

const catLong = range(900)
  .map(
    (i) =>
      `${i + 1}: 2026-11-29T10:00:${String(i % 60).padStart(2, "0")}Z worker processed job ${i}`,
  )
  .join("\n");

// ── network and data ────────────────────────────────────────────────────────────────────

const curlVerbose = `  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current
                                 Dload  Upload   Total   Spent    Left  Speed
  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0*   Trying 93.184.215.14:443...
* Connected to api.example.com (93.184.215.14) port 443
* ALPN: curl offers h2,http/1.1
* TLSv1.3 (OUT), TLS handshake, Client hello (1):
* TLSv1.3 (IN), TLS handshake, Server hello (2):
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384
* Server certificate:
*  subject: CN=api.example.com
*  start date: Oct  1 00:00:00 2026 GMT
> GET /v1/builds?limit=20 HTTP/2
> Host: api.example.com
> User-Agent: curl/8.5.0
> Accept: */*
>
< HTTP/2 200
< content-type: application/json
< date: Sat, 29 Nov 2026 10:00:00 GMT
< cache-control: no-store
< x-request-id: 7f3c2a1b
<
{ [5 bytes data]
100  2414  100  2414    0     0  12070      0 --:--:-- --:--:-- --:--:-- 12070
* Connection #0 to host api.example.com left intact
${JSON.stringify({ builds: range(20).map((i) => ({ id: 9000 + i, status: i === 1 ? "failed" : "passed", branch: "main", duration_ms: 41000 + i * 10, logs: `https://ci.example.com/builds/${9000 + i}/logs` })) }, null, 2)}
`;

const psqlRun = ` id  |       name        |           email            |   role    | active
-----+-------------------+----------------------------+-----------+--------
${range(20)
  .map(
    (i) =>
      `  ${String(i + 1).padStart(2)} | user ${String(i).padEnd(12)} | ${`user${i}@example.com`.padEnd(26)} | ${i % 4 ? "member   " : "admin    "} | ${i % 5 ? "t" : "f"}`,
  )
  .join("\n")}
(20 rows)
`;

const awsRun = `${JSON.stringify(
  {
    Reservations: [
      {
        Groups: [],
        Instances: range(3).map((i) => ({
          AmiLaunchIndex: i,
          ImageId: "ami-0abcdef1234567890",
          InstanceId: `i-0abc${i}23def4567890`,
          InstanceType: "t3.small",
          KeyName: "",
          LaunchTime: "2026-11-28T17:02:11+00:00",
          Monitoring: { State: "disabled" },
          Placement: { AvailabilityZone: "eu-west-1a", GroupName: "", Tenancy: "default" },
          PrivateDnsName: `ip-10-0-1-${10 + i}.eu-west-1.compute.internal`,
          PrivateIpAddress: `10.0.1.${10 + i}`,
          ProductCodes: [],
          PublicDnsName: "",
          State: { Code: 16, Name: "running" },
          StateTransitionReason: "",
          SubnetId: "subnet-0123456789abcdef0",
          VpcId: "vpc-0123456789abcdef0",
          BlockDeviceMappings: [],
          ElasticGpuAssociations: [],
          ElasticInferenceAcceleratorAssociations: [],
          NetworkInterfaces: [],
          SecurityGroups: [{ GroupName: "web", GroupId: "sg-0123456789abcdef0" }],
          Tags: [{ Key: "Name", Value: `web-${i}` }],
          Licenses: [],
          CapacityReservationSpecification: { CapacityReservationPreference: "open" },
          MaintenanceOptions: { AutoRecovery: "default" },
        })),
        OwnerId: "123456789012",
        RequesterId: "",
        ReservationId: "r-0123456789abcdef0",
      },
    ],
  },
  null,
  4,
)}
`;

/**
 * @typedef {{family: string, name: string, argv: string[], raw: string,
 *   keep: (string|RegExp)[], drop?: (string|RegExp)[], exit?: number}} Fixture
 * @type {Fixture[]}
 */
export const FIXTURES = [
  {
    family: "git",
    name: "git status",
    argv: ["git", "status"],
    raw: gitStatus,
    keep: [
      "ahead of origin/feature/parser by 3",
      "staged (3)",
      "M src/parser/expression.js",
      "A src/parser/lexer.js",
      "unstaged (3)",
      "D docs/legacy-grammar.md",
      "untracked (2)",
      "scratch/",
    ],
    drop: ['(use "git'],
  },
  {
    family: "git",
    name: "git log",
    argv: ["git", "log", "-8"],
    raw: gitLog,
    keep: [
      `${hex(0, 7)} [HEAD -> feature/parser, origin/feature/parser] Ada Lovelace: ${subjects[0]}`,
      ...subjects,
      "Grace Hopper",
      "Linus Torvalds",
    ],
    drop: ["Date:", "deprecation warning", "ada@example.com"],
  },
  {
    family: "git",
    name: "git diff",
    argv: ["git", "diff"],
    raw: gitDiff,
    keep: [
      "src/parser/expression.js (+3 -2)",
      "+  if (!right) throw",
      "-    case '??': return 1;",
      "src/parser/lexer.js (+3 -0) [new]",
      "package-lock.json (+1 -1) [lockfile: hunks omitted]",
      "3 files changed, +7 -3",
    ],
    drop: ["index 83db48f", "+++ b/", "step41", '"lodash"'],
  },
  {
    family: "git",
    name: "git show",
    argv: ["git", "show"],
    raw: gitShow,
    keep: [
      `${hex(42, 7)} Grace Hopper: fix: off-by-one in the column of an unterminated string`,
      "src/parser/expression.js (+3 -2)",
    ],
    drop: ["Date:", "caret pointed"],
  },
  {
    family: "git",
    name: "git push",
    argv: ["git", "push", "-u", "origin", "feature/parser"],
    raw: gitPush,
    keep: [
      "To github.com:example/compiler.git",
      "feature/parser new branch",
      "https://github.com/example/compiler/pull/new/feature/parser",
      "set up to track",
    ],
    drop: ["Enumerating objects", "Writing objects"],
  },
  {
    family: "git",
    name: "git push (rejected)",
    argv: ["git", "push"],
    raw: gitPushRejected,
    exit: 1,
    keep: [
      "! [rejected]        main -> main (fetch first)",
      "error: failed to push some refs",
      "hint: Updates were rejected",
    ],
  },
  {
    family: "git",
    name: "git commit",
    argv: ["git", "commit", "-m", "parser: handle trailing commas"],
    raw: gitCommit,
    keep: [
      "[feature/parser 4f1c2a9] parser: handle trailing commas in argument lists",
      "7 files changed, 212 insertions(+), 38 deletions(-)",
      "5 files created",
    ],
    drop: ["create mode"],
  },
  {
    family: "git",
    name: "git pull",
    argv: ["git", "pull"],
    raw: gitPull,
    keep: [
      "Updating 1a2b3c4..9f8e7d6",
      "Fast-forward",
      "4 files changed, 96 insertions(+), 18 deletions(-)",
    ],
    drop: ["Unpacking objects", "src/parser/precedence.js      |"],
  },
  {
    family: "git",
    name: "git fetch",
    argv: ["git", "fetch", "--all"],
    raw: gitFetch,
    keep: [
      "From github.com:example/compiler",
      "4 refs",
      "main -> origin/main",
      "feature/macros -> origin/feature/macros new branch",
      "v2.4.0 new tag",
    ],
    drop: ["Receiving objects"],
  },
  {
    family: "git",
    name: "git stash list -p",
    argv: ["git", "stash", "list", "-p"],
    raw: gitStashPatch,
    keep: ["stash@{0} feature/parser: parser: handle trailing commas", "stash@{5} feature/parser:"],
    drop: ["diff --git", "const debug"],
  },
  {
    family: "git",
    name: "git ls-tree",
    argv: ["git", "ls-tree", "-r", "HEAD"],
    raw: gitLsTree,
    keep: [
      "./ (2): README.md package.json",
      "src/parser/ (9):",
      "part8.js",
      "src/cli/ (7):",
      "test/parser/ (6):",
    ],
    drop: ["100644 blob"],
  },
  {
    family: "gh",
    name: "gh pr view",
    argv: ["gh", "pr", "view", "412"],
    raw: ghPrView,
    keep: [
      "title: parser: handle trailing commas in argument lists",
      "state: OPEN",
      "reviewers: grace-hopper (Requested), linus (Approved)",
      "url: https://github.com/example/compiler/pull/412",
      "Trailing commas are now accepted",
      "Closes #401",
      "[image]",
    ],
    drop: ["<!--", "projects:", "auto-merge", "assignees:"],
  },
  {
    family: "gh",
    name: "gh issue view",
    argv: ["gh", "issue", "view", "401"],
    raw: ghIssueView,
    keep: [
      "title: Parser rejects trailing comma",
      "labels: bug, parser",
      "const f = (a, b,) => a + b;",
      "SyntaxError: unexpected token",
    ],
    drop: ["<!--", "<details>", "milestone:"],
  },
  {
    family: "gh",
    name: "gh pr checks",
    argv: ["gh", "pr", "checks", "412"],
    raw: ghPrChecks,
    exit: 1,
    keep: [
      /^fail: lint {2}https:\/\/github\.com\/example\/compiler\/actions\/runs\/8850\/job\/9951$/m,
      "fail: e2e (firefox)",
      "pending (1): coverage",
      "pass (9):",
      "skipped (1): CodeQL",
      "2 failing, 9 successful, 1 skipped, 1 pending",
    ],
    drop: ["1m0s"],
  },
  {
    family: "gh",
    name: "gh run list",
    argv: ["gh", "run", "list"],
    raw: ghRunList,
    keep: [
      "failure Release main #1000900074",
      "failure CI main #1000900259",
      "success Release feature/parser #1000900000",
    ],
    drop: ["2026-11-10T10:00:00Z"],
  },
  {
    family: "build",
    name: "cargo build",
    argv: ["cargo", "build"],
    raw: cargoBuild,
    exit: 101,
    keep: [
      "(compiled 21 crates)",
      "error[E0308]: mismatched types",
      "--> src/parser.rs:212:24",
      "expected `u8`, found `usize`",
      "warning: unused variable: `span`",
      "also at (3): src/parser.rs:118:9, src/codegen.rs:77:9, src/emit.rs:203:9",
      "error: could not compile",
    ],
    drop: ["Compiling serde"],
  },
  {
    family: "build",
    name: "cargo test",
    argv: ["cargo", "test"],
    raw: cargoTest,
    exit: 101,
    keep: [
      "parser::tests::case_17",
      "assertion `left == right` failed",
      "test result: FAILED. 39 passed; 1 failed",
    ],
    drop: ["Compiling serde", "case_3 ... ok"],
  },
  {
    family: "build",
    name: "make",
    argv: ["make", "all"],
    raw: makeRun,
    exit: 2,
    keep: ["error: 'TOKEN_COMMA' undeclared", "make: *** [Makefile:12: all] Error 2"],
    drop: ["Entering directory"],
  },
  {
    family: "build",
    name: "dotnet build",
    argv: ["dotnet", "build"],
    raw: dotnetBuild,
    exit: 1,
    keep: [
      "error CS0103 The name 'emitter' does not exist",
      "warning CS8618",
      "Build FAILED.",
      "1 Error(s)",
    ],
    drop: ["MSBuild version", "Compiler.csproj]"],
  },
  {
    family: "test",
    name: "jest",
    argv: ["npx", "jest"],
    raw: jestRun,
    exit: 1,
    keep: [
      "● parseExpression › accepts a trailing comma in a call",
      '+   "args": 3,',
      "Tests:       1 failed, 63 passed, 64 total",
    ],
    drop: ["tokens: [ 'const'"],
  },
  {
    family: "test",
    name: "pytest",
    argv: ["python", "-m", "pytest"],
    raw: pytestRun,
    exit: 1,
    keep: [
      "E       AssertionError: assert 3 == 2",
      "FAILED tests/test_part3.py::test_trailing_comma",
      "1 failed, 47 passed in 1.84s",
    ],
    drop: ["platform linux", "plugins: cov"],
  },
  {
    family: "test",
    name: "go test",
    argv: ["go", "test", "./..."],
    raw: goTest,
    exit: 1,
    keep: [
      "(downloaded 8 modules)",
      "parser_test.go:41: got 3 args, want 2",
      "--- FAIL: TestTrailingComma",
      "FAIL\tgithub.com/example/compiler/parser",
    ],
    drop: ["go: downloading"],
  },
  {
    family: "test",
    name: "rspec",
    argv: ["bundle", "exec", "rspec"],
    raw: rspecRun,
    exit: 1,
    keep: [
      "1) Parser accepts a trailing comma in a call",
      "expected: 2",
      "got: 3",
      "./spec/parser_spec.rb:41",
      "101 examples, 1 failure",
      "rspec ./spec/parser_spec.rb:38",
    ],
    drop: ["/gems/rspec-core", "Randomized with seed", "......"],
  },
  {
    family: "lint",
    name: "tsc",
    argv: ["npx", "tsc", "--noEmit"],
    raw: tscRun,
    exit: 2,
    keep: [
      "src/parser/expression.ts (3 errors)",
      "41:9 TS2322 Type 'string' is not assignable to type 'number'.",
      "Type 'undefined' is not assignable to type 'Token'.",
      "src/cli/main.ts (2 errors)",
      "src/codegen/emit.ts (2 errors)",
      "Found 7 errors in 3 files.",
    ],
    drop: ["Errors  Files"],
  },
  {
    family: "lint",
    name: "eslint",
    argv: ["npx", "eslint", "src"],
    raw: eslintRun,
    exit: 1,
    keep: [
      "no-unused-vars (4 errors)",
      "eqeqeq (4 errors)",
      "no-console (8 warnings)",
      "src/parser/expression.js:3:10",
      "src/codegen/emit.js:47:22",
      "✖ 16 problems (8 errors, 8 warnings)",
    ],
    drop: ["/home/dev/compiler/"],
  },
  {
    family: "lint",
    name: "mypy",
    argv: ["mypy", "src"],
    raw: mypyRun,
    exit: 1,
    keep: [
      "src/compiler/parser.py (4 findings)",
      "[return-value] Incompatible return value type",
      "Revealed type",
      "src/compiler/lexer.py (2 findings)",
      "Found 7 errors in 3 files",
    ],
  },
  {
    family: "lint",
    name: "ruff",
    argv: ["ruff", "check", "src"],
    raw: ruffRun,
    exit: 1,
    keep: [
      "src/compiler/part0.py (1 finding)",
      "1:8 F401 `os` imported but unused",
      "src/compiler/parser.py (1 finding)",
      "77:89 E501",
      "Found 7 errors.",
      "[*] 6 fixable",
    ],
    drop: ["help: Remove unused import", "^^"],
  },
  {
    family: "lint",
    name: "golangci-lint",
    argv: ["golangci-lint", "run"],
    raw: golangci,
    exit: 1,
    keep: [
      "errcheck (5 issues)",
      "Error return value of `w.Flush` is not checked — parser/part0.go:10:2",
      "unused (1 issue)",
      "ineffassign (1 issue)",
      "7 issues:",
    ],
    drop: ["\tw.Flush()"],
  },
  {
    family: "lint",
    name: "rubocop",
    argv: ["rubocop"],
    raw: rubocopRun,
    exit: 1,
    keep: [
      "Style/StringLiterals (4 warnings)",
      "app/parser/part3.rb:6:5",
      "Lint/UselessAssignment (1 warning)",
      "14 files inspected, 5 offenses detected",
    ],
    drop: ["Inspecting 14 files", "^^^^"],
  },
  {
    family: "install",
    name: "npm install",
    argv: ["npm", "install"],
    raw: npmInstall,
    keep: [
      "added 412 packages, and audited 413 packages in 9s",
      "3 vulnerabilities (1 moderate, 2 high)",
      "deprecated (5): inflight@1.0.6, rimraf@3.0.2, glob@7.2.3",
    ],
    drop: ["npm fund", "leaks memory"],
  },
  {
    family: "install",
    name: "pnpm install",
    argv: ["pnpm", "install"],
    raw: pnpmInstall,
    keep: ["Packages: +214", "+ react 18.3.1", "+ vitest 2.1.4", "deprecated (3): glob@7.2.3"],
    drop: ["Progress: resolved", "++++++"],
  },
  {
    family: "install",
    name: "pip install",
    argv: ["pip", "install", "requests==2.32.3"],
    raw: pipInstall,
    keep: [
      "Successfully installed charset-normalizer-3.4.0 idna-3.10 requests-2.32.3",
      "already satisfied: 2 requirements",
    ],
    drop: ["Collecting", "Downloading"],
  },
  {
    family: "install",
    name: "pip install (failed)",
    cut: false,
    argv: ["pip", "install", "tensorflow==1.15"],
    raw: pipFailed,
    exit: 1,
    keep: [
      "ERROR: Could not find a version that satisfies the requirement tensorflow==1.15",
      "ERROR: No matching distribution found",
    ],
  },
  {
    family: "install",
    name: "poetry install",
    argv: ["poetry", "install"],
    raw: poetryInstall,
    keep: [
      "Package operations: 6 installs, 1 update, 0 removals",
      "installing (6): certifi 2024.8.30",
      "updating (1): pytest 8.3.2 -> 8.3.3",
    ],
  },
  {
    family: "install",
    name: "uv add",
    argv: ["uv", "add", "requests"],
    raw: uvAdd,
    keep: ["Installed 4 packages in 9ms", "+ requests==2.32.3", "+ idna==3.10"],
    drop: ["Prepared 4 packages"],
  },
  {
    family: "install",
    name: "cargo add",
    argv: ["cargo", "add", "serde", "--features", "derive"],
    raw: cargoAdd,
    keep: ["Adding serde v1.0.215 to dependencies"],
    drop: ["Updating crates.io index", "Features:"],
  },
  {
    family: "install",
    name: "yarn",
    argv: ["yarn"],
    raw: yarnInstall,
    keep: [
      "success Saved 3 new dependencies.",
      "+ react-dom@18.3.1",
      "+ react@18.3.1",
      'has unmet peer dependency "react@^18.3.1"',
    ],
    drop: ["[1/4] Resolving packages", "js-tokens"],
  },
  {
    family: "install",
    name: "pnpm list",
    argv: ["pnpm", "list"],
    raw: pnpmList,
    keep: [
      "compiler@2.4.0 (PRIVATE)",
      "dependencies (8): dep-0@1.0.0 dep-1@1.1.0",
      "devDependencies (6): devdep-0@3.0.1",
      "(+38 nested dependencies)",
    ],
    drop: ["Legend:", "/home/dev/compiler"],
  },
  {
    family: "install",
    name: "pnpm outdated",
    argv: ["pnpm", "outdated"],
    raw: pnpmOutdated,
    keep: ["typescript (dev) 5.4.5 → 5.6.3", "react 18.2.0 → 18.3.1"],
    drop: ["┌", "│"],
  },
  {
    family: "ops",
    name: "docker ps",
    argv: ["docker", "ps"],
    raw: dockerPs,
    keep: [
      "nginx:1.27-alpine  Up 2 hours  8080->80/tcp",
      "db  postgres:16  Up 2 hours (healthy)",
      "worker  example/worker:2.4.0  Restarting (1) 4 s ago",
    ],
    drop: ["CONTAINER ID", "docker-entrypoint", ":::8080"],
  },
  {
    family: "ops",
    name: "docker images",
    argv: ["docker", "images"],
    raw: dockerImages,
    keep: ["example/worker:2.4.0  212MB", "postgres:16  432MB"],
    drop: ["IMAGE ID", "3f2a1b0c9d8e"],
  },
  {
    family: "ops",
    name: "docker logs",
    argv: ["docker", "logs", "web"],
    raw: dockerLogs,
    keep: [
      "error connection to db:5432 refused (ECONNREFUSED)",
      "GET /api/health 200",
      "(×160)",
      "job 4059 processed",
    ],
  },
  {
    family: "ops",
    name: "kubectl get pods",
    argv: ["kubectl", "get", "pods"],
    raw: kubectlGet,
    keep: [
      "worker-5c4b3a2d1-x9z8y  0/1  CrashLoopBackOff  14",
      "migrate-29384-abcd1  0/1  Error  0",
      "healthy (26):",
    ],
    drop: ["3d4h", "(2m ago)"],
  },
  {
    family: "ops",
    name: "helm list",
    argv: ["helm", "list", "-A"],
    raw: helmList,
    keep: [
      "compiler-api  production  41  deployed  compiler-api-2.4.0  2.4.0",
      "redis  production  7  failed",
    ],
    drop: ["+0000 UTC"],
  },
  {
    family: "ops",
    name: "terraform plan",
    argv: ["terraform", "plan"],
    raw: terraformPlan,
    keep: [
      "(refreshed 15 resources)",
      "~ aws_instance.web (updated in-place)",
      '~ instance_type = "t3.micro" -> "t3.small"',
      "+ aws_s3_bucket.logs (created)",
      '+ bucket = "compiler-build-logs"',
      "- aws_iam_role.legacy (destroyed)",
      "Plan: 1 to add, 1 to change, 1 to destroy.",
    ],
    drop: [
      "Refreshing state",
      "(known after apply)",
      "unchanged attributes hidden",
      "Note: You didn't use",
    ],
  },
  {
    family: "files",
    name: "ls -la",
    argv: ["ls", "-la"],
    raw: lsLong,
    keep: [
      "dirs (5): .git/  docs/  node_modules/  src/  test/",
      "files (6): .gitignore  LICENSE  README.md  package-lock.json  package.json  tsconfig.json",
    ],
    drop: ["drwxr-xr-x", "total 184"],
  },
  {
    family: "files",
    name: "find",
    argv: ["find", ".", "-name", "*.js"],
    raw: findRun,
    keep: [
      "./src/parser/ (14):",
      "part13.js",
      "./src/cli/ (9):",
      "./test/parser/ (11):",
      "find: './private': Permission denied",
    ],
  },
  {
    family: "files",
    name: "tree",
    argv: ["tree"],
    raw: treeRun,
    keep: [
      "src/",
      "  parser/",
      "    part0.js",
      "    … +6 files",
      "test/",
      "5 directories, 34 files",
    ],
    drop: ["├──", "│"],
  },
  {
    family: "files",
    name: "grep -rn",
    argv: ["grep", "-rn", "TODO(parser)", "src"],
    raw: grepRun,
    keep: [
      "src/parser/part0.js (6)",
      "src/cli/main.js (5)",
      "100: // TODO(parser): wire --explain",
      "29 matches in 5 files",
    ],
    drop: ["for the full discussion"],
  },
  {
    family: "files",
    name: "diff -u",
    argv: ["diff", "-u", "docs/grammar-old.md", "docs/grammar.md"],
    raw: diffRun,
    keep: [
      "docs/grammar.md (+1 -1)",
      "-Trailing commas are rejected in every list.",
      "+Trailing commas are accepted in argument and parameter lists.",
    ],
    drop: ["Line 0 of the grammar"],
  },
  {
    family: "files",
    name: "wc -l",
    argv: ["wc", "-l", "src/module0.js"],
    raw: wcRun,
    keep: ["25113 total", "… +25 smaller files"],
  },
  {
    family: "files",
    name: "cat (long)",
    argv: ["cat", "worker.log"],
    raw: catLong,
    keep: [
      "1: 2026-11-29T10:00:00Z worker processed job 0",
      "900: 2026-11-29T10:00:59Z worker processed job 899",
      "lines omitted]",
    ],
  },
  {
    family: "net",
    name: "curl -v",
    argv: ["curl", "-v", "https://api.example.com/v1/builds?limit=20"],
    raw: curlVerbose,
    keep: ["HTTP/2 200", '"status":"failed"', '"… 17 more"'],
    drop: ["TLSv1.3", "User-Agent", "x-request-id", "% Total"],
  },
  {
    family: "net",
    name: "psql",
    argv: ["psql", "-c", "select * from users"],
    raw: psqlRun,
    keep: ["id|name|email|role|active", "1|user 0|user0@example.com|admin|f", "(20 rows)"],
    drop: ["-----+"],
  },
  {
    family: "net",
    name: "aws",
    argv: ["aws", "ec2", "describe-instances"],
    raw: awsRun,
    keep: [
      '"InstanceId":"i-0abc023def4567890"',
      '"Name":"running"',
      '"ReservationId":"r-0123456789abcdef0"',
    ],
    drop: ['"ProductCodes"', '"KeyName"'],
  },
];

/** A fixture the filter must leave byte-identical: already compact, below the 20% bar. */
export const COMPACT = {
  argv: ["git", "status", "--short"],
  raw: " M src/cli.js\n?? notes.md\n",
};

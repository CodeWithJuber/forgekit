---
name: code-atlas
description: Build a code graph of the current project, find where a symbol is defined, check that a function or class exists before calling it, and list what depends on a file or symbol (its blast radius) before editing or renaming it. Use before changing a shared function, file or module, when a symbol's location is unknown, or before reviewing a change for what it might break.
---

# code-atlas

Runs this plugin's `code-atlas` command line in the project folder. It needs Node.js 22 or
later. It reads source files and writes only `.code-atlas/atlas.json` and
`.code-atlas/atlas.cache.json` in the project.

## Build the index

Run it once, and again after files change (a rebuild re-reads only changed files):

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" build
```

Every other command reads the index the last build wrote; without one they exit 1 and ask for
a build.

## Find a symbol

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" query computeTax
node "${CLAUDE_PLUGIN_ROOT}/bin.js" has computeTax
```

`query` lists matching definitions, exact ones first, as `file:line kind name`. `has` exits 0
when the name is defined and 1 when it is not: check a name with it before writing a call to a
function you have not seen.

## Before editing: the blast radius

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" impact src/billing/tax.js
node "${CLAUDE_PLUGIN_ROOT}/bin.js" impact computeTax --json
```

It lists the files that use the target directly, then the files that reach it through those,
hop by hop. Read the direct users before changing a signature or behaviour, and update or test
each one. Tell the user how many files the change can affect.

## Limits to keep in mind

The graph comes from regular expressions, not a parser: a call through a computed name,
reflection or dependency injection is missed, and a reused name can link to the wrong
definition. Treat the list as where to look, not as proof that nothing else depends on the
target; search the code as well when the change is risky.

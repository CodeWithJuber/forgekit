# @codewithjuber/ui-check

Deterministic checks for interfaces an agent builds: WCAG contrast for any CSS colour, a design
fingerprint of your CSS and Tailwind classes, and a gate that fails a page that sits too close to
the generic template look. With Playwright installed it also renders the page and checks what it
does: the rendered design, keyboard reach and focus, scroll checkpoints and keyboard journeys. A
command line, `ui-check`, and a library. Node.js 22 or later, ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
command exists in forgekit as `forge uicheck`.

## What it does

Static checks, no browser:

- **contrast `<fg>` `<bg>`** gives the WCAG contrast ratio and level of two colours (`#hex` with
  or without alpha, `rgb()`, `hsl()`, `oklch()`, `oklab()`; a translucent colour is composited
  over the background first). `--large` grades against the 3:1 bar for large text and UI parts
  instead of 4.5:1. `ui-check <fg> <bg>` is the same.
- **fingerprint `<file...>`** measures the design in CSS and in Tailwind classes: the palette as
  hue bins, the spacing values and their base, the font families, the radius and shadow levels.
  Tailwind theme sources (a v4 `@theme` stylesheet, a `tailwind.config`) are found in the
  project, or named with `--theme <file>`, so token utilities such as `rounded-card` resolve.
- **design `<file...>`** is the gate: the distance from known generic-template signatures must be
  at least the threshold, and the scale checks (spacing on its scale, radius levels, shadow
  levels, palette size) must pass. The verdict is pass, fail, or insufficient-signal when nothing
  measurable was found; only pass exits 0.

The browser tier, when Playwright can be found:

- **visual `<file-or-url>`** renders the page in headless Chromium at 1280×800 and 390×844,
  fingerprints the computed styles of every visible element, and runs the same gate.
- **interact `<file-or-url>`** drives the page with reduced motion preferred and checks that the
  console stays clean, every control is reachable by keyboard, focus is visible, and motion
  respects reduced motion. It is advisory: `--enforce` (or `FORGE_ENFORCE=1`) makes a failure
  exit 1.
- **scroll `<file-or-url>`** takes screenshots at scroll checkpoints (`--at`, default
  0,25,50,75,100 percent) and widths (`--widths`, default 1280,390) and checks that animated
  elements change between checkpoints, nothing overflows sideways on a phone, and reduced motion
  is respected.
- **journey `<file-or-url>` --spec `<file>`** walks keyboard and role checkpoints from a JSON
  spec and writes a receipt. `--webmcp-preview` turns on Chrome's WebMCP experiment; it cannot be
  combined with `--remote`.

Taste profiles: `design --taste <name>` and `visual --taste <name>` take the thresholds and the
extra checks of a design profile. This package ships the five profiles as
`global/taste/<name>.json`: `brutalist`, `corporate`, `editorial`, `minimalist` and `playful`.
Without `--taste`, a `DESIGN.md` whose header was written by forgekit's `forge taste` picks the
profile.

## Install

```sh
npm install @codewithjuber/ui-check
npm install -D playwright-core    # optional: the browser tier
```

The browser tier looks for `playwright-core`, then `playwright`, where Node resolves them from
this package, or for the install named by `FORGE_PLAYWRIGHT`. Playwright's own browsers must be
installed (`npx playwright install chromium`), or `CHROME_BIN` must name one.

## Usage

### Command line

```sh
ui-check contrast "#777" "#fff"
ui-check contrast "oklch(0.55 0.1 250)" "#fff" --large --json
ui-check design src/components/Card.tsx
ui-check design src/components/*.tsx --theme src/app/globals.css --taste editorial
ui-check visual http://localhost:3000
ui-check interact http://localhost:3000 --enforce
ui-check scroll landing.html --at 0,50,100
ui-check journey http://localhost:3000 --spec journey.json --json
```

```console
$ ui-check contrast "#777" "#fff"
  contrast #777 on #fff: 4.48:1  →  fail (FAILS AA — normal text needs 4.5:1)

  ASSERT (deterministic): contrast, focus-visible, alt-text, form-labels, tap-target, reduced-motion, spacing-scale, radius-levels, shadow-levels, palette-size
  ADVISE (subjective, human-only): visual hierarchy / type-scale balance, which pattern fits (chatbot vs copilot vs canvas), error-message clarity, empty-state usefulness …
```

Without Playwright, `visual`, `interact` and `scroll` print that no browser runtime is installed
(`playwright is not installed`, or for `interact`, `no browser runtime`) and how to add one,
and exit 0: a missing optional tier is not a failure. `journey` writes an `incomplete` receipt and
exits 1, because a journey nobody walked did not pass.

Two flags in the help belong to forgekit's project ledger, which this package does not have:
`fingerprint --mint` and `interact --record` are refused with exit 1. `design` and `visual` then
gate on the template distance and the checks alone, never against a stored project design.

`--json` prints the result as JSON. `ui-check --help` lists the subcommands and flags, and
`ui-check --version` prints the version.

Exit status: `0` when the check passed, when the browser tier was skipped, or when `interact`
failed without `--enforce`; `1` for contrast below AA, a design or visual verdict of fail or
insufficient-signal, `interact` failing with `--enforce`, sideways overflow on a phone, a journey
that failed or was incomplete, a refused flag, or a usage error.

### Library

```js
import { contrastReport } from "@codewithjuber/ui-check/contrast";
import {
  fingerprintText,
  overallVerdict,
  scaleChecks,
  uiGate,
} from "@codewithjuber/ui-check/fingerprint";

contrastReport("#777", "#fff"); // { ratio: 4.48, level: "fail", passesAA: false, required: { aa: 4.5, aaa: 7 }, … }

const fp = fingerprintText(".card { color: #3b82f6; padding: 16px; border-radius: 12px; }");
const gate = uiGate(fp); // { pass, verdict, slop, conform, violations }
overallVerdict(gate, scaleChecks(fp)); // "pass" | "fail" | "insufficient-signal"
```

`./visual`, `./interact`, `./scroll` and `./journey` export `visualGate`, `runInteractions`,
`scrollCheck` and `runJourney`; each can be given Playwright (or a function that finds it) as an
option, and otherwise finds it as the command line does.

## Network use

- `contrast`, `fingerprint` and `design` read local files only.
- `visual`, `interact`, `scroll` and `journey` open a local file or a loopback URL (`localhost`,
  `*.localhost`, `127.x.x.x`, `[::1]`, `0.0.0.0`) and refuse any other URL before a browser
  starts, because loading an arbitrary page can leak data. `--remote` allows one; the browser
  then loads that page and whatever the page itself loads.
- Nothing else is contacted. The package never downloads a browser.

## Files it writes

In the folder it runs from, under `.ui-check/`: `visual` saves a screenshot per viewport in
`ui/`, `scroll` saves its screenshots in `uicheck/scroll/`, and `journey` writes
`ui/journeys/<id>/receipt.json` (owner-only; secrets in its detail are redacted). The static
checks write nothing.

## Environment variables

The `FORGE_` names keep forgekit's prefix; a package-specific prefix is future work.

- `FORGE_PLAYWRIGHT`: the Playwright install to use (a module path or name). When set, it is the
  only one tried.
- `FORGE_ENFORCE=1`: `interact` exits 1 on a failed check, as with `--enforce`.
- `CHROME_BIN`: an absolute path to the browser to launch instead of Playwright's own; it must be
  outside the project folder.
- `PLAYWRIGHT_BROWSERS_PATH`: read by Playwright itself, for where its browsers are.
- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in the output.

## Limits

- The checks are measurements, not a design review: contrast, scale and distance from known
  templates. Look at the screenshots; a pass does not mean the design is good or accessible.
- The fingerprint reads CSS and class names with regular expressions, not a CSS engine; the
  rendered gate (`visual`) is the one that sees the cascade.
- The generic-template signatures and the taste thresholds are hand-set.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `ui-check`, which runs this package's
command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to check contrast and design before a UI
change is called done, and the browser checks when Playwright is installed. It needs Node.js 22
or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install ui-check@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/`, `test/` and `global/taste/` are copied unchanged from it, and
`package.json`, `brand.json`, `bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are
generated. Please open issues and pull requests at
<https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/ui-check/blob/main/LICENSE).

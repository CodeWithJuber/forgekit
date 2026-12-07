---
name: ui-check
description: Check a user interface before calling it done - WCAG contrast of colour pairs, a design gate that fails CSS or Tailwind components that look like the generic template, optional taste profiles, and, when Playwright is installed, the rendered page, keyboard reach and focus, scroll checkpoints and keyboard journeys. Use after building or restyling a page or component, when choosing text and background colours, or when asked whether a UI is accessible or distinctive.
---

# ui-check

Runs this plugin's `ui-check` command line in the project folder. It needs Node.js 22 or later.
The static checks read files only; the browser checks open only local files and loopback URLs
unless `--remote` is given.

## Contrast

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" contrast "#777" "#fff"
node "${CLAUDE_PLUGIN_ROOT}/bin.js" contrast "oklch(0.55 0.1 250)" "#fff" --large --json
```

Exit status 1 means the pair fails WCAG AA (4.5:1 for normal text, 3:1 with `--large`). Change
the colour and check again; do not call a failing pair accessible.

## The design gate

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" design src/components/Card.tsx
node "${CLAUDE_PLUGIN_ROOT}/bin.js" design src/components/*.tsx --theme src/app/globals.css
node "${CLAUDE_PLUGIN_ROOT}/bin.js" design src/components/Card.tsx --taste editorial
```

It fails a component that sits too close to the generic template look or sprawls in spacing,
radius, shadow or palette, and prints a fix for each failure. Apply the fixes, then run it
again. `insufficient-signal` means nothing measurable was found: it is not a pass. Name the
Tailwind theme with `--theme` when token utilities stay unresolved. The taste profiles are
`brutalist`, `corporate`, `editorial`, `minimalist` and `playful`.

## In a browser (needs Playwright)

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" visual http://localhost:3000
node "${CLAUDE_PLUGIN_ROOT}/bin.js" interact http://localhost:3000 --enforce
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scroll landing.html
node "${CLAUDE_PLUGIN_ROOT}/bin.js" journey http://localhost:3000 --spec journey.json
```

Without Playwright, `visual`, `interact` and `scroll` say the browser tier is skipped and exit 0:
tell the user it was skipped, never that it passed. `journey` reports `incomplete` and exits 1.
To add the tier, the user runs `npm install -D playwright-core` and
`npx playwright install chromium`. Look at the screenshots `visual` and `scroll` save under
`.ui-check/`: a check that passes is not a design review.

Do not use `fingerprint --mint` or `interact --record`: they need a project ledger this command
line does not have, and are refused.

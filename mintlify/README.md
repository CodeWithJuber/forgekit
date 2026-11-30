# ForgeKit documentation (Mintlify)

This folder is a self-contained [Mintlify](https://mintlify.com) documentation site for
Forge (`@codewithjuber/forgekit`). It is additive — it does not replace the Markdown docs
in `docs/`, `README.md`, `ARCHITECTURE.md`, or `ONBOARDING.md`, which remain the source
of truth. The site content is derived from those files.

## Layout

```
mintlify/
  docs.json            # Mintlify config: theme, colors, navigation
  favicon.svg          # brand favicon (ember on warm-black)
  logo/                # light.svg + dark.svg wordmarks
  introduction.mdx     # choose a task and understand the change workflow
  quickstart.mdx       # install, run the demo, configure a checkout and verify
  installation.mdx     # plugin / npm / github: / dev channels
  concepts/            # config compiler, PCM, pre-action gate, cross-session memory,
                       #   verification gates, model routing
  cli/                 # task-oriented CLI reference
  guides/              # onboarding, memory, dependencies, orchestration, supervised runs, sources
  changelog/           # overview.mdx — generated from CHANGELOG.md by `forge docs render`
```

## Preview locally

Use the Mintlify CLI from this folder to preview the site and check links.

```bash
cd mintlify
npx mint dev
npx mint broken-links --check-anchors
npx mint validate
```

The Mintlify CLI requires Node.js 20.17.0 or newer. ForgeKit itself supports Node.js 22+.

## How deploy works

Mintlify deploys via its **GitHub App**, not via CI. To publish:

1. Sign in at [mintlify.com](https://mintlify.com) and connect the
   `CodeWithJuber/forgekit` repository.
2. Point the project's docs path at this `mintlify/` folder (where `docs.json` lives).
3. Mintlify redeploys automatically on every push to the default branch.

There is deliberately **no deploy workflow** in `.github/workflows/` — the Mintlify App
handles deploys. The only CI added is an advisory broken-link check
(`.github/workflows/docs-links.yml`) that runs on PRs touching this folder.

## Editing

- Pages are MDX with `title` + `description` frontmatter.
- Navigation lives in `docs.json` under `navigation.languages[].tabs[].groups[].pages`; page ids are
  file paths relative to this folder, without the `.mdx` extension.
- Keep content grounded in the real repo docs — Forge has a "no mock data / metrics must
  be real" ethos. Do not add invented features or benchmark numbers.
- **Do not edit `changelog/overview.mdx` between its markers.** The entries are generated
  from `CHANGELOG.md` by `src/changelog_page.js`. Add a [changelog fragment](../changelog.d/README.md) for unreleased work. To refresh the page after a release, run
  `node src/cli.js docs render`. `forge docs check` fails CI when the page is stale, and a
  release (`scripts/bump.mjs`) regenerates it in the release commit.

## Localization

The site is **English-only**. It previously carried five hand-maintained translations
(`ar`, `hi`, `cn`, `zh-CN`, `zh-Hans`); those trees were removed because keeping parallel
prose in sync by hand was the main source of documentation drift — every English fix had
to be re-applied five times, and any miss left the site lagging the code.

To enable Mintlify auto-localization, add the locale codes under `navigation.languages` in `docs.json` and enable AI translation in the Mintlify dashboard. Mintlify refreshes those translations from the English source.

The repository’s [docs maintenance workflow](../.github/workflows/docs-autoupdate.yml) already maintains the English generated references and illustrations with explicit source inputs, including the dashboard preview. Edit the source for generated content and check the proposed output. [Contributor instructions](../CONTRIBUTING.md#updating-documentation-and-visuals)

# Spec: readme-links-and-honest-claims

## Requirements

- **FR-001**: Every hand-written repo-relative link in `README.md` (outside the `forge:render` blocks) is an absolute `https://github.com/CodeWithJuber/forgekit/blob/master/<path>` URL (`/tree/master/` for a directory). Measured by a scan of the README that finds no link target that is neither `http(s):` nor a same-file `#anchor`.
- **FR-002**: README images use `https://raw.githubusercontent.com/CodeWithJuber/forgekit/master/<path>` so they render on npmjs.com. The `<picture>` element keeps its dark `<source>` and light `<img>`. Measured by reading the README.
- **FR-003**: `docsCheck` maps a link whose target is `github.com/CodeWithJuber/forgekit/(blob|tree)/master/<path>` or `raw.githubusercontent.com/CodeWithJuber/forgekit/master/<path>` back to a repository path and reports a `links` error when that path does not exist. When the target is a Markdown file and the link has an `#anchor`, the anchor must be a heading or explicit id of that file. A `..` segment that leaves the repository is reported. Measured by tests.
- **FR-004**: A link to any other host, and any other repository, is untouched by FR-003. Measured by a test.
- **FR-005**: Self-links are also read from HTML attributes (`href`, `src`, `srcset`) so the `<picture>` source is checked. Fenced code blocks stay ignored.
- **FR-006**: README "Measured, with limits" names the real source of each number: bench rows for timings and impact quality (`reports/benchmarks.md`), `research/empirical-refutation/` for 20.2% and 62.1%, `bench/impact_mutation.mjs` for 40%, the `forge squeeze` fixtures in the guide for 81-99%. The sentence "Every number comes from `npm run bench`" is gone. Measured by reading the text; the docs check still passes.
- **FR-007**: The timings (pre-action gate, impact query) and the impact precision and recall in the README and `docs/EVIDENCE.md` equal rows of `reports/benchmarks.md` on u32's branch, and state the date, the machine (AMD EPYC 7282, 16 cores) and that the run was on a loaded, shared runner. Only the numbers change when the coordinator re-measures.
- **FR-008**: Wherever the README or `docs/EVIDENCE.md` describes impact quality, it says: precision about 0.12 at recall 1.00 on six hand-labelled cases, a conservative blast-radius list and not a precise predictor.
- **FR-009**: The README "Works with" table says per host what `forge sync` really writes: its own rules file, or the shared `AGENTS.md` (with any warning), plus MCP and hooks as before. `docs/STRATEGY_2026.md` marks "native config for 10 tools" as the goal and states today's status. `docs/INTEGRATIONS.md` states the same split near the top. Each statement is checked against `src/emit/*.js`.

## Design

Link mapping lives in `src/docs_check.js` next to `checkLinks`. One pure helper turns an absolute self-link into `{path, anchor}` or `null`. `checkLinks` already resolves same-repo `.md#anchor`; the new branch resolves the mapped path the same way and adds a file-exists test. Images: `raw.githubusercontent.com` serves SVG with the right type for `<img>`, so they render on npm.

The branch name `master` is the repository default branch (checked with `git rev-parse origin/master`). If it is ever renamed, the constant `SELF_BRANCH` changes in one place.

## Areas of concern

- A link to a file that exists only on a branch not yet merged passes the check but is a 404 until merge. Accepted: the check reads the working tree.
- The `forge:render` blocks in the README must not be edited. Checked: they hold no relative link today.
- `docs/diagrams/README.md:73` is inside a fenced example block. Left alone (review item T).
- Timings are from a loaded runner (loadavg 9.6) and are inflated. The coordinator re-measures at integration.

## Clarifications

- 2026-11-30: Q Absolute or relative links? A Absolute, Jev's decision.
- 2026-11-30: Q Images? A raw.githubusercontent.com URLs.

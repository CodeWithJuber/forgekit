# Spec: Release detection and action pins

## Requirements

- **FR-001**: `scripts/release_detect.mjs` exports a pure function `detectRelease(input)` that imports nothing but Node built-ins and does no I/O. Input: the pushed commit SHA, the pull requests GitHub associates with it, the commit subjects of each release-branch pull request, the `package.json` version at the pushed commit, and the existing tags (name to the commit each points at). Output: `{release: true, version, pr, tagExists}`, `{release: false, reason}`, or `{release: false, refuse: true, reason}`. Measured by unit tests.
- **FR-002**: A release is a pull request that is merged, whose `merge_commit_sha` equals the pushed SHA, whose base is `master`, whose head is `release/vX.Y.Z` in the same repository, whose commits include one with the subject `chore(release): vX.Y.Z`, and where `package.json` at the pushed commit says X.Y.Z. The release commit does not have to be the merge's 2nd parent: a release branch that was updated from master (2nd parent is a merge, release commit deeper) is still a release. Measured by unit tests, including the PR #347 shape.
- **FR-003**: A push is not a release (`{release: false, reason}`, so the propose phase runs as before) when no associated pull request comes from a `release/vX.Y.Z` branch, when the release-branch pull request is not merged as the pushed commit, when its base is not `master`, or when its head is in another repository. Measured by unit tests.
- **FR-004**: A release-branch merge that cannot be released safely refuses (`refuse: true`; the command prints `::error::<reason>` and exits 1, so neither propose nor finalize runs): `package.json` differs from the branch version, the `chore(release): vX.Y.Z` commit is missing from the pull request, a tag `vX.Y.Z` already points at a different commit, more than one pull request qualifies, or the input is malformed (not a hex SHA, wrong types). Measured by unit tests.
- **FR-005**: A tag `vX.Y.Z` that already points at the pushed merge (lightweight, or annotated and dereferenced to it) is idempotent: the decision is `{release: true, tagExists: true}`, the finalize step does not create or push the tag again, and it still dispatches `release.yml`, which already skips an existing npm version and GitHub Release. Measured by unit tests and a workflow-text test.
- **FR-006**: `gatherReleaseInput` collects the input through an injected JSON getter (default: `gh api <path>`), read-only: `GET repos/{repo}/commits/{sha}/pulls` (retried a bounded number of times while empty, since a merge can reach the push event before the association), `GET repos/{repo}/pulls/{n}` for each candidate from a `release/v…` head (the full object carries `merged` and `merge_commit_sha`), `GET repos/{repo}/pulls/{n}/commits` page by page (100 per page, GitHub's 250-commit cap), and `GET repos/{repo}/git/matching-refs/tags/vX.Y.Z` with an exact-name filter, dereferencing annotated tags through `GET repos/{repo}/git/tags/{sha}`. The command `node scripts/release_detect.mjs --repo <owner/name> --sha <sha> [--package <path>] [--expect <X.Y.Z>]` prints the decision as JSON and writes `release_version`, `tag_exists` and `pr` to `$GITHUB_OUTPUT`. With `--expect`, anything but a release of exactly that version exits 1. Measured by unit tests with a fake getter (offline).
- **FR-007**: In `bump.yml` the detect job and the finalize guard both run `scripts/release_detect.mjs`; no check of the 2nd parent's subject (`HEAD^2`, `.parents[1]`) remains. The detect job checks out the pushed commit and has `pull-requests: read`. The finalize job keeps who tags (`github-actions[bot]`, annotated) and what it tags (the checked-out merge commit, `HEAD`), deletes the release branch and dispatches `release.yml` as before. Measured by a workflow-text test in `test/release_workflow.test.js`.
- **FR-008**: Every `uses:` in every workflow, except the local reusable workflow (`./.github/workflows/…`), names a full 40-character commit SHA followed by a comment with the exact version (`# vX.Y.Z`). `.github/dependabot.yml` keeps the `github-actions` ecosystem, so Dependabot moves the SHA and the comment together. Measured by a test over all workflow files.
- **FR-009**: No workflow pastes a `${{ … }}` expression into a `run:` script; values reach the shell through `env:`. The places found on master 9dc5603 (each moved to `env:`): `ci.yml` smart-select `github.event_name`, `github.base_ref` (a `ref`, which GitHub lists as untrusted), `github.event.before`; `ci.yml` test `needs.smart-select.outputs.tier` and `needs.smart-select.outputs.tests` (built from changed file names in the pull request) as `TIER` and `TESTS`; `bump.yml` detect `github.sha` and `github.repository` (removed by the rewrite). Measured by a test over all workflow files.

## Design

`detectRelease` filters the associated pull requests to those whose head ref is `release/vX.Y.Z`
(X.Y.Z digits only, as `scripts/bump.mjs` produces), then to those merged with
`merge_commit_sha === sha`, then to base `master` and the same repository (when both repository
names are present). Exactly one may remain. Its commit subjects must include
`chore(release): vX.Y.Z`; `package.json` must say X.Y.Z; a tag named `vX.Y.Z` is looked up with
`Object.hasOwn`, so prototype keys never count as tags. The merge commit's parents are deliberately
not an input: the parent shape is what failed.

The CLI writes `release_version=` (empty when not a release), `tag_exists=true|false` and `pr=` to
`$GITHUB_OUTPUT`. The version is validated as digits and dots before it is written, so it cannot
inject another output line.

`bump.yml`: detect checks out the pushed commit (no credentials kept), sets up Node and runs the
command with `GH_TOKEN`. Finalize runs the same command with `--expect "$VERSION"` on
`git rev-parse HEAD` as a separate guard step, then tags only when `tag_exists` is not `true`.

Pins resolved on 2026-11-30 with read-only `GET repos/{o}/{r}/git/ref/tags/{tag}` (annotated tags
dereferenced with `GET repos/{o}/{r}/git/tags/{sha}`); a moving major tag is commented with the
`vX.Y.Z` tag at the same commit:

| Action | Was | Pinned commit | Version |
| --- | --- | --- | --- |
| actions/checkout | v7 | 3d3c42e5aac5ba805825da76410c181273ba90b1 | v7.0.1 |
| actions/setup-node | v7 | 949feb2413d6458794dcd2491c4babbbce0c15c1 | v7.1.0 |
| actions/setup-python | v7 | 6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 | v7.1.0 |
| actions/configure-pages | v6 | 45bfe0192ca1faeb007ade9deae92b16b8254a0d | v6.0.0 |
| actions/deploy-pages | v5 | 368f82528645a54fb793d4d04e342629a3f51346 | v5.0.1 |
| actions/upload-pages-artifact | v5 | fc324d3547104276b827a68afc52ff2a11cc49c9 | v5.0.0 |
| actions/dependency-review-action | v5 (a branch, no such tag) | bbc44d14a204704ccc493733616cd1e93a0321ec | v5.0.1 |
| actions/stale | v11.0.0 | 4391f3da665fdf50b6810c1a66712fb9ba21aa93 | v11.0.0 |
| crazy-max/ghaction-github-labeler | v6 | 548a7c3603594ec17c819e1239f281a3b801ab4d | v6.0.0 |
| github/codeql-action (init, analyze, upload-sarif) | v4.39.4 (annotated) | 1bd86f2fdb4b86187fa4059f16f31a3202acc9ea | v4.39.4 |
| ossf/scorecard-action | v2.6.0 (annotated) | 23f22cd43608bae7a1f1fa2603d7314dee9538a5 | v2.6.0 |

Sources (read 2026-11-30):
- List pull requests associated with a commit — "Lists the merged pull request that introduced the commit to the repository": https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit
- Get a pull request — "If merged as a merge commit, merge_commit_sha represents the SHA of the merge commit" (squash: the squashed commit; rebase: the commit the base was updated to): https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
- List commits on a pull request — "Lists a maximum of 250 commits", `per_page` max 100: https://docs.github.com/en/rest/pulls/pulls#list-commits-on-a-pull-request
- List matching references — prefix match ("other matching head refs that start with the word"): https://docs.github.com/en/rest/git/refs#list-matching-references
- Token permissions: commit pulls and pull commits need Pull requests (read); matching-refs and git tags need Contents (read): https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
- Script injections — expressions in `run:` are evaluated before the shell runs; contexts ending in `ref`, `head_ref`, `title`, `body`, `message`, `name` … are untrusted: https://docs.github.com/en/actions/concepts/security/script-injections
- Secure use — "Pin references to actions to a commit SHA"; untrusted values go through an intermediate environment variable: https://docs.github.com/en/actions/reference/security/secure-use
- Dependabot — "Dependabot updates the version documentation of GitHub Actions when the comment is on the same line": https://docs.github.com/en/code-security/dependabot/ecosystems-supported-by-dependabot/supported-ecosystems-and-repositories

## Areas of concern

- Association lag: the commit-to-pull-request association might not exist yet when the push event runs. The getter retries an empty list `PULLS_ATTEMPTS` times, `PULLS_RETRY_MS` apart (hand-set). A merge whose association never appears is "not a release", the same failure mode as before but rarer; the propose phase then re-opens the release PR and the maintainer sees it.
- The documented schema of the commit-pulls list does not show `merge_commit_sha`, so each release-branch candidate is re-read with Get a pull request, whose object has `merged` and `merge_commit_sha`.
- Squash or rebase merges: `merge_commit_sha` is then the squashed commit or the new base tip, which is still the pushed SHA, so the decision holds; the release commit is still among the pull request's own commits.
- A release pull request has a handful of commits; the 250-commit cap of the commits list is far away. Pages are read until a short page, at most 3.
- Refusal fails the detect job, so neither propose nor finalize runs on that push; the next ordinary push behaves normally, so nothing wedges.
- `docs/RELEASING.md` describes 2nd-parent detection (lines 11-13, 32-35, 205-206). It is outside this unit's files; the coordinator updates it at integration.
- GitHub also documents a workflow dependency lockfile that "supersedes SHA pinning"; adopting it is a separate decision. The decision here is pin-all.
- Scorecard's `publish_results` restricts the workflow's shape; SHA pins are what its own check asks for.

## Clarifications

- 2026-11-30: Q The brief lists the merge's parents as an input. Should the decision use them? → A No. Parent shape was the root cause; the decision uses GitHub's record of which pull request the pushed commit merged. Parents are not read.
- 2026-11-30: Q What does "refuses" mean for the detect job? → A The command exits 1 with `::error::`, so the job fails and neither propose nor finalize runs on that push.
- 2026-11-30: Q On an idempotent re-run (tag already on this merge), should finalize dispatch `release.yml` again? → A Yes: that is the recovery path when an earlier run tagged and then failed; `release.yml` skips an npm version and GitHub Release that already exist.
- 2026-11-30: Q Recover v2.1.0 and v2.2.0? → A No. It would publish to npm and could move `latest`; the owner decides.

# Agent notes

## CI runs on our own runner, and GitHub bills nothing

Every workflow job runs on `runs-on: [self-hosted, linux, x64, @@SHORT@@]`, a runner on the
owner's server (the github-runners kit). It is GitHub's own runner image on Ubuntu 24.04, with
Docker, but none of the extra tools of GitHub's hosted image. `scripts/ci/no-github-billing.sh`
runs first in CI and fails on anything GitHub bills for. Never add:

- a GitHub-hosted runner (`ubuntu-latest`, `windows-*`, `macos-*`), or a `runs-on` that is an
  expression, a variable or a runner group;
- `actions/upload-artifact`, `actions/download-artifact` or GitHub Pages deploys: write reports, and
  files that a later job of the same run needs, to `$CI_RESULTS_DIR/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT/`;
- `actions/cache`, a `cache:` input, `package-manager-cache: true` or a Docker `type=gha` cache: the
  runner keeps npm, pip, pnpm, Gradle, Playwright and Docker caches on its own disk already;
- pushes to GitHub Packages (`ghcr.io`, `*.pkg.github.com`), CodeQL, or another repository's
  reusable workflow;
- `services:` or `container:`: start what a job needs with `docker run -d -p 127.0.0.1:PORT:PORT`
  and remove it in an `if: always()` step.

Install languages with the setup actions (setup-node with `package-manager-cache: false`,
setup-python, setup-java), never assume them. Jobs run one at a time on this runner.

This repository's runner has no Docker daemon (`KIT_DOCKER=no` in github-runners).

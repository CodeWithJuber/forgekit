### Fixed

- **The Mintlify changelog page no longer fails `forge docs check`.** The site's phantom-variable
  check read `mintlify/changelog/` like any curated page, so the v2.6.0 release, whose notes
  mention a `FORGE_X` placeholder, failed the quality gate. The changelog page is history rendered
  from `CHANGELOG.md`, and like `CHANGELOG.md` it may name variables since removed. The check now
  skips it, and still flags a variable nothing reads on every other page.

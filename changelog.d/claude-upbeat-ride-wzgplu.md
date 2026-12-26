### Added

- **Private child repositories keep their own runner.** A child manifest with `"selfHosted": true`
  builds workflows for `[self-hosted, linux, x64, <name>]` with the billing guard in front, so a
  rebuild no longer puts a private repository back on GitHub's billed runners. It is set on the 18
  children whose repositories are private; children without it are built exactly as before.

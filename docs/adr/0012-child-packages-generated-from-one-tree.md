# ADR 0012: Child packages are generated from the one tree

- Status: accepted
- Date: 2026-12-07

## Context

ADR 0009 keeps forgekit as one repository and one npm package, and says a piece is split out
only when someone needs it without the CLI. Two things have changed since:

- Some pieces are useful to people who will never install the CLI: the agent drivers, the
  certified answers, the email audit.
- Some commands, such as the email audit, have nothing to do with forgekit's core job. They
  belong in a package of their own.

The owner decided to publish such pieces as standalone open-source packages, each with its own
GitHub repository. ADR 0009 gave four reasons against sub-packages. A package generated from the
one tree meets each of them:

- **`install.sh` never runs `npm install`.** forgekit never depends on a child, so the installer
  channel needs nothing new. A child is built from forgekit's files, not the other way round.
- **`dependencies` must stay empty.** A child's generated `package.json` has no dependencies
  either, and forgekit's own list is untouched.
- **Each package needs its own trusted publisher.** This is still true. It is a cost the owner
  accepts, so the number of packages is capped (see Decision and Consequences).
- **The three install channels point at one tree.** They still do. Code is edited only in the
  forgekit tree. A child is a build output of that tree.

## Decision

forgekit stays one repository with one tracked `package.json`, no workspaces and an empty
`dependencies`. ADR 0009 stays accepted. This ADR amends its last two consequences ("A piece is
split out only when someone needs it without the CLI" and "Users who want one piece install its
plugin entry; they do not get a separately versioned npm package"). A piece may now also ship as
a child package, as set out here.

- **Mirror children.** A piece forgekit keeps using is edited only in forgekit. A tracked manifest
  `children/<name>/manifest.json` names its files, tests and npm metadata. The stdlib-only script
  `scripts/children.mjs` reads the manifest and builds a complete standalone package tree outside
  the repository, with a generated `package.json`. It refuses an output directory inside the
  repository, so the one-`package.json` rule holds.
- **Moved children.** A side tool leaves forgekit. After the owner publishes it, forgekit's
  command prints a one-line "now lives in …" notice on stderr for one minor release. The next
  minor release, named in `removeIn`, is the hand-over: in one change forgekit deletes the
  command's own files and `children/<name>/` and sets `removed`. From then on the child's own
  repository is its source of truth and it is no longer generated from forgekit; files it received
  through a bundle (`src/brand.js`, `src/fmt.js` and so on) stay in forgekit and stay in the child
  as its own copies. The `MOVED` entry stays, so `forge <command>` keeps printing the pointer.
  Before the hand-over a moved child is generated like a mirror child. The notice is off until
  the child's `published` field is set, so forgekit never says a package exists before it does.
  A test enforces the pairing: an entry whose `removed` is null needs a manifest of kind `moved`,
  an entry with `removed` set has none, and a `moved` manifest needs an entry.
- **Names.** `@codewithjuber/<name>` on npm and `CodeWithJuber/<name>` on GitHub.
- **Versions.** The manifest holds a series such as `0.1`. A release takes the next patch number
  and records the forgekit commit and a content hash in the child's `package.json`. An unchanged
  hash means no release. forgekit pull requests do not bump child versions.
- **Checks.** Every relative import of a child's files resolves inside the child, and bare imports
  are Node built-ins only. forgekit naming left in copied files (`forge`, `FORGE_`, `.forge`,
  `forgekit`) is allow-listed per file with an exact count and a reason: a new hit fails and so
  does a stale entry. The quality gate runs `node scripts/children.mjs check --isolated`, which
  builds each child outside the repository, runs its own tests there and installs it from its own
  tarball.
- **Promotion and retirement.** A mirror child that gains outside contributors can become its own
  source of truth. A child with no outside use after two forgekit minor releases stops being
  published.
- **Pace.** Amended 2026-12-07 (see "Amendment" below): building children is not paced.
  Publishing to npm stays at most three packages per wave, and a wave starts when the previous
  one is published and green.
- **Pilots.** `agent-drivers` (mirror, library), `certify` (mirror, library only for now) and
  `mail-audit` (moved, library and CLI).
- **Not in this decision.** The job that pushes a child's tree to its own repository and publishes
  it comes in a later change, once the repositories exist. The catalogue and the runbook are in
  `docs/PACKAGES.md`.

## Amendment, 2026-12-07

The owner decided the following. The original decision above stands, except where this section
says otherwise.

- **Pace.** The first version capped each wave at three packages. Now only publishing is capped.
  Building and testing children is not paced, so any number of children may exist in
  `children/` and pass the children check. At most three packages are published to npm per wave,
  and a wave starts when the previous one is published and green. The reason for the cap is
  unchanged: each package needs its own trusted publisher and a manual first publish.
- **More packages now.** `humanize`, a security kit (published as `agent-security`) and impact
  analysis (atlas, published as `code-atlas`) become children, and so do three candidates found
  by measuring import closures: `appstore-check`, `decide` and `vector-search`. The catalogue in
  `docs/PACKAGES.md` has the list and the state of each.
- **Each tool package is also a Claude Code plugin**, and all of them are listed in one
  marketplace repository, built by `scripts/children.mjs marketplace`.
- **The rest of forgekit's skills, agents and hooks** are republished as theme plugins that need
  the `forge` command line. These are plugins only: they have no npm package, so the pace cap
  does not count them.
- **Scope.** A child may now be a plugin with no npm package (manifest kind `plugin`). The
  rules of this ADR for names, checks and "forgekit never depends on a child" apply to it as
  well. Plugin names are not scoped (`forge-core`, not `@codewithjuber/forge-core`).

## Consequences

- Strangers can install one piece without the CLI, and forgekit keeps one source of truth for it.
  A moved tool stops weighing on forgekit's core.
- forgekit's zero-dependency rule and the boundary test hold: no `workspaces` key, exactly one
  tracked `package.json`.
- Contributor cost: an import added to a mirrored file can fail the children check, because the
  child must stay self-contained. The check names the child, the file and the import. The fix is
  to cut the import or to add the file to the child's manifest. `CONTRIBUTING.md` says so.
- Each published package needs its own npm trusted publisher, and the first publish of a new
  package is done by hand. That is why publishing is capped at three packages per wave.
- Brand strings in copied files need an allow-list entry with a count and a reason. This is
  small work per file, and it keeps forgekit naming from leaking into a child unseen.
- `mail-audit` needs two small extractions in forgekit (`src/private_address.js` and
  `src/commands_mail_audit.js`) so the child does not pull in unrelated code.
- The `certify` CLI is deferred. `src/cli/certify.js` pulls in 27 files, so `certify` ships as a
  library only for now.
- The push-and-publish job is a later change. Until it lands, a child is built and tested in CI
  but not pushed or released, and `published` stays null.
- A child that nobody uses is one more thing to look after. The retirement rule limits that.

## Alternatives considered

- **Workspaces or sub-packages in this repository.** Rejected by ADR 0009 for the four reasons
  above, and still rejected.
- **Hand-copy the code into each child repository.** Rejected: two copies drift apart, and a fix
  made in forgekit would not reach the child.
- **Make forgekit depend on its children.** Rejected: it breaks the empty `dependencies` rule and
  the installer channel.
- **Leave side tools in forgekit.** Rejected by the owner: they have nothing to do with the core
  job.

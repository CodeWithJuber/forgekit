# @codewithjuber/appstore-check

Pre-submission checks for the App Store and Google Play, run on the project folder of an iOS,
Android or Expo app before you upload a build. Each finding cites Apple's or Google's own page.
A command line, `appstore-check`, and a library. Node.js 22 or later, ES modules only, no
dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
command still exists in forgekit as `forge appstore` for now; it is moving to this package.

## What it does

It reads the project's files (Info.plist and the Xcode project's build settings,
`PrivacyInfo.xcprivacy`, `AndroidManifest.xml`, the Gradle files, Expo's `app.json`,
`package.json`, `pubspec.yaml` and the app's source) and reports each problem with a level
(`error`, `warn` or `info`), the rule, where it was found, a fix, and the page the rule comes
from. `appstore-check rules` lists every rule.

- **iOS:** a protected resource used without its purpose string, an empty or placeholder-like
  purpose string, no privacy manifest in an app that uses required-reason APIs, a required-reason
  API not declared (ITMS-91053) or declared without an approved reason, App Tracking
  Transparency and the privacy manifest disagreeing, accounts without in-app deletion
  (5.1.1(v)), a third-party login with no equivalent option (4.8), In-App Purchase without a
  restore path and payment SDKs (3.1.1), placeholder text (2.1), no in-app privacy policy link
  (5.1.1(i)), and App Transport Security turned off.
- **Google Play:** `targetSdk` below Play's current requirement, restricted permissions
  (`QUERY_ALL_PACKAGES`, background location, photos and videos, SMS and call log, all files
  access), a debuggable build, cleartext HTTP, and the sensitive permissions to declare in the
  Data safety form.

Each rule records the date its source was read (`checked`). A clean scan is not an approval.

## Install

```sh
npm install @codewithjuber/appstore-check
```

## Usage

### Command line

```sh
appstore-check scan                      # the current folder
appstore-check scan ./mobile --platform ios --json
appstore-check scan --with "npm run lint:store"
appstore-check rules --platform android
```

`--platform` is `ios`, `android` or `all` (the default). `--with "<command>"` also runs a checker
you installed (your own compliance script, for example) in the project folder, and reports its
exit code and output. `--json` prints the result as JSON. `appstore-check --help` lists the
flags, and `appstore-check --version` prints the version.

Exit status: `0` when no finding is at error level (and the `--with` command exited 0); `1` for
an error-level finding, a failed `--with` command, or bad input.

### Library

```js
import { scan, RULES } from "@codewithjuber/appstore-check";

const r = scan("./mobile", { platform: "ios" });
r.summary; // { error: 1, warn: 2, info: 0 }
r.findings[0]; // { rule, level, platform, message, file, line, fix, source }
r.ok; // false when a finding is at error level
RULES.length; // every rule, with its source page and the date it was checked
```

`./rules` exports the rule table and the required-reason API list on their own.

## Network use

None. It reads the project's files and writes nothing. The only other program it starts is the
command you pass with `--with`, through the platform shell (`/bin/sh` or `cmd.exe`), in the
project folder, for at most five minutes.

## Limits

- It reads files; it does not build the app, run it or open the store consoles. Anything decided
  at review time (screenshots, metadata, how the app behaves) is out of reach.
- Account deletion, login options, restore purchases and the privacy policy link are found by
  searching the code for the usual patterns, so they are warnings, not errors: a project that
  does it in an unusual way can be flagged, and one that only appears to do it can pass.
- Store rules change. Each rule says when its source was read; check the cited page before you
  submit.
- It reads no environment variables except `NO_COLOR`, `FORCE_COLOR`, `TERM` and `COLORTERM`
  for colour.
- The project walk skips forgekit's state folder (`.forge`) along with other tool folders.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `appstore-check`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` when you prepare an app for
store submission. It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install appstore-check@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/appstore-check/blob/main/LICENSE).

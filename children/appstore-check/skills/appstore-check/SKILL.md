---
name: appstore-check
description: Check an iOS, Android or Expo app project against App Store and Google Play rules before a build is submitted - purpose strings, the privacy manifest and required-reason APIs, tracking, account deletion, login options, restoring purchases, Play's target API level and restricted permissions. Use when the user prepares a release or a store submission, or asks why a build was rejected.
---

# appstore-check

Runs this plugin's `appstore-check` command line. It needs Node.js 22 or later. It reads the
project's files only: no build, no network, nothing written.

## Scan the project

Run it on the app's folder (the current folder when none is given):

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan ./mobile --platform ios
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan ./mobile --json
```

`--platform` is `ios`, `android` or `all` (the default). Exit status 1 means at least one
finding at error level, which a store is likely to reject.

Each finding names the rule, the file, a fix and the Apple or Google page the rule comes from.
Fix errors first, then warnings. Warnings about account deletion, login options, restoring
purchases and the privacy policy come from searching the code; confirm them in the code before
changing anything.

## List the rules

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" rules --platform ios
node "${CLAUDE_PLUGIN_ROOT}/bin.js" rules --json
```

## Add the user's own checker

When the user has a compliance script of their own, run it alongside; its exit code and output
are added to the report:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" scan --with "npm run lint:store"
```

`--with` runs the command through the shell in the project folder, so pass only a command the
user gave you.

## Reporting

A clean scan is not an approval: say so, and point the user to the cited pages for anything
decided at review time (screenshots, metadata, how the app behaves).

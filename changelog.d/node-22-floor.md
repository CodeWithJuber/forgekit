### Removed

- **Node.js 20 support.** Node 20 reached end-of-life on 2026-04-30. ForgeKit now needs
  Node.js 22 or newer: `package.json` `engines` is `>=22`, and CI tests Node 22 and 24.
  `forge doctor` reports Node 20–21 as a warning (end-of-life, no longer tested) and anything
  older as a failure. Node 22 itself reaches end-of-life on 2027-04-30.

# Intent: README links that work everywhere, and claims that match the code

Three outside reviews (2026-11-30) found that the README breaks outside GitHub and says things the code or the reports do not back.

- 17 Markdown files the README links to are not in the npm tarball, so those links are dead on npmjs.com and in an installed copy. Jev decided: use absolute GitHub links.
- "Every number comes from `npm run bench`" is false. Some come from `research/empirical-refutation/`, one from `bench/impact_mutation.mjs`, one from fixtures in the guide.
- The README quotes old timings (851 ms, 1.68 ms) and an old impact precision (0.17).
- "Native config for 10 tools" overstates what `forge sync` writes for most hosts.

Done when: the README links resolve on every renderer, the docs check keeps them honest, each number names its real source, and each host row says what the emitter really does.

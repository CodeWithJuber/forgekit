# Intent: the benchmark refuses an empty atlas

## Goal
`npm run bench` must never report impact quality from an atlas that indexed nothing, and must
produce the same atlas wherever the checkout is named.

## Why
An outside review (2026-11-30) ran the bench from a checkout whose directory was named `bench`.
`copyRepo()` filtered on `basename(src)`, so the root itself was rejected, the copy was empty,
the atlas indexed 0 files, precision and recall printed 0 and the run exited 0. A checkout named
`current-run` indexed 1,325 files. Evidence: review-evidence/06-bench/.

## Out of scope
Other benchmark suites, README numbers (the docs unit edits README.md).

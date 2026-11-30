### Added

- **`forge choose <decision.json>`** chooses between options with the maths shown. Musts remove
  options (an unknown fact on a must removes it too), a weighted score ranks the rest, the exact
  weight change that would flip the pick is listed, and the share of 5,000 weightings drawn
  around yours (seeded) shows how robust the pick is. It ends with one sentence that justifies
  the pick, a cheap test to run before committing, and the `forge decide` line to record it.
  `forge choose questions databases` prints a yes/no/unsure questionnaire and a decision file
  to fill in; `forge choose catalogs` lists the catalogs. No model and no network are used.
- **`data/choices/databases.json`**: documented capabilities of PostgreSQL 19.0, MySQL 9.7.4.1
  LTS, SQLite 3.54.1, MongoDB 9.0.8 and Redis 8.12.0, each citing the vendor's own page and the
  date it was read. Facts that could not be confirmed are left out rather than guessed.
- `src/mathcore/sample.js`: a seeded generator, gamma and Dirichlet sampling, shared by any
  module that needs repeatable draws.

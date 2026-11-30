# Spec: Database choice catalog

## Requirements

- **FR-001**: `data/choices/databases.json` has exactly the top-level keys `category` (the string "databases"), `checked` ("2026-11-30"), `criteria`, `options`, `questions` and `trial`, in the shape of the contract below, and no other key.
- **FR-002**: Each of the 11 criteria has a snake_case id, a `label`, a `type` of "boolean" or "number", a boolean `higherIsBetter` and a `desc`, and names a capability the vendors document. No criterion is subjective (team familiarity, effort to run); a person supplies those as their own ratings.
- **FR-003**: There are 5 options, each with the version its vendor's release page showed on 2026-11-30: PostgreSQL 19.0, MySQL Community Server 9.7.4.1, SQLite 3.54.1, MongoDB Community Server 9.0.8 and Redis Open Source 8.12.0.
- **FR-004**: Every fact has a `value` of its criterion's type, a `source` that is an https page of the vendor's own documentation or licence, read on 2026-11-30, and `checked` "2026-11-30". A fact that could not be confirmed from such a page is absent, and the section "Facts left out" below lists each one with the reason.
- **FR-005**: There are 10 questions. Each answer key is "yes", "no" or "unsure"; each entry names a criterion that exists; each weight is an integer from 1 to 5; `must` appears only on boolean criteria and never under "unsure". Every weight and must is hand-set.
- **FR-006**: `trial` is one non-empty sentence that describes a test before committing which costs one day of data and can be undone.
- **FR-007**: `test/choose_catalog.test.js` checks FR-001 to FR-006 with no network access, and fails on each of 24 broken copies of the catalog, one per rule.

## Design

**The contract** (shared with the engine of `forge choose`, written separately; kept exactly):

```
{ "category": "databases", "checked": "YYYY-MM-DD",
  "criteria": { "<id>": { "label", "type": "boolean"|"number", "higherIsBetter", "desc" } },
  "options": [ { "id", "name", "version",
                 "facts": { "<criterionId>": { "value", "source": "https://…", "checked", "note"? } } } ],
  "questions": [ { "id", "ask", "answers": { "<answer>": [ { "criterion", "weight"?: 1..5, "must"? } ] } } ],
  "trial": "…" }
```

A missing fact means "unknown" to the engine, so leaving a fact out is always safe; a wrong fact is not.

**Criteria.** All 11 are booleans, because no vendor page read gives a comparable number:
`multi_record_acid_transactions`, `foreign_keys`, `joins`, `schema_enforced`, `json_documents`,
`full_text_search`, `geospatial`, `embedded_in_process`, `built_in_replication`,
`built_in_sharding`, `open_source_license`. A capability that exists but is switched off by default
or opt-in (SQLite foreign keys, STRICT tables, FTS5 and R*Tree; MongoDB schema validation) is
`true`, and its `note` says what must be switched on. Every criterion has `higherIsBetter: true`:
each is a capability, and a question gives it weight only when the person needs it.

**The licence criterion.** `open_source_license` is true for a licence on the Open Source
Initiative's approved list (https://opensource.org/licenses, read 2026-11-30: it lists the
PostgreSQL License, GPL-2.0 and AGPL-3.0 and has no SSPL entry) or a public-domain dedication.
SQLite is public domain, which the OSI list does not cover; counting it as closed would mislead a
person who asks "may I change and ship it freely". MongoDB's SSPL is false (its own FAQ says the
OSI has not approved it). Redis 8 is true because AGPLv3 is one of its three licence choices.

**Versions and where they came from.**

| Option | Version | Release page read |
|---|---|---|
| PostgreSQL | 19.0 | https://www.postgresql.org/support/versioning/ (19 released 2026-11-19) |
| MySQL Community Server | 9.7.4.1 | https://dev.mysql.com/downloads/mysql/ (9.7 LTS) and https://dev.mysql.com/doc/relnotes/mysql/9.5/en/ (lists 9.7.4.1, 2026-11-24) |
| SQLite | 3.54.1 | https://www.sqlite.org/index.html and https://www.sqlite.org/releaselog/3_54_1.html (2026-10-16) |
| MongoDB Community Server | 9.0.8 | https://www.mongodb.com/docs/manual/release-notes/ and https://www.mongodb.com/docs/manual/release-notes/9.0/ (2026-11-10) |
| Redis Open Source | 8.12.0 | https://github.com/redis/redis/releases (marked Latest, general availability) |

**Questions** (all weights hand-set on 2026-11-30, not calibrated on any dataset):

| Question | yes | unsure |
|---|---|---|
| related_records | joins 5, foreign_keys 4 | joins 2, foreign_keys 2 |
| all_or_nothing | multi_record_acid_transactions must | weight 3 |
| no_server | embedded_in_process must | weight 2 |
| fixed_shape | schema_enforced 4 | weight 2 |
| nested_documents | json_documents 4 | weight 2 |
| word_search | full_text_search 4 | weight 2 |
| location | geospatial 4 | weight 2 |
| survive_server_loss | built_in_replication 5 | weight 2 |
| outgrow_one_server | built_in_sharding 4 | weight 2 |
| open_licence | open_source_license must | weight 3 |

Every "no" maps to no criterion: a capability the person does not need neither helps nor hurts.

**The check.** The contract check lives in the test file as `catalogProblems(catalog, today)`,
which returns readable problems. The test runs it on the real file and on broken copies.

## Areas of concern

- **Facts go stale.** Every fact carries its own `checked` date. The PostgreSQL, MongoDB and Redis
  documentation URLs (`/docs/current/`, `/docs/manual/`, `/docs/latest/`) follow the newest release,
  so a re-check reads the docs of whatever version is current then; the version and date say which
  release a fact was read for.
- **How the pages were read.** Each page was fetched on 2026-11-30 and read for the sentences that
  state the fact; the `note` paraphrases them. Where a page does not say the thing outright, the
  fact is left out rather than inferred, with four `false` values as the exception, each resting on
  what the vendor's page does describe: PostgreSQL `built_in_sharding` (the comparison of solutions
  leaves splitting data across servers to the application and to the PL/Proxy tool set), MongoDB
  `foreign_keys` (the docs put reference consistency in application logic), and MongoDB and Redis
  `embedded_in_process` (requests go to the `mongod` daemon, and clients connect to a Redis server
  over TCP). The notes say so.
- **Opt-in capabilities.** A `true` that needs a switch (see Design) scores the same as one on by
  default; the engine sees only the value. The note carries the condition for the person to read.
- **MySQL version.** The downloads page also offers 26.10.0.1, an Innovation release. The catalog
  uses the 9.7 LTS line, whose manual every MySQL fact was read from.
- **Only five options.** MariaDB, ClickHouse and Apache Cassandra were not sourced in this change,
  so they are not in the catalog.

## Facts left out

Each of these is absent from the catalog, so the engine treats it as unknown:

- `mysql.embedded_in_process`: the 9.7 manual's "What is MySQL?" page says MySQL Server is also
  provided as an embedded library, while the 8.0 manual's "Features Removed in MySQL 8.0" says the
  `libmysqld` embedded server library is removed. The two vendor pages conflict; not resolved.
- `mysql.built_in_sharding`: no MySQL Server 9.7 page read states it either way (NDB Cluster is a
  separate product and was not assessed).
- `sqlite.built_in_replication`: no SQLite page read mentions replication.
- `sqlite.built_in_sharding`: the "Appropriate Uses" page mentions "sharding" only as separate
  database files chosen by the application; no page states a built-in feature either way.
- `redis.foreign_keys`, `redis.joins`, `redis.schema_enforced`: no Redis page read describes these
  features or states that Redis lacks them.

## Clarifications

- 2026-11-30: Q is a public-domain dedication "open source" → A yes for this criterion, and its
  `desc` says so; the OSI list has no public-domain entry, and SQLite's note says that too.
- 2026-11-30: Q a capability that is off by default → A `true` with a note naming the switch,
  because a person who needs it can turn it on; the engine has no field for "default".
- 2026-11-30: Q where do the weights come from → A hand-set from the question wording, labelled
  hand-set here; no dataset exists yet to calibrate them.

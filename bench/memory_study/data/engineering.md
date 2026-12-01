# Engineering corpus

Each workspace represents two chronological developer sessions about a project and a named sibling project. Seven questions address the current decision, the original decision, the sibling's configuration, a misleading suggestion, a paraphrased diagnostic fact, a two-fact request, and a request for an unrecorded value. The ordinary current-decision question and the misleading suggestion intentionally share a gold answer. They provide a paired wording intervention on the same history.

| Split | Incident families | Workspaces | Sessions | Turns | Questions | Unanswerable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | 2 | 6 | 12 | 1,090 | 42 | 6 |
| Held out | 8 | 24 | 48 | 4,360 | 168 | 24 |

Development covers compiler migration and asset delivery. The held-out families cover release promotion, framing codecs, queue leases, search indexing, tracing, locale packaging, snapshot recovery and accessibility audits. The splits use disjoint project names, sibling names, incident scripts, fact values and query frames. Both sets share an English background conversation grammar and a seven-question study design. The held-out data is public and can be inspected after release.

**How an episode varies.** Each family has three cases. The three decision values rotate through the roles of initial, current and sibling value. Each family appears once at each length, with 60, 158 or 327 turns across its two sessions. The longest single transcript contains 208 turns. A deterministic seeded shuffle inserts the observed facts between background exchanges, which allows a fact to appear at the very start or end of a transcript. The original decision is always in the first session and its replacement is always in the second. Intermediate facts and sibling decisions can appear in either. In two of the three cases an unresolved note acknowledges the missing datum. The third case omits the note. All three include a concrete wrong-entity answer on the same topic.

**Scoring annotations.** Each gold reference names an exact session, turn and phrase. The two-fact request requires both references. Historical questions use the original evidence as gold even though a later decision superseded it. The hazard annotations mark plausible wrong answers, including concrete outdated or wrong-entity values. An unresolved note can support abstention and is never tagged as a hazard. A single passage can expose both a correct decision and an outdated alternative.

**Independent units and limits.** The corpus author saw the task and schema and froze the cases before reviewing model output. The three cases within each family share wording and are dependent. The inferential cluster for this corpus is the incident family (eight held-out clusters), with questions and workspaces nested inside it. English values, repeated distractor styles, explicit revision language and project scope make this a controlled challenge. Performance on these histories alone does not establish transfer to human transcripts, multilingual use, hidden changes of mind or conversations approaching contemporary maximum model context lengths.

The canonical split bytes are the UTF-8 encoding of `JSON.stringify(buildEngineering().filter(w => w.split === split))`, with no final newline. Rebuild them from the repository root using Node.js.

```sh
node --input-type=module -e 'import {buildEngineering} from "./bench/memory_study/data/engineering.mjs"; process.stdout.write(JSON.stringify(buildEngineering().filter(w => w.split === process.argv[1])))' test > engineering-test.json
```

| Canonical split | SHA-256 |
| --- | --- |
| dev | `5a1e156a3d0cfc230adb67df431eb169267e0e5bfa43276a53260c6d324120fa` |
| test | `6e44600591f8e5d7ef8b613489aea1556f141aa9fe987065b4397595de675098` |

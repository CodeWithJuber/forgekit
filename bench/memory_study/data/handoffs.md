# Handoffs test set

Handoffs contains ten fictional workspaces, thirty short conversations and 164 turns. Each workspace follows a different group across three conversations in transcript order. Subjects include a map clinic, a lantern walk, an oral history archive, a relay, a book jacket, a dance rehearsal, a weaving class, a drinks tasting, a shore count and a museum clock.

The conversations, bare questions and evidence annotations were authored directly for this study by an AI author assigned to the corpus alone. The author received the exchange schema and challenge categories. It did not inspect ranking implementations, see engineering-workspace data or receive test results during authorship. The wording is invented dialogue. No participant transcripts or personal data were used.

## Test design

Each workspace contributes seven questions, one per row. A workspace contains all the searchable text for its questions. The episode identifier, question kind, source citations and quote annotations are evaluator metadata. Session letters preserve transcript order. A source turn number starts at one in each session.

| Kind | Count | What the question asks |
| --- | ---: | --- |
| current | 10 | The operative decision after a change |
| historical | 10 | What the original instruction actually said |
| paraphrase | 10 | A detail expressed using different wording |
| multi-evidence | 10 | Two details that must be supported jointly |
| misleading | 10 | A scope or premise distinction, usually involving two plausible referents |
| missing | 10 | A detail the available record cannot establish |
| direct | 10 | A straightforward detail without a competing version |

The wrong scope matters. The keeper's birth year does not establish the interviewer's birth year. The width of an atlas case does not establish the width of a bench. Five missing questions have specific, annotated distractors. Other missing cases include explicit statements that a fact is unavailable. These subtypes pose different tests for a system that abstains.

Annotators recorded sufficient sets of source-specific substrings in `gold`. Any one complete set is sufficient. More than one set appears when distinct recorded statements directly answer the same question. The ten multi-evidence questions require two different turns each. A missing question has no sufficient set. The 27 `hazards` identify particular stale, premature or wrong-scope claims. Returning one is evidence exposure. A system may show both versions together to explain a change. These annotations do not measure how readers will interpret the evidence, and unannotated exposures may still be misleading.

## Interpretation

Use the ten workspaces as the sampling units when estimating uncertainty on this suite. Several questions reuse one decision, and turns within a workspace belong to the same storyline. All ten workspaces share an intentionally balanced question form. They do not provide ten independent samples from a population of deployed assistants. The results describe short, English, synthetic conversations that often carry explicit decisions. They cannot establish performance on long chats, code repositories, multilingual conversations or human-authored production logs.

The suite has no development partition. All ten workspaces are fixed tests, including the direct and current questions. Once the data are public, future systems can tune to them. Record that exposure and use an additional blind test for a new confirmatory claim.

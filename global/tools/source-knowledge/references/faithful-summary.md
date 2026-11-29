# Faithful extraction and summary

Essence: make it shorter without making it say something else.

See also: [fact-preservation](../../writing-voice/references/fact-preservation.md) for locking
numbers, names, dates, promises and quotes and adding none, and
[hallucination](../../ai-limits/references/hallucination.md) for quoting only from an opened
source. This file adds a coverage statement for the whole source, a locator for every point,
the author's own weighting, the omission test and a list of gaps.

**Principles.** P1: understand fully before condensing. P2: cut length, never meaning; keep negations, numbers, conditions and stated doubt. P3: keep your own view out of the source's voice. P4: an omission that would change the reader's conclusion is a distortion.

**Limits.** A summary never replaces the source on points that matter; point back to it. Not everything may be extracted or republished: respect ownership, privacy and access terms.

**Steps.**

1. Obtain the complete source and record its title, author, date and location. If only part is available, say so and do not claim full coverage. [P1]
2. Go through all of it before writing. State the author's main claim and purpose in one sentence, and re-read until you can. [P1]
3. List the key points, each with a locator: timestamp, page or section. [P2]
4. Mark the must-keep items: figures, dates, names, conditions, exceptions, negations and uncertainty. Lock them as fact-preservation describes. [P2]
5. Draft from the list only, keeping the author's weighting. Label your own remarks as yours. [P3]
6. Trace every factual sentence back to a locator. Delete any sentence you cannot trace, or label it as inference. `forge humanize audit summary.md --facts facts.md` shows which claims the locked list backs. [P2, P3]
7. Omission test: would the author object, or a reader decide differently, because something is missing? If yes, restore it. [P4]
8. Deliver with the source link, a coverage statement and a list of unclear or inaudible parts. [P1, P4]

For a meeting transcript, `forge meeting import <file> --dry-run` lists its decisions and action items with file, line and speaker before anything is recorded.

**Checklist:** whole source read or partial coverage stated; one-sentence main claim; a locator on every point; locked facts unchanged; your remarks labelled; omission test passed; gaps listed.

**Failure modes:** summarising the first third; dropping a "not" or an "only if"; the author's side remark promoted to the headline; your opinion in the author's voice; no word on the inaudible ten minutes.

**Example.** A one-hour talk claims a method "cut costs 30 percent in two of five pilots". A summary saying "cut costs 30 percent" fails the omission test, so the "two of five" goes back in, with its timestamp.

## Skills

- `transcript-summary` (from YouTube Extractor). **Purpose:** summarise a spoken source from its full transcript, timestamp each point and flag gaps. **Use when:** condensing a video, podcast, talk or meeting recording.
- `article-summary` (from Article Extractor). **Purpose:** summarise only a web page's main text, respect access terms, and keep the author's claims apart from your own notes. **Use when:** someone shares a link or article to condense or quote.
- `long-doc-analysis` (from EPUB/PDF Analyzer). **Purpose:** give section-by-section claims with page references, keeping methods and caveats beside findings. **Use when:** reading a book, report, paper or long PDF or EPUB.

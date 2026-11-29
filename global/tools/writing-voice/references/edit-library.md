# Edit library: one before and after per edit

Essence: every edit in pass two is one of a few known moves. Name the move, make it, and check that no fact moved.

**Limits.** These are patterns, not rules to apply everywhere. Each example keeps its facts; an edit that would change a fact is the wrong edit. The examples are short business prose; a story or a poem bends them.

**Steps.** For each flag from pass one (`forge humanize score`), find its move below, apply it, then run `forge humanize check`.

| Flag from pass one | Move |
|---|---|
| intensifier, hype | 1. Delete decoration, or 2. Replace hype with a backed fact |
| abstract verb | 3. Swap an abstract verb for a concrete one |
| long sentence, flat rhythm | 4. Split a long sentence, or 5. Merge choppy ones |
| opener, closer, template | 6. Cut a template structure |
| words the reader never uses | 7. Use the reader's word |
| point buried at the end | 8. Put the point first |
| unbacked feeling or promise | 9. Drop an unbacked feeling |

## 1. Delete decoration

- Before: "This is a really very important update."
- After: "This update changes how you book rooms."
- Why: the intensifiers carried no information; the second sentence says what the update does.

## 2. Replace hype with a backed fact

- Before: "Our new tool is a game-changer for scheduling."
- After: "Double bookings fell from nine to one in the pilot."
- Why: "game-changer" asserted value; the fact (from the facts file) shows it.

## 3. Swap an abstract verb for a concrete one

- Before: "We leverage automation to streamline onboarding."
- After: "A script now creates the new hire's accounts, so onboarding takes one day instead of three."
- Why: "leverage" and "streamline" name no action; the rewrite names the action and the result. Every number came from the facts file.

## 4. Split a long sentence

- Before: "The migration finished on Friday and all 40 services moved without downtime and the old cluster will be switched off next month after the backups are checked."
- After: "The migration finished on Friday. All 40 services moved without downtime. We switch off the old cluster next month, once the backups are checked."
- Why: one idea per sentence; the lengths now vary (5, 6 and 13 words).

## 5. Merge choppy sentences

- Before: "We tested it. It worked. It was fast. Users liked it."
- After: "We tested it, and it worked: it was fast, and users liked it."
- Why: four flat sentences of two to three words read as a list; one sentence reads as a thought. Nothing was added: every claim was already in the four sentences.

## 6. Cut a template structure

- Before: "Here's the thing: in today's fast-paced world, backups matter. In conclusion, back up daily."
- After: "Back up daily. Last month two laptops died and only one had a backup."
- Why: the opener and closer were scaffolding; the fact gives the reason.

## 7. Use the reader's word

- Before: "Configure the ingress controller's TLS termination."
- After (for a site owner): "Turn on HTTPS for your site."
- Why: the reader's own messages say "HTTPS" and "site"; the meaning is the same.

## 8. Put the point first

- Before: "After reviewing the options and talking to three vendors, we have decided to move to the new host on 5 March."
- After: "We move to the new host on 5 March. We chose it after talking to three vendors."
- Why: the reader needs the decision and the date; the reasoning follows.

## 9. Drop an unbacked feeling

- Before: "I'm thrilled to share that the report is ready."
- After: "The report is ready."
- Why: nothing backs "thrilled"; if the author does feel it, they can say why in their own words.

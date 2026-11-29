# Taboo phrases: the AI tells to cut

Essence: some words and shapes signal that nobody in particular wrote the text. Cut them, or replace them with a fact or a concrete verb. The list is a starting point; each project adds the tells it catches.

**Limits.** A listed word is not always wrong. "Powerful" in "a powerful magnet, 1.2 tesla" is a measured fact, and a group of three that sits next to a number is counted, not decoration. The list catches patterns, never meaning, so read every hit before you cut it. Removing every listed word does not make a text good; it makes it less obviously generic.

**Steps.**

1. Run `forge humanize score draft.md`. Every hit is listed by sentence and category.
2. For each hit, apply the matching edit in [edit-library.md](edit-library.md): delete it, swap it for a concrete verb, or replace it with a backed fact.
3. When you spot a new tell the list misses, record it: `forge humanize taboo add "<phrase>" --category <category>`. It counts in `score`, `check` and `rewrite` for this project from then on, and lives in `.forge/humanize/taboo.json`.
4. Keep the list honest: when a project phrase keeps flagging fine sentences, remove it from that file.

## Built-in categories

Weights are what each hit adds to the decoration score D.

### Intensifiers (weight 1)

very, really, truly, extremely, incredibly, absolutely, totally, utterly, highly, deeply, super, remarkably, exceptionally, insanely, massively, hugely

Edit: delete the word. If the sentence goes flat, the claim needed a fact, not an intensifier.

### Hype (weight 1.5)

game-changer, game-changing, revolutionary, revolutionize, revolutionise, cutting-edge, groundbreaking, ground-breaking, seamless, seamlessly, powerful, robust, innovative, world-class, best-in-class, next-level, state-of-the-art, unleash, supercharge, transformative, disruptive, delve, elevate, unlock, empower, synergy, paradigm, effortless, effortlessly, stunning, amazing, awesome, incredible, mind-blowing, unparalleled, unprecedented, tapestry, testament, vibrant, pivotal, unmatched, ultimate

Edit: replace with the fact the word was standing in for ("booking takes two clicks"), or delete it.

### Abstract verbs (weight 1)

utilize, utilise, utilizes, utilizing, leverage, leverages, leveraging, facilitate, facilitates, optimize, optimise, optimizes, streamline, streamlines, enhance, enhances, operationalize, incentivize, ideate

Edit: name the action someone could watch: "use", "cut the steps from five to two", "pay people who refer a customer".

### Contrast frames (weight 2)

"not just X but Y", "isn't only…", "more than just a…", "it's not about X, it's about Y". They argue against a view nobody held.

Edit: state Y plainly.

### Announcing openers (weight 1.5)

"I'm thrilled / excited / delighted to…", "In today's…", "In the fast-paced world of…", "Let's dive in", "Imagine…", "Picture this", "Here's the thing", "It's no secret", "Have you ever…", "In this article…", "Great question".

Edit: delete the opener and start with the point.

### Restating closers (weight 1.5)

"In conclusion", "In summary", "In short", "To sum up", "Ultimately,", "Overall,", "All in all,", "At the end of the day", "The bottom line", "Hope this helps", "Feel free to…".

Edit: delete the closer. If the last sentence only repeats an earlier one, delete it too.

### Template structures (weight 1.5)

"In a world where…", "Let's break it down", "Here's why / how / what…", "Whether you're X or Y…", "Key takeaways", "TL;DR", and a bolded label followed by a colon ("**Speed**: …").

Edit: write the sentence the scaffold was introducing, without the scaffold.

### Uncounted groups of three (weight 1)

"fast, simple, and powerful": three adjectives in a row with no number beside them.

Edit: keep the one that is true and backed, and give its evidence.

## Adding your own

```console
$ forge humanize taboo add "game-changing synergy" --category hype
$ forge humanize taboo add "it's worth noting that" --category template
$ forge humanize taboo list
```

A phrase matches whole words, ignoring case. Its category sets its weight; an unknown category counts as `custom`, weight 1.

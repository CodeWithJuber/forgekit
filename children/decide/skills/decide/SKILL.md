---
name: decide
description: Choose between options (such as databases) from a decision file with the maths shown - musts, weighted scores, the weight change that flips the pick and how often each option wins under nearby weightings - and plan or read an A/B test - sample size, traffic-split check, comparing two arms, funnels and UTM links. Use when the user must pick between options or tools, or sizes, checks or reads an experiment.
---

# decide

Runs this plugin's `decide` command line. It needs Node.js 22 or later. Nothing calls a
network or a model, and nothing is written.

## Choosing between options

1. See which catalogs ship and their questions:

   ```sh
   node "${CLAUDE_PLUGIN_ROOT}/bin.js" choose catalogs
   node "${CLAUDE_PLUGIN_ROOT}/bin.js" choose questions databases
   ```

2. Ask the user the questions, or answer from what they told you; write `unsure` rather than
   guess. Save a decision file:

   ```json
   {
     "question": "Which database for the invoicing app?",
     "catalog": "databases",
     "answers": { "related_records": "yes", "all_or_nothing": "yes", "open_licence": "yes" }
   }
   ```

3. Run it and report the verdict, the options a must removed (with their sources), the weight
   change that would flip the pick and the win shares:

   ```sh
   node "${CLAUDE_PLUGIN_ROOT}/bin.js" choose decision.json
   node "${CLAUDE_PLUGIN_ROOT}/bin.js" choose decision.json --json
   ```

A `close` verdict means the weights decide it: say so and suggest the trial the output names,
rather than presenting one option as the answer.

## Experiments

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" experiment size --baseline 5% --mde 10%
node "${CLAUDE_PLUGIN_ROOT}/bin.js" experiment srm 50421 49390
node "${CLAUDE_PLUGIN_ROOT}/bin.js" experiment compare --a 480/10000 --b 560/10000
node "${CLAUDE_PLUGIN_ROOT}/bin.js" experiment funnel visit:10000,cart:1200,checkout:400,paid:210
node "${CLAUDE_PLUGIN_ROOT}/bin.js" experiment utm links.txt
```

- Run `size` before a test starts and keep to the size it gives.
- Run `srm` before reading a comparison: exit status 1 means the traffic split is broken, and
  the comparison cannot be trusted.
- `compare` prints a fixed-sample result and an interval valid however often the results were
  looked at; when the user checked more than once, use the second.
- Quote the numbers and the method line the output prints; do not round a close result into a
  win.

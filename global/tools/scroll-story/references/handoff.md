# Handoff prompt for an AI site builder

Use it when the user builds in Lovable, Bolt, v0, Cursor or a similar tool. Paste the whole
prompt with the full source, not a description of it. Builders keep what they are given and
rewrite what they have to guess.

## Steps

1. Finish and check the page here first (`forge uicheck scroll`, then look at the screenshots).
2. Fill in the three parts in angle brackets below.
3. Paste the full HTML and CSS of each scroll scene into the source block. Do not summarise it.
4. After the builder replies, run `forge uicheck scroll` on its preview URL with `--remote`,
   because preview URLs are not on this machine, and compare the screenshots.

## Prompt

```text
Build <the page or component> for <the product and audience>.

Keep the scroll behaviour exactly as in the source below. It uses CSS scroll-driven
animations, so do not replace it with a JavaScript animation library or the scroll-timeline
polyfill.

Rules:
- Keep every @supports ((animation-timeline: view()) and (animation-range: entry)) block and
  every @media (prefers-reduced-motion: no-preference) block around the motion.
- Animate only transform, translate, scale, rotate, opacity and SVG stroke properties.
- Keep animation-timeline and animation-range after the animation shorthand.
- The horizontal reel must remain a normal sideways scroller when the feature is missing.
- No sideways page scroll on a 390px wide phone.
- Content must read in order with motion off.

Change only: <what the builder may change: copy, colours, images, layout of non-scroll parts>.

Source:
<the full HTML and CSS of each scroll scene>
```

## Limits

- Builders change code they consider unusual. Check the result at the same checkpoints.
  Do not trust a claim that the motion was kept.

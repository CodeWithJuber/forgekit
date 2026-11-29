---
name: scroll-story
description: Build websites where scrolling tells the story. That means scroll-driven animations, layered parallax, self-drawing SVG paths, horizontal reels pinned while the page scrolls, and reveals as sections enter, all with CSS scroll-driven animations, accessible fallbacks and reduced-motion support. Use it for product launches, portfolios, agency and campaign pages, "scrollytelling", or when the user mentions scroll animations, parallax, a pinned or horizontal section, or a path that draws as you scroll. It checks the result at scroll checkpoints on desktop and phone with `forge uicheck scroll`, and can prepare a full-source handoff for AI site builders.
---

# scroll-story: the scroll is the timeline

Plan the story first, then the scenes. Build each scene with CSS scroll-driven animations, which
stay in sync with the scroll and run off the main thread. Check every checkpoint on a phone and
on a desktop before you call it done.

## 1. Plan the story

- Write the story as 3 to 6 scenes. Each scene has one message and one motion that serves it.
  Motion that serves no message is noise.
- Choose a technique for each scene from [references/techniques.md](references/techniques.md):
  - an entry reveal;
  - layered parallax;
  - a self-drawing path;
  - a pinned horizontal reel;
  - a scene driven by another element's scroll.
- Decide what each scene shows when motion is off. The content must still read in order.

## 2. Build

Start from [references/example.html](references/example.html). It is a complete page with all
four techniques, feature detection, reduced-motion handling and no dependencies. Then follow
these rules:
- Wrap motion in `@supports ((animation-timeline: view()) and (animation-range: entry))`. The
  `animation-range` part is required, because it filters out partial support. Inside it, add
  `@media (prefers-reduced-motion: no-preference)`.
- Animate only `transform`, `translate`, `scale`, `rotate`, `opacity` and SVG stroke properties.
  Never animate layout properties such as `width`, `height` or `top`.
- Put `animation-timeline` and `animation-range` after the `animation` shorthand. The shorthand
  resets them otherwise.
- Use anonymous `view()` when the animated element is the tracked one. Use a named
  `view-timeline` (with `timeline-scope` on a common ancestor when needed) to drive one element
  from another's scroll.
- Decorative motion needs no fallback: without support the page is simply still. Motion that
  carries content, such as a reel, needs a fallback that shows the content. The example's reel is
  a normal sideways scroller by default.
- Do not use the scroll-timeline polyfill. Where a fallback must animate, use
  `IntersectionObserver` for view-based effects or a scroll listener for scroll-based ones. Skip
  it when `matchMedia('(prefers-reduced-motion: reduce)')` matches.

## 3. Check at scroll checkpoints

```console
$ forge uicheck scroll index.html                        # 0, 25, 50, 75 and 100% at 1280 and 390 px
$ forge uicheck scroll http://localhost:5173 --at 0,10,20,40,60,80,100 --widths 1440,768,390
```

It saves a screenshot per checkpoint and width in `.forge/uicheck/scroll/`. It reports:
- **an animated element that looks the same at every checkpoint** (a warning): its timeline or
  range is likely wrong;
- **sideways overflow on a phone** (an error);
- **motion that still plays under `prefers-reduced-motion: reduce`** (a warning).

It needs `playwright-core`, the same optional browser tier as `uicheck visual`. Then **look at the
screenshots**: a passing check is not a design review. Use `forge uicheck visual` for the design
gate.

## 4. Hand off to an AI site builder (optional)

When the user builds in Lovable, Bolt, v0 or Cursor, fill in
[references/handoff.md](references/handoff.md). It is a prompt that carries the full source and the
rules above, so the builder keeps the scroll behaviour instead of rewriting it.

## Limits

- CSS scroll-driven animations became Baseline (newly available) on 2026-10-27: Chrome and Edge
  115, Firefox 159, Safari 26. Older browsers get the static page or your fallback.
- Scroll-jacking (taking over scroll speed or direction) hurts usability and accessibility.
  These techniques follow the user's scroll and never replace it.
- Heavy scenes cost battery and frames on low-end phones. Test on a real phone, not only an
  emulated width.

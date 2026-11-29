# Scroll techniques

Each technique: when to use it, the core CSS, and what to watch. Every block below belongs
inside `@supports ((animation-timeline: view()) and (animation-range: entry))` and
`@media (prefers-reduced-motion: no-preference)`, as in [example.html](example.html).

## Entry and exit reveal

Use it to bring a heading, card or image in as it enters the viewport.

```css
.reveal { animation: rise linear both; animation-timeline: view(); animation-range: entry 0% entry 80%; }
@keyframes rise { from { opacity: 0; translate: 0 4rem; } }
```

Watch for: a reveal on every element. Reserve it for the few that carry a scene's message.

## Layered parallax

Use it for depth in a hero or between scenes: layers move at different speeds.

```css
.hero { height: 100vh; overflow: clip; view-timeline: --hero; }
.hero .layer { animation: drift linear both; animation-timeline: --hero; animation-range: exit 0% exit 100%; }
.hero .back { --travel: 6vh; } .hero .mid { --travel: 16vh; } .hero .front { --travel: 28vh; }
@keyframes drift { to { transform: translateY(var(--travel)); } }
```

Watch for:
- Keep travel distances small, so text never lags into the clip edge. Check the phone
  checkpoints.
- With many layers, `sibling-index()` can spread the travel instead of one rule per layer.

## Self-drawing path

Use it for a route, a signature, a timeline line or an illustration that draws itself.

```html
<svg viewBox="0 0 900 300"><path pathLength="1" d="M20 250 C 200 40, 320 280, 460 150 S 720 40, 880 120"/></svg>
```

```css
path { fill: none; stroke-dasharray: 1; stroke-dashoffset: 1;
       animation: draw linear both; animation-timeline: view(); animation-range: entry 10% cover 60%; }
@keyframes draw { to { stroke-dashoffset: 0; } }
```

Watch for:
- Use `pathLength="1"`, so the dash numbers do not depend on the path's real length.
- Give the SVG a `role="img"` and an `aria-label`.

## Pinned horizontal reel

Use it for chapters, a product tour or a gallery that moves sideways while the page scrolls down.

```css
.reel { height: 300vh; view-timeline: --reel block; }
.reel .pin { position: sticky; top: 0; height: 100vh; overflow: clip; }
.reel .track { display: flex; width: max-content;
               animation: slide linear both; animation-timeline: --reel; animation-range: contain 0% contain 100%; }
@keyframes slide { to { translate: calc(-100% + 88vw) 0; } }
```

Watch for:
- The section's height sets the reel's speed: taller is slower.
- The fallback, outside `@supports`, must be a normal `overflow-x: auto` scroller with
  `scroll-snap`, so every card stays reachable.
- Run `forge uicheck scroll` at phone width to catch sideways page overflow.

## A scene driven by another element

Use it when a fixed or sticky visual changes as text sections scroll past (classic
scrollytelling).

```css
html { timeline-scope: --s1, --s2; }
.steps section:nth-child(1) { view-timeline: --s1 block; }
.steps section:nth-child(2) { view-timeline: --s2 block; }
.visual .frame-1 { animation: show linear both; animation-timeline: --s1; animation-range: entry 25% exit 75%; }
.visual .frame-2 { animation: show linear both; animation-timeline: --s2; animation-range: entry 25% exit 75%; }
@keyframes show { from, to { opacity: 0; } 20%, 80% { opacity: 1; } }
```

Watch for: `timeline-scope` on a shared ancestor. Without it the visual cannot see the steps'
timelines.

## Steps

1. Write the scenes and the message of each.
2. Pick one technique per scene from above. Prefer the simplest that carries the message.
3. Build from `example.html`, keeping its `@supports` and reduced-motion wrappers.
4. Run `forge uicheck scroll` at the default checkpoints, and add checkpoints where a scene
   starts or ends.
5. Look at every screenshot on phone and desktop, then fix what reads badly.
6. Test once with reduced motion on, and in a browser without scroll-driven animations. The
   content must read in order.

## Limits

- Checkpoint screenshots show states, not smoothness. Scroll through the page on a real phone
  too.
- Sampling covers elements with CSS animations or a `data-scroll` attribute. Motion driven
  entirely by script needs `data-scroll` on its elements to be checked.

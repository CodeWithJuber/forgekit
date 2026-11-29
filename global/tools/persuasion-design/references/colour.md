# Colour

Essence: draw varied colours from one source, give each a role, and judge them by the viewer's eye.

**Principles.** P1: variety from one source: colours differ yet share a base. P2: range in depth as well as hue: light, mid and very dark. P3: specify each colour exactly and judge it by its effect on the viewer. P4: specify enough to act; over-specifying narrows good options.

**Limits.** Colour that harms legibility fails, however attractive. Do not rely on colour alone to carry meaning; pair it with text, shape or position.

**Steps.**

1. State the purpose, audience and medium, and any colours already fixed. [P4]
2. Choose one base hue tied to the purpose, and derive the rest from it. [P1]
3. Build the set: one primary, one or two supporting colours, one accent, and a neutral scale from near-white to near-black. Keep to five hues or fewer. [P1, P2]
4. Give each colour one role (background, text, action, alert) and an exact value. [P3]
5. Apportion roughly 60 percent dominant, 30 percent secondary and 10 percent accent. [P2]
6. Check contrast: 4.5 to 1 for body text, 3 to 1 for large text. `forge uicheck contrast <fg> <bg>` grades a pair, with `--large` for large text. View the set in greyscale and under simulated colour-vision deficiency. [P3]
7. Test on real content with several viewers. If it does not read as one family, or the accent does not stand out, adjust and retest. [P3]
8. Stop when every role has one colour and all checks pass. Record the values; the `design-md` skill pins them in the project's DESIGN.md. [P4]

**Checklist:** purpose and fixed colours stated; one base hue; five hues or fewer plus neutrals; one role and exact value per colour; rough 60, 30 and 10 split; every text pair passes contrast; greyscale and colour-vision checks; tested on real content; values recorded.

**Failure modes:** a palette of six unrelated brand colours; light grey body text on white; red and green as the only difference between error and success; an accent used everywhere so nothing stands out; values written as "a nice blue".

**Example.** A booking tool picks a teal base for calm. It derives a deep teal for text, a pale teal background, a coral accent for the one main button, and a grey scale. Grey on the pale background fails contrast, so it is darkened until the check passes.

## Skills

- `palette-builder` (from Color Palette Generator). **Purpose:** derive a small related colour family from one base, assign each colour a role, and verify legibility. **Use when:** starting a brand or interface palette, or fixing a palette that looks unrelated or fails contrast.

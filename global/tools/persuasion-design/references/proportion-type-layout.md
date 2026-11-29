# Proportion, type and layout

Essence: give every part its measure, balance the parts, pace the whole so it can be taken in, and decorate only as far as it serves.

**Principles.** P1: every part takes its size, spacing or duration from a set scale. P2: paired parts match; nothing outweighs its role. P3: the work should survive a second and a third look. P4: an unhurried pace, and decoration within limits.

**Limits.** Decoration that outweighs content is excess; bareness that harms clarity is the opposite failure. Learning patterns from others' work is fine; passing off their material as your own is not.

**Steps.**

1. State what must be clear. Rank the contents: one primary item, a few secondary, the rest tertiary. [P2]
2. Set the scales: at most two typefaces, a type scale with a fixed ratio (about 1.2 to 1.33), spacing on a 4 or 8 unit base, and a column grid. [P1]
3. Lay out in plain boxes first: place by rank, align to the grid, and use equal gaps for equal things. [P1, P2]
4. Readability: body text 16 px or larger, 45 to 75 characters per line, line height about 1.4 to 1.6. [P4]
5. Assets: one master per icon or image, one style throughout, exported at each required size. Reject any that is unrecognisable at the smallest size. [P2]
6. Time-based work: hold on-screen text long enough to read twice without hurry, and keep transitions consistent. From a reference, extract patterns (shot length, rhythm, caption style), never the footage, music or marks. [P4]
7. Add decoration only where it aids rank or recognition. Remove anything that pulls attention from the primary item. [P4]
8. Look again at full size, at small size and after a break. Stop when a full pass finds nothing to fix. `forge uicheck design <file>` and `forge uicheck visual <file-or-url>` run the mechanical checks. [P3]

**Checklist:** one primary item; two typefaces at most; a fixed type ratio; a spacing base and grid; plain-box layout before styling; body text size, line length and height in range; assets from one master and legible at the smallest size; decoration earns its place; three looks.

**Failure modes:** four fonts on one page; spacing picked by eye on every element; styling before the content is ranked; a favicon that is a blur at 16 px; copying a reference video's music along with its rhythm.

**Example.** A pricing page has three plans fighting for attention. Ranked, the middle plan is primary. On an 8-unit grid with one type scale, it gets the only filled button, and the decorative background pattern is removed because it competed with the prices.

## Skills

- `type-pairing` (from Typography Pairing). **Purpose:** set a type system of two faces, one scale and readable line lengths. **Use when:** choosing fonts, or when text looks uneven or is hard to read.
- `wireframe-first` (from UI Wireframe Generator). **Purpose:** rank the content and place it on a grid before any styling. **Use when:** starting a new screen or page, or when a layout feels cluttered.
- `asset-set` (from Web Asset Generator). **Purpose:** produce every required size from one master in one style, and test the smallest. **Use when:** making icons, favicons, social images or app assets.
- `pacing-extractor` (from Video Editing Style). **Purpose:** learn rhythm and structure from a reference without taking its material. **Use when:** matching the feel of a reference video or edit.

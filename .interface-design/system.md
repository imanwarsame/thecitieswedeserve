# TCWD Interface System

## Direction

**The real city under a drafting sheet.** The 3D city looks like Copenhagen: brick, tile, water, trees and
daylight. The HUD is a sheet of vellum over it: warm paper, graphite text, thin rules. It is a game, so every
sheet answers one of three questions: what needs doing, what will this cost, what did it change.

- **Who:** anyone curious about cities, with no planning background. One person at a time; cities are saved locally in the browser.
- **Verb:** read what the city needs, build or change a tax, then see the result.
- **Feel:** calm and clear. The city is the subject; plain words, few figures, one obvious next step.

## Signature

1. **Title block top bar.** City, date, speed, then the figures that matter (fund, people, approval, electricity,
   water, commute), each a button that opens its detail. Cells are split by thin rules, not gaps.
2. **Before and after.** Every decision gets a table of before, after and change. A forecast comes first, in the
   placement chip, and the measured result later, in Results.
3. **Vellum sheets.** Panels are translucent warm paper over the model, with hairline borders and no shadows.
4. **Redline.** The only accent. It marks problems, the selection and destructive actions.
5. **Drafting ticks.** Corner registration ticks on the primary panels and a scale bar near the view
   radius control.

## Tokens

Names must sound like the drafting table. Never use `--gray-500` or `--surface-2`.

```css
:root {
  /* Paper / surfaces (same warm hue, lightness shifts only) */
  --chipboard:      #ece8e1;               /* page / canvas fallback behind the scene */
  --vellum:         rgba(250, 248, 244, 0.96); /* base panel */
  --vellum-raised:  rgba(253, 252, 249, 0.96); /* dropdowns, popovers, tooltips */
  --vellum-inset:   rgba(236, 232, 225, 0.70); /* inputs, sliders tracks, wells */
  --kraft:          #d9cfbf;               /* secondary fills, inactive toggles */

  /* Graphite / text hierarchy */
  --graphite:       #23262b;   /* primary text */
  --graphite-2:     #4b5058;   /* secondary */
  --graphite-3:     #7d828a;   /* tertiary / metadata / labels */
  --graphite-4:     #a9adb3;   /* muted / disabled / placeholder */

  /* Rules / border progression */
  --rule-faint:     rgba(35, 38, 43, 0.08);  /* soft separation inside a sheet */
  --rule-fine:      rgba(35, 38, 43, 0.16);  /* standard panel border, title-block cells */
  --rule-heavy:     rgba(35, 38, 43, 0.38);  /* emphasis, dimension-string lines */
  --rule-focus:     var(--redline);          /* focus ring */

  /* Accent (one only) */
  --redline:        #c8102e;
  --redline-wash:   rgba(200, 16, 46, 0.08);
  --redline-edge:   rgba(200, 16, 46, 0.45);

  /* Semantic (desaturated, ink-like) */
  --ink-warn:       var(--redline);   /* deficit, over budget */
  --ink-ok:         #3f7a4f;          /* surplus, within target */
  --ink-caution:    #b07a1c;          /* approaching limit */
  --ink-water:      #3f7fa6;          /* blueprint cyan: water, flow overlays */

  /* Controls */
  --control-bg:     var(--vellum-inset);
  --control-border: var(--rule-fine);
  --control-hover:  rgba(35, 38, 43, 0.06);
  --control-active: rgba(35, 38, 43, 0.12);

  /* Type */
  --font-letter:    'Barlow', system-ui, sans-serif;               /* body, headings */
  --font-label:     'Barlow Semi Condensed', 'Barlow', sans-serif; /* labels, title-block captions */
  --font-figure:    'Barlow', system-ui, sans-serif; /* all numbers, tabular */

  /* Radius: near-sharp, like cut paper */
  --cut-sm: 2px;   /* buttons, inputs, chips */
  --cut-md: 3px;   /* panels, sheets */
  --cut-lg: 4px;   /* modals, landing card */
}
```

City materials live in `src/rendering/palette3d.ts` and `src/rendering/city/facades.ts`. The HUD stays paler and
warmer than the city so text is easy to read over it.

## Depth

**Borders only.** No box-shadows on HUD panels. Elevation comes from `--vellum` → `--vellum-raised`
together with the rule progression. `backdrop-filter: blur(6px)` is allowed on vellum, but keep it
low: tracing paper diffuses, it doesn't frost.

## Typography

| Role | Font | Size / weight | Notes |
|---|---|---|---|
| Title-block project name | Barlow | 15px / 600 | tracking -0.01em |
| Panel heading | Barlow | 13px / 600 | |
| Body | Barlow | 13px / 400 | |
| Label / caption | Barlow Semi Condensed | 10–11px / 500 | uppercase, tracking 0.08em, `--graphite-3` |
| Figure / metric | Barlow | 13–14px / 500 | `font-variant-numeric: tabular-nums` |
| Clock | Barlow | 16px / 500 | |

Every number uses `--font-figure`. Labels never compete with figures.

## Spacing

Base unit **4px**. Scale: 4 · 8 · 12 · 16 · 24 · 32.
- Micro (icon gaps): 4
- Within controls: 8 horizontal, 4–6 vertical
- Title-block cell padding: 8 / 12
- Between panels and the viewport edge: 12 (desktop), 8 (mobile ≤600px)

Hit targets stay ≥ 34px on desktop and ≥ 44px on mobile.

## City HUD layout

Title block across the top. City hall (advice and goals) top left. Build bar bottom centre: a category opens a tray
of cards with price and effect, and the placement chip sits above it. Detail sheets share the right column, one at a
time. Map layers open on the right with a legend. News appears under the title block and fades.

## Charts

Sources keep one colour each, in this order: `#257de0`, `#f47230`, `#00b894`, `#f2a600`, `#ee7fac` (`SERIES` in
`src/ui/city/format.ts`). Demand is a graphite line. Every chart has a legend and a hover read-out, and red and green
always come with an arrow or a word.

## Component Patterns

- **Title block (TopBar):** a single row of cells separated by 1px `--rule-fine` vertical rules. Each
  cell has a caption label on top (Semi Condensed, uppercase) and a value below (figure or letter).
  The outer border is `--rule-fine`, radius `--cut-md`.
- **Toggle / speed buttons:** transparent at rest, `--control-hover` on hover. Active gets a
  `--redline` 2px underline plus `--graphite` text. Don't fill active buttons.
- **Placement mode:** a graphite viewport frame and the placement chip. The chip turns red, with the reason, when a spot will not work.
- **Tooltips / entity inspector:** `--vellum-raised`, `--rule-fine` border, leader-line feel
  (a 1px rule from the anchor where feasible).
- **Inputs / slider tracks:** `--vellum-inset`. Slider thumb is graphite, and the filled track is `--graphite-2`.

## States

Every control needs default, hover (`--control-hover`), active (`--control-active`), focus (2px
`--rule-focus` outline, 1px offset) and disabled (`--graphite-4`, no hover). Data panels need
loading (dashed `--rule-fine` placeholder lines), empty (a caption-style note) and error (redline text).

## Animation

120ms for hover and press, 200ms for panel reveal. Easing `cubic-bezier(0.2, 0, 0, 1)`. No bounce.

## Avoid

- Drop shadows and frosted glass (the current TopBar/SidePanel look)
- Blue anywhere except water, flow overlays and the first chart colour
- The Vite template tokens in `src/index.css` (`--accent: #aa3bff`, etc.). Replace them with the tokens above.
- Large radii; nothing exceeds `--cut-lg`
- Pure white panels

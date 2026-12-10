---
name: WizloPay Fast Checkout Sample
description: Reference gr4vy checkout and subscription-dunning engine whose screens make the payments mechanism legible.
colors:
  brand-50: "#f4f3ff"
  brand-100: "#ebe9fe"
  brand-200: "#d9d6fe"
  brand-300: "#bdb4fe"
  brand-500: "#7a5af8"
  brand-600: "#6938ef"
  brand-700: "#5925dc"
  gray-25: "#fdfdfd"
  gray-50: "#fafafa"
  gray-100: "#f5f5f5"
  gray-200: "#e9eaeb"
  gray-300: "#d5d7da"
  gray-400: "#a4a7ae"
  gray-500: "#717680"
  gray-600: "#535862"
  gray-700: "#414651"
  gray-800: "#252b37"
  gray-900: "#181d27"
  white: "#ffffff"
  error-50: "#fef3f2"
  error-300: "#fda29b"
  error-500: "#f04438"
  error-600: "#d92d20"
  success-50: "#ecfdf3"
  success-600: "#079455"
  success-700: "#067647"
  warning-50: "#fffaeb"
  warning-200: "#fedf89"
  warning-500: "#f79009"
  warning-700: "#b54708"
typography:
  headline:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 700
    letterSpacing: "-0.02em"
  state:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    letterSpacing: "-0.01em"
  section:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
  subsection:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  body-explain:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.55
  help:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
  micro:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
  figure:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 700
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  mono:
    fontFamily: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.92em"
rounded:
  tag: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.brand-600}"
    textColor: "{colors.white}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
  button-primary-hover:
    backgroundColor: "{colors.brand-700}"
    textColor: "{colors.white}"
  button-primary-disabled:
    backgroundColor: "{colors.gray-100}"
    textColor: "{colors.gray-500}"
  button-secondary:
    backgroundColor: "{colors.white}"
    textColor: "{colors.gray-700}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
  button-secondary-hover:
    backgroundColor: "{colors.gray-50}"
  input:
    backgroundColor: "{colors.white}"
    textColor: "{colors.gray-900}"
    rounded: "{rounded.md}"
    padding: "10px 14px"
  input-compact:
    backgroundColor: "{colors.white}"
    textColor: "{colors.gray-900}"
    rounded: "{rounded.sm}"
    padding: "6px 8px"
  card:
    backgroundColor: "{colors.white}"
    rounded: "{rounded.xl}"
    padding: "28px"
  tab:
    textColor: "{colors.gray-600}"
    typography: "{typography.subsection}"
    padding: "10px 4px 12px"
  tab-selected:
    textColor: "{colors.brand-700}"
  segmented-selected:
    backgroundColor: "{colors.brand-50}"
    textColor: "{colors.brand-700}"
  source-tag-sim:
    backgroundColor: "{colors.gray-100}"
    textColor: "{colors.gray-700}"
    rounded: "{rounded.tag}"
    height: "20px"
    padding: "0 7px"
  source-tag-real:
    backgroundColor: "{colors.brand-50}"
    textColor: "{colors.brand-700}"
    rounded: "{rounded.tag}"
    height: "20px"
    padding: "0 7px"
  result-ok:
    backgroundColor: "{colors.success-50}"
    textColor: "{colors.success-700}"
    rounded: "{rounded.pill}"
    padding: "1px 8px"
  result-bad:
    backgroundColor: "{colors.error-50}"
    textColor: "{colors.error-600}"
    rounded: "{rounded.pill}"
    padding: "1px 8px"
  result-warn:
    backgroundColor: "{colors.warning-50}"
    textColor: "{colors.warning-700}"
    rounded: "{rounded.pill}"
    padding: "1px 8px"
  result-info:
    backgroundColor: "{colors.brand-50}"
    textColor: "{colors.brand-700}"
    rounded: "{rounded.pill}"
    padding: "1px 8px"
  choice-card:
    backgroundColor: "{colors.white}"
    rounded: "{rounded.lg}"
    padding: "14px 16px"
  choice-card-selected:
    backgroundColor: "{colors.brand-50}"
---

# Design System: WizloPay Fast Checkout Sample

## Overview

**Creative North Star: "The Annotated Instrument"**

Every screen in this sample is a working instrument with its own annotations printed on it. Wizlo purple on white and gray-50, Inter at modest sizes, hairline rules and tabular numerals: the surfaces stay quiet so the mechanism (what the payments layer did, when, and under which rule) is the loudest thing on the page. The billing engine is a lab you operate, not a wall of KPIs; the customer account page tells one subscriber in plain words what is happening to their money; the inspector drawer lets a developer see every request behind the screen.

Density is developer-grade but calm: 12-14px working text, 13-13.5px explanatory prose capped at 68-80ch, figures in tabular numerals. Structure comes from 1px hairlines and tonal fills (brand-50 for "selected / engine voice", gray-50 for "secondary"), not from boxes inside boxes. Status is always carried by a shape or a word as well as a hue. Scripted data is always labelled as scripted.

Inter is the incumbent Wizlo brand face and is kept deliberately, even though detectors flag it as common; the identity here is carried by the purple ramp, the mark vocabulary and the annotation discipline, not by the typeface.

**Key Characteristics:**
- Wizlo purple ramp plus a gray ramp; semantic success / error / warning ramps used only for outcomes.
- Flat surfaces: hairline borders, tonal fills, one soft card shadow inherited from the incumbent system.
- Tabular numerals on every amount, date, count and percentage.
- A drawn mark vocabulary (circle, square, line, outline) on the dunning day axis.
- Every engine decision cites its dunning rule and the source file that applied it.
- Scripted vs real data is labelled, every time.

## Colors

One brand voice (Wizlo violet) over neutral grays, with semantic ramps reserved for outcomes.

### Primary
- **Wizlo Violet** (brand-600): primary buttons, active marks, message marks, the hour-chart bars, selected-card borders, the logo tile. The action and "the engine did this" color.
- **Deep Violet** (brand-700): primary-button hover, selected tab text, rule citations, scenario rule lines, plan notes, "real" source-tag text. Brand color used as text, where 600 would be too light.
- **Bright Violet** (brand-500): focus rings and outline borders (`--wz-border-brand`), the dashed "engine now" line, inspector count badge.
- **Violet Wash** (brand-50): selected state fill (tabs' segmented buttons, scenarios, plan cards), "real" source tag, customer-step callout, Friday column on the day axis, decision-log flash.
- **Violet Tints** (brand-100, brand-200, brand-300): recovery-window bar (100), real-tag inset border and order-summary border (200), card hover border (300).

### Neutral
- **Ink** (gray-900): primary text; the inspector toggle and raw-JSON code block background.
- **Graphite** (gray-700) / **Slate** (gray-600): secondary and tertiary text; tertiary carries help copy, labels and timestamps.
- **Stone** (gray-500): placeholder and disabled text, weekday micro-labels.
- **Hairline** (gray-200) / **Rule** (gray-300): secondary and primary borders. gray-200 draws every divider; gray-300 strokes inputs and segmented controls.
- **Mist** (gray-100): scripted source-tag fill, disabled fill, day-column rules.
- **Canvas** (gray-50): page background and secondary surfaces (status box, table heads, inspector bar).
- **Paper** (gray-25): plan canvas ground, so the day axis reads as a sheet inside the white run panel.
- **White**: cards, panels, inputs.

### Semantic (outcomes only)
- **Approved Green** (success-600 fill, success-700 text, success-50 wash).
- **Declined Red** (error-500 fill and deadline line, error-600 text, error-300 retry-stop dashes, error-50 wash).
- **Failed Amber** (warning-500 fill, warning-700 text, warning-200 border, warning-50 wash): technical failures, past-due, sandbox tags. Always via the `--wz-color-warning-*` tokens.

### Named Rules
**The Outcome-Only Rule.** Green, red and amber mean approved, declined and failed. They never decorate, never mark a brand moment, and never appear without a shape or a word that says the same thing.

**The Violet Voice Rule.** Violet is the engine and the selection. Brand-600 fills, brand-700 speaks as text, brand-50 washes; a rule citation, a selected item and a planned mark share the color because they are all "what the engine chose".

## Typography

**Display Font:** none; the system has no display tier.
**Body Font:** Inter (with system-ui, sans-serif), weights 400 / 500 / 600 / 700.
**Label/Mono Font:** `--wz-font-mono` (ui-monospace, SF Mono, Menlo, Consolas) at 0.92em.

**Character:** A single workmanlike sans in a compact ramp, heavier weights doing the hierarchy work and negative tracking only on the largest sizes. Numbers are always tabular so columns of amounts and dates line up.

### Hierarchy
- **Headline** (700, 24px, -0.02em): the page title, once per page.
- **State** (700, 22px, 1.3, -0.015em, balanced wrap): the account page's one-sentence subscription state; drops to 19px under 560px.
- **Title** (700, 20px): card titles, run titles.
- **Section** (600, 16px): panel headings (Scenarios), inspector title.
- **Subsection** (600, 14px): sub-headings, tab labels, list item titles, plan names.
- **Body** (400, 14px, 1.5): table cells, status text, account rows. 15px in the account hero explanation and form inputs.
- **Explain** (400, 13.5px, 1.55, max 70ch): decision-log "why" text, customer-step callout.
- **Help** (400, 13px, 1.55, max 68ch): help copy under headings, run meta.
- **Label** (500, 12px): table headers, fact labels, tile labels, rule/path references.
- **Micro** (600, 11px): mark labels, lane annotations, source tags; weekday labels are the only uppercase text (10px, +0.04em).
- **Figure** (700, 26-28px, -0.02em, tabular): health metrics.

### Named Rules
**The Tabular Rule.** Every amount, date, time, count and percentage sets `font-variant-numeric: tabular-nums`.

**The Mono-Is-Data Rule.** `--wz-font-mono` is for MIDs, decline codes, IDs, file paths and raw JSON only. Never for headings, labels or decoration.

**The No-Eyebrow Rule.** Nothing sits above an h1. The page title is the first text in the main column; context lives in the topbar section label or in the line beneath the title.

## Layout

Pages share a 56px white topbar (logo plus a section label separated by a hairline) over a gray-50 canvas. Checkout pages center a 520px or 900px column. The billing lab runs at max 1240px with 28px/24px padding: headline and config line, a tab strip on a hairline, then a two-column lab grid (300px sticky scenario list, fluid run panel, 28px gap). The account page stacks cards in a single 16px-gap column.

Spacing works on a 4px base, used mostly as 4 / 8 / 12 / 16 / 24 / 28: 8 inside control groups, 12 between list items and grid cells, 16 between cards, 24 inside panels. Breakpoints: 960px collapses the lab to one column and unsticks the scenario list; 560px tightens page padding, hides the topbar section label, stacks decision-log rows and makes action buttons full width; 640px turns the inspector into a bottom sheet.

The dunning day axis is a horizontally scrolling canvas with fixed lanes (retry, three message lanes, recovery window), a sticky lane-name gutter, and one column per day.

## Elevation & Depth

Flat by default. Depth is hairlines and tonal grounds (white panel on gray-50 canvas; gray-25 sheet inside a white panel). The incumbent soft shadows remain on cards and inputs; floating chrome (the inspector) is the only lifted layer.

### Shadow Vocabulary
- **Input rest** (`--wz-shadow-xs`): text inputs at rest.
- **Card** (`--wz-shadow-sm`): cards, run panel, account hero. Removed on the muted (canceled) hero.
- **Focus ring** (`--wz-focus-ring-shadow-xs-skeuomorphic`): input focus and button focus-visible; ends in a 4px brand-500 ring.
- **Floating toggle** (`0 8px 20px -6px rgba(10,13,18,.35), 0 2px 4px rgba(10,13,18,.12)`): the inspector pill.
- **Drawer edge** (`-16px 0 40px -20px rgba(10,13,18,.25)`): the inspector drawer.
- **Mark halo** (`0 0 0 3px gray-25`): a paper-colored ring that lifts authorization marks off lane rules.

### Named Rules
**The Hairline Rule.** Separate with a 1px gray-200 rule or a tonal fill before reaching for a box or a shadow. Lists, logs, tables and tab strips are rule-separated, not carded.

## Shapes

Gently rounded rectangles: 6px for compact controls and tooltips, 8px for buttons, inputs, status boxes and segmented controls, 12px for selectable cards, tiles and the plan sheet, 16px for cards and panels. Pills (999px) are reserved for status and result chips, the recovery-window bar and the floating inspector toggle. Source tags use a tighter 4px so they read as labels, not chips.

The plan marks are the system's geometry: circle = authorization, square (3px corners) = message, vertical line = deadline, outline = planned.

## Components

### Buttons
- **Shape:** gently rounded (8px).
- **Primary:** brand-600 fill, white 600-weight text; sizes 12/24 (16px), 10/18 (14px), 7/14 (13px).
- **Hover / Focus:** brand-700 on hover; 0.985 scale press; skeuomorphic focus ring on focus-visible. Disabled: gray-100 fill, gray-500 text.
- **Secondary:** white with gray-300 border and gray-700 text; gray-50 on hover.
- **Link button:** unstyled underlined 14px tertiary text for low-weight actions (cancel, clear); hover turns brand (in tables) or error (destructive cancel).

### Tabs and Segmented Controls
- **Tabs:** 14px/600 text on a hairline strip; selected is brand-700 with a 2px brand-600 underline.
- **Segmented:** gray-300 bordered group, 8px radius, internal hairline dividers; selected segment is brand-50 fill with brand-700 600-weight text.

### Source Tags (signature)
Every scripted datum is labelled. **Scripted** tags are gray-100 with a gray-200 inset hairline and gray-700 text; **Real gr4vy** tags are brand-50 with a brand-200 inset hairline and brand-700 text. 20px tall, 11px/600, 4px radius. The inspector's compact "sim" tag follows the same gray treatment.

### Result Chips and Status Text
Pill chips (12px/600) whose label states the outcome in words (Approved, Declined, Failed, Scheduled) and whose tone maps ok/bad/warn/info to the success/error/warning/brand washes. In tables, status text pairs the word with a dot whose shape also differs (round for ok, squared for bad).

### Cards / Containers
- **Corner Style:** 16px.
- **Background:** white on the gray-50 canvas.
- **Shadow Strategy:** card shadow (see Elevation).
- **Border:** 1px gray-200.
- **Internal Padding:** 28px default, 20-24px in dashboard and account sections.
- **Account hero:** a card whose tone (warn, bad, muted) changes the wash and border to warning-50/200, error-50, or gray-50 without shadow.

### Selectable Choice Cards
Plan and product cards: white, 1.5px gray-200 border, 12px radius, 14/16 padding; brand-300 border on hover; selected is brand-600 border on brand-50. Name 14/600, price 18/700 tabular, interval in 13/500 tertiary.

### Inputs / Fields
- **Style:** white, 1px gray-300, 8px radius, 10/14 padding, 15px text, xs shadow. Compact toolbar inputs: 6/8 padding, 13px, 6px radius.
- **Focus:** brand-500 border plus skeuomorphic focus ring.
- **Error:** error-500 border, 12px error-600 message below.

### Navigation
A 56px white topbar with the violet logo tile and wordmark (18px/700 brand-600), then a 14px/500 tertiary section label behind a hairline divider. No nav menu; pages link in context.

### Dunning Day Axis (signature)
A gray-25 sheet in a 12px-radius hairline frame. Lanes are hairline rules with 12px/600 names in a sticky left gutter. Authorization marks are 16px circles with a white stroked glyph (check = approved on success-600, × = declined on error-500, ! = failed on warning-500); planned authorizations are white circles with a 2px brand-600 inset outline. Message marks are 12px squares (brand-600 sent, outlined planned). The deadline is a 2px error-500 vertical line; "engine now" is a 1.5px dashed brand-500 line; a stopped retry lane is an error-300 dashed bar; the recovery window is a brand-100 pill. Fridays get a brand-50 column. Every line carries an 11px/600 label; a legend draws the same shapes in SVG. Marks scale 1.25 on hover/focus (0.15s ease-out).

### Decision Log (signature)
A rule-separated list with a 132px tabular time column and a body of: 14/600 title, result chip, route line, 13.5px "why" in plain words, then a reference line naming the dunning rule (brand-700, 500) and the source file path (tertiary, mono). Selecting a mark scrolls its entry into view and flashes it brand-50 (0.6s background fade): the only authored motion inside the lab.

### Inspector Drawer
Present on every page. A gray-900 floating pill toggle (bottom right, count badge in brand-500) opens a 440px white right-hand drawer that slides in 24px with fade (0.28s, cubic-bezier(.16,1,.3,1)); under 640px it becomes an 82vh bottom sheet with a scrim. Events are disclosure rows with a 24px tonal icon tile tinted by outcome, title, sim tag, summary and tabular time; details show a key/value grid, the rule citation, copyable code, and raw JSON in a gray-900 mono block. Both motions are disabled under reduced motion.

## Do's and Don'ts

### Do:
- **Do** label every scripted value with a Scripted source tag and every live sandbox value as Real gr4vy; never leave the source implied.
- **Do** carry every outcome by shape and word as well as color: circle with check / × / !, square, line, outline, plus a text label.
- **Do** cite the dunning rule and the file path on every mark and every engine decision.
- **Do** use the `--wz-color-warning-*` tokens for failed, past-due and sandbox states.
- **Do** set tabular numerals on every number.
- **Do** write customer-facing copy in plain words ("Your bank declined the renewal"); raw decline codes and MIDs belong only in developer surfaces, in mono.
- **Do** keep motion to the decision-log flash, the inspector slide-in and small 0.15s state transitions, and switch them off under `prefers-reduced-motion`.
- **Do** draw icons as inline stroked SVG.

### Don't:
- **Don't** put an eyebrow, kicker or overline above an h1.
- **Don't** use emoji as icons on any new surface.
- **Don't** use `--wz-font-mono` for anything other than codes, IDs, paths and raw data.
- **Don't** signal approved / declined / failed with color alone.
- **Don't** hardcode hex values that already exist as `--wz-*` tokens.
- **Don't** open a dashboard with a tile grid of KPIs; lead with the instrument and put figures where they explain it.
- **Don't** add new shadows to flat in-page elements; depth comes from hairlines and tonal grounds.

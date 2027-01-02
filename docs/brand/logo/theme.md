# RUDRM theme

The brand is two colors, yellow and black, in light and dark. Sources of truth:
`server/app/assets/console.css` (CSS variables, `--pq-*`) and `server/app/theme.ts`
(OpenVue/Aura preset). Change them together. The logo files in this folder use the same two
colors: `#FFD400` and `#111111`.

## Brand colors

| Name         | Hex       | Use                                                   |
| ------------ | --------- | ----------------------------------------------------- |
| Brand yellow | `#FFD400` | Header bar (light), primary color (dark), logo ground |
| Brand black  | `#111111` | Logo mark on yellow, text (light), page ground (dark) |

Yellow is unreadable as text on white, so it is never body text on a light surface. In light
mode the primary is black with yellow lettering; in dark mode it is yellow with black.

## Variables (`console.css`)

| Variable      | Light     | Dark      | Role                  |
| ------------- | --------- | --------- | --------------------- |
| `--pq-brand`  | `#ffd400` | `#ffd400` | Brand yellow          |
| `--pq-ground` | `#f7f7f4` | `#111111` | Page background       |
| `--pq-paper`  | `#ffffff` | `#1b1b1a` | Cards, viewer surface |
| `--pq-ink`    | `#111111` | `#f2f2ee` | Text                  |
| `--pq-steel`  | `#5f5f5a` | `#a3a39c` | Secondary text        |
| `--pq-line`   | `#deded8` | `#343431` | Borders               |
| `--pq-wash`   | `#f0f0ec` | `#262624` | Subtle fills          |
| `--pq-danger` | `#b3261e` | `#ff8f85` | Errors, revoked       |
| `--pq-live`   | `#24643f` | `#6fcb98` | Active, valid         |
| `--pq-amber`  | `#8a5a12` | `#e0a94a` | Warnings              |

### Header bar and its buttons

| Variable              | Light     | Dark      | Role                |
| --------------------- | --------- | --------- | ------------------- |
| `--pq-bar`            | `#ffd400` | `#0b0b0b` | Bar background      |
| `--pq-bar-ink`        | `#111111` | `#ffd400` | Bar text, logo      |
| `--pq-bar-muted`      | `#3d3400` | `#cfcfc8` | Bar secondary text  |
| `--pq-bar-accent`     | `#111111` | `#ffd400` | Button fill, badges |
| `--pq-bar-accent-ink` | `#ffd400` | `#111111` | Text on a button    |

Dark mode is the class `rudrm-dark` on `<html>` (set by the head script in `nuxt.config.ts`).

## Yellow scale (OpenVue primary palette)

`50 #fffbe0` · `100 #fff4b3` · `200 #ffec80` · `300 #ffe34d` · `400 #ffdb26` · `500 #ffd400` ·
`600 #d6b200` · `700 #a88c00` · `800 #7a6600` · `900 #524400` · `950 #2e2600`

Primary: light `#111111` (hover `#2e2e2e`, active `#444444`, contrast `#ffd400`); dark `#ffd400`
(hover `#ffdb26`, active `#ffe34d`, contrast `#111111`).

## Surface scale (warm grays)

| Step | Light     | Dark      |
| ---- | --------- | --------- |
| 0    | `#ffffff` | `#ffffff` |
| 50   | `#f7f7f4` | `#f2f2ee` |
| 100  | `#efefea` | `#e2e2dc` |
| 200  | `#e2e2dc` | `#cfcfc8` |
| 300  | `#cfcfc8` | `#b4b4ad` |
| 400  | `#9d9d96` | `#a3a39c` |
| 500  | `#63635e` | `#73736d` |
| 600  | `#4d4d49` | `#4a4a46` |
| 700  | `#383835` | `#343431` |
| 800  | `#262624` | `#232321` |
| 900  | `#191918` | `#1b1b1a` |
| 950  | `#111111` | `#111111` |

Highlight (selection): light `primary.100` with `#111111` text; dark yellow at 16% over the
surface with `#f2f2ee` text.

## Fonts

System faces only. The CSP allows fonts from `'self'` and `data:`, and no font files are
vendored.

| Variable       | Stack                                                                           | Use                                                             |
| -------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `--pq-display` | `"Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif` | Headings: weight 800, letter-spacing `-0.01em`, line-height 1.2 |
| `--pq-sans`    | `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif`    | Body: 15px / 1.5                                                |
| (monospace)    | `ui-monospace, "Cascadia Mono", Consolas, monospace`                            | `code`, ids: 0.85em                                             |

Sizes: h1 2rem, h2 1.35rem, h3 1.05rem (1.6rem h1 under 640px). The logo wordmark uses the
display face, weight 800, 1.25rem, letter-spacing `0.03em`.

The session font in the viewer (scrambled DejaVu Sans, `glyphfont.ts`) is not a brand font.

## Components

- **Buttons on the bar** (viewer toolbar): filled `--pq-bar-accent`, text `--pq-bar-accent-ink`,
  2px border of the same color, 6px radius, weight 700 at 0.9rem. Hover inverts to a
  transparent fill with `--pq-bar-ink` text. Disabled: 45% opacity.
- **Status seal**: round, 3px double border, rotated -8deg, in `--pq-live`, `--pq-danger` or
  `--pq-steel`. The one bold element on a page.
- **Focus**: 2px solid `--pq-ink` outline, 2px offset (`--pq-bar-ink` on the bar).
- **Layout**: page width 1120px, side padding 1.5rem (1rem under 640px).
- **Color never carries meaning alone**: state words ("revoked", "live") accompany the color.

## Logo files

| File                                           | Use                      |
| ---------------------------------------------- | ------------------------ |
| `logo.svg`, `logo-tall.svg`                    | Full lockups             |
| `symbol-black.svg`                             | Mark on light grounds    |
| `symbol-on-yellow.svg`, `lockup-on-yellow.svg` | Black mark on `#FFD400`  |
| `symbol-on-black.svg`                          | Yellow mark on `#111111` |
| `icon-yellow.svg`                              | Rounded app icon         |
| `favicon-small.svg`                            | 16-32px favicon          |

Use only the two brand colors for the mark.

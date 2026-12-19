# Themes, styles & appearance

Baton separates **colors** (the theme) from **shapes** (the style). Any style works with any theme.

## Styles

These are looks. (Output styles, which change how the agents answer, such as `/style concise`, are covered in
[the terminal app](tui.md#output-styles-and-streamer-mode).)

`/style` (or settings → Looks → Style) opens a gallery: moving through it previews each style on the whole app and
in a miniature, Enter keeps it, Escape puts back exactly what you had.

| Style | Frames | Status bar | Background |
|---|---|---|---|
| `classic` (default) | rounded boxes, titles in the border | plain bar | theme |
| `modern` | filled title bars over raised panels | chips | theme |
| `minimal` | a title rule only | plain text | terminal |
| `accent` | a stripe in each agent's brand color | chips | theme |
| `tabs` | titles in filled tabs on single-line boxes | chips | theme |
| `neon` | heavy boxes glowing in each agent's color, tabbed titles | chips | theme |
| `retro` | double-line boxes, compact | plain bar | theme |
| `zen` | title rules, compact cards | plain text | terminal |
| `paper` | thin single-line boxes, compact cards | plain text | theme |
| `glass` | filled title bars, cards tinted in each agent's color | chips | terminal |
| `brutalist` | heavy boxes with tabbed titles, `line` spinner, compact | plain bar | theme |

A style is a preset over these settings, each of which can be changed on its own (the style then shows as
`custom`):

| Setting | Options |
|---|---|
| `ui.frame` (`/frame`) | `line` boxes · `tab` titles in filled tabs · `bar` filled title bars · `minimal` title rule · `accent` colored stripe |
| `ui.border` | box lines for `line` / `tab` frames: `rounded single heavy double ascii none` |
| `ui.status_style` | `plain` bar · `blocks` (chips) · `powerline` (needs a Nerd / Powerline font) · `minimal` (text only) |
| `ui.background` (`/background`) | `theme`: Baton paints the theme background · `terminal`: no background at all — your terminal's color, transparency and blur show through |
| `ui.brand_borders` | tint every agent card with its brand color |
| `ui.spinner`, `ui.density` | as below |

`style = "modern"` in a config file is enough: style keys you don't set yourself follow the chosen style.

## Themes

Pick a theme live with `ctrl+t`: moving the selection previews the theme on the whole app, in a mini Baton
drawn in your style, and on a code block and a diff. Type to filter by name, `tab` switches between all,
dark and light themes, Enter keeps one and Escape puts back what you had. You can also use
`/theme nord`, `baton theme set nord`, `[ui] theme = "nord"` or `BATON_THEME=nord`. `baton theme list` shows
them all with colour swatches.

**Built in:**
- `baton` (default) and `baton-light`
- Catppuccin: mocha, macchiato, frappé, latte
- Tokyo Night: night, storm, day
- Rosé Pine: main, moon, dawn
- Gruvbox: dark and light
- Nord, Dracula
- Everforest: dark and light
- Ayu: dark, mirage, light
- Monokai Pro
- Night Owl and Light Owl
- SynthWave '84 (`synthwave-84`)
- Poimandres, Vesper, Oxocarbon
- Nightfox and Dayfox
- Material: Palenight and Ocean (`material-palenight`, `material-ocean`)
- Cyberdream: dark and light
- Flexoki: dark and light
- Kanagawa: wave, dragon, lotus
- One Dark / One Light
- Solarized: dark and light
- GitHub: dark and light
- `colorblind` and `colorblind-light` (Okabe–Ito: blue for added/success, vermillion for removed/error)
- `high-contrast` and `mono`
- `system`: built from your terminal's own palette (read via OSC 4/10/11)

With `appearance = "auto"`, Baton asks the terminal whether its background is dark or light and switches to the
theme's counterpart if needed (for example mocha → latte, ayu-mirage → ayu-light, nightfox → dayfox).

Every built-in theme meets WCAG contrast against its background: at least 7:1 for text, 4.5:1 for muted text
and diff lines, and 3:1 for subtle text. Where an upstream palette falls short, only the affected text tone is
lifted just enough to pass (marked in `packages/themes/src/builtin.ts`); everything else is the upstream value.

## Theme files

Put JSON files in `~/.config/baton/themes/` or `<project>/.baton/themes/`. The file name is the theme name.
The format is OpenCode's, so **OpenCode themes work as-is**: Baton also reads `~/.config/opencode/themes/`.

```json
{
  "defs": { "ink": "#0f1117", "paper": "#e6e1cf", "ember": { "dark": "#ff8f40", "light": "#c2410c" } },
  "theme": {
    "background": "ink",
    "text": "paper",
    "primary": "ember",
    "agentClaude": "ember",
    "backgroundPanel": "none",
    "accent": 39
  }
}
```

A color value can be:
- a hex code
- a name from `defs`
- another token's name
- `{ "dark": …, "light": … }`
- an ANSI number from 0 to 255
- `"none"` (transparent)

Tokens you leave out fall back to Baton's default theme, so a theme can be three lines long. Syntax
colours you leave out follow the theme's own palette instead (see Tokens). An optional
`"appearance": "dark"` or `"light"` puts the theme in the right tab of the picker.

**Start from a theme you like:** `/theme export` writes the current theme, every token spelled out, to
`.baton/themes/<name>-custom.json` (`/theme export mine` names it). Edit it, then `/theme <name>`.

**base16 / base24:** drop a scheme `.yaml` file (with `base00`…`base0F`) into the same folders. Hundreds of
schemes from [tinted-theming](https://github.com/tinted-theming/schemes) work this way.

## Tokens

| Group | Tokens |
|---|---|
| core | `primary secondary accent error warning success info text textMuted textSubtle` |
| surfaces | `background backgroundPanel backgroundElement backgroundOverlay border borderActive borderSubtle selection` |
| diffs | `diffAdded diffRemoved diffContext diffAddedBg diffRemovedBg diffLineNumber diffAddedLineNumberBg diffRemovedLineNumberBg` |
| agent states | `stateIdle stateBusy stateWaiting stateError stateDone spinner` |
| chrome | `statusBar statusText busTime busFrom busTo busBody mention toolName toolArgs thought` |
| syntax | `syntaxKeyword syntaxString syntaxComment syntaxFunction syntaxNumber syntaxType syntaxOperator` |
| agent brands | `agentClaude agentCodex agentOpencode agentGemini agentCursor agentCopilot agentAmp agentGoose agentQwen agentKiro agentDroid agentCline agentDefault` |

The syntax tokens colour code blocks and diffs (`ui.syntax = false` turns highlighting off). They use the
same names as OpenCode's themes. Every built-in theme sets them from its palette (keywords magenta,
strings green, functions blue, numbers orange, types yellow, operators cyan, comments subtle), kept at
3:1 contrast or better. A theme file without them falls back to its own colours: keyword → `secondary`,
string → `success`, comment → `textMuted`, function → `primary`, number → `warning`, type → `info`,
operator → `accent`.

## Beyond colors

| Setting | Options |
|---|---|
| `ui.layout` (`ctrl+l`) | `grid`: orchestrator on top, agent cards and the bus below · `focus`: one agent zoomed · `swarm`: a one-line prompt and a dense grid · `wide`: orchestrator column on the left |
| `ui.border` | `rounded single heavy double ascii none` |
| `ui.icons` | `auto` (real logos when the terminal supports Kitty graphics or Sixel, otherwise Unicode) · `unicode` (✱ >_ ⌬ ✦ ◆ …) · `nerd` · `ascii` (`[CX]`) |
| `ui.render_style` | `native` (each agent looks like its own CLI: Claude `● Read(…)` / `⎿`, Codex `• Ran …` / `└`) · `unified` |
| `ui.spinner` | `star dots circle moon arc pulse bounce line diamond`, or your own: `spinner = { frames = ["◐", "◓", "◑", "◒"], interval = 120 }` (Settings: Spinner frames / speed) |
| `ui.spinner_color` | a theme token (`accent`, `primary`, `success`, …) or `#rrggbb`; empty = the theme's `spinner` |
| `ui.verbs` | your own spinner words (`Spelunking…`, `Wrangling…`) |
| `ui.density` | `comfy compact` |
| `ui.card_fields` | which fields a card shows before its agent has output: `adapter version model dir approval role session context cost todo branch elapsed files mem` |
| `ui.card_header` / `ui.card_status` | card title and an extra bottom line as format strings (see configuration.md) |
| `ui.status_left` / `ui.status_right` | format strings (see configuration.md) |
| `[agent_style.<adapter or name>]` | `icon`, `color`, `name_pattern` |

## Logos

Logos are drawn with the Kitty graphics protocol (kitty, Ghostty, WezTerm, Konsole, iTerm2, Warp) or Sixel
(foot, WezTerm, Windows Terminal, VS Code), as detected by OpenTUI. On other terminals Baton falls back to coloured glyphs.

Inside tmux, run `set -g allow-passthrough on` for logos to work. To turn logos off, set `BATON_NO_IMAGES=1` or `ui.icons = "unicode"`.

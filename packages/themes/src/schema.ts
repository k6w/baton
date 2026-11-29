/**
 * Theme model. Three tiers:
 *   defs (raw palette)  →  semantic tokens (this file)  →  component styles (TUI)
 *
 * Token names deliberately match OpenCode's theme format where a concept exists, so
 * OpenCode theme JSON files import as-is. Baton-specific tokens are additive.
 */

export const TOKENS = [
  // core
  "primary",
  "secondary",
  "accent",
  "error",
  "warning",
  "success",
  "info",
  "text",
  "textMuted",
  "textSubtle",
  "background",
  "backgroundPanel",
  "backgroundElement",
  "backgroundOverlay",
  "border",
  "borderActive",
  "borderSubtle",
  "selection",
  // semantic chrome (derived from the theme's own colors when a theme file leaves them out)
  /** Text on a selected row. */
  "selectionText",
  /** The ring around the focused pane or overlay. */
  "focus",
  /** Something waits on you: questions, approvals, plans. */
  "attention",
  /** Decoration below the readable range: the logo watermark, rules, ghost text. */
  "textFaint",
  /** What overlays dim the screen behind them with (blended, not painted solid). */
  "scrim",
  // diff
  "diffAdded",
  "diffRemoved",
  "diffContext",
  "diffAddedBg",
  "diffRemovedBg",
  "diffLineNumber",
  "diffAddedLineNumberBg",
  "diffRemovedLineNumberBg",
  /** Background behind the changed words inside a changed line. */
  "diffAddedWord",
  "diffRemovedWord",
  // baton: agent states
  "stateIdle",
  "stateBusy",
  "stateWaiting",
  "stateError",
  "stateDone",
  // baton: chrome
  "spinner",
  "statusBar",
  "statusText",
  "busTime",
  "busFrom",
  "busTo",
  "busBody",
  "mention",
  "toolName",
  "toolArgs",
  "thought",
  // syntax highlighting (names match OpenCode's theme format)
  "syntaxKeyword",
  "syntaxString",
  "syntaxComment",
  "syntaxFunction",
  "syntaxNumber",
  "syntaxType",
  "syntaxOperator",
  // baton: agent brand accents
  "agentClaude",
  "agentCodex",
  "agentOpencode",
  "agentGemini",
  "agentCursor",
  "agentCopilot",
  "agentAmp",
  "agentGoose",
  "agentQwen",
  "agentKiro",
  "agentDroid",
  "agentCline",
  "agentDefault",
] as const

export type Token = (typeof TOKENS)[number]

/** A color value in a theme file. */
export type ColorValue = string | { dark: string; light: string }

export interface ThemeFile {
  $schema?: string
  name?: string
  /** Which kind of terminal background the theme is made for (optional; used for the dark/light tabs). */
  appearance?: "dark" | "light"
  /** Named palette colors, referenced by name from `theme`. */
  defs?: Record<string, ColorValue>
  theme: Partial<Record<Token | (string & {}), ColorValue>>
}

/** Fully resolved theme: every token is a concrete "#rrggbb" or "transparent". */
export type ResolvedTheme = Record<Token, string> & { name: string; appearance: "dark" | "light" }

/** Semantic tokens a theme file may leave out: each is derived from the theme's own colors. */
export const DERIVED_TOKENS = [
  "selectionText",
  "focus",
  "attention",
  "textFaint",
  "scrim",
  "diffAddedWord",
  "diffRemovedWord",
] as const satisfies readonly Token[]

/** Syntax tokens and the core token each one falls back to when a theme file leaves it out. */
export const SYNTAX_FALLBACK: Record<
  "syntaxKeyword" | "syntaxString" | "syntaxComment" | "syntaxFunction" | "syntaxNumber" | "syntaxType" | "syntaxOperator",
  Token
> = {
  syntaxKeyword: "secondary",
  syntaxString: "success",
  syntaxComment: "textMuted",
  syntaxFunction: "primary",
  syntaxNumber: "warning",
  syntaxType: "info",
  syntaxOperator: "accent",
}

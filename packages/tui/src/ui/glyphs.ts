/**
 * The interface's own glyphs (overlay titles, markers), one set per icon mode so `ui.icons` =
 * unicode / nerd / ascii all hold. Every unicode glyph here is one cell wide in common fonts.
 */

export type UiGlyph =
  | "inbox"
  | "commands"
  | "settings"
  | "help"
  | "theme"
  | "style"
  | "layout"
  | "history"
  | "changes"
  | "diff"
  | "tasks"
  | "memory"
  | "timeline"
  | "radar"
  | "talk"
  | "bus"
  | "digest"
  | "result"
  | "doctor"
  | "init"
  | "keys"
  | "todos"
  | "costs"
  | "scores"
  | "web"
  | "peek"
  | "compare"
  | "guide"
  | "welcome"
  | "recipes"
  | "learned"

type Mode = "auto" | "unicode" | "nerd" | "ascii" | "image"

const UNICODE: Record<UiGlyph, string> = {
  inbox: "◆",
  commands: "›",
  settings: "≡",
  help: "?",
  theme: "◐",
  style: "◇",
  layout: "▦",
  history: "↺",
  changes: "±",
  diff: "±",
  tasks: "☰",
  memory: "◎",
  timeline: "┊",
  radar: "◉",
  talk: "❯",
  bus: "⇄",
  digest: "◷",
  result: "▤",
  doctor: "✚",
  init: "✦",
  keys: "⌥",
  todos: "☐",
  costs: "$",
  scores: "★",
  web: "◍",
  peek: "◔",
  compare: "⇋",
  guide: "◈",
  welcome: "✱",
  recipes: "❖",
  learned: "✎",
}

// Nerd Font codepoints (Font Awesome / Codicons ranges); shown only when you pick ui.icons = nerd
const NERD: Partial<Record<UiGlyph, string>> = {
  inbox: "",
  commands: "",
  settings: "",
  help: "",
  theme: "",
  history: "",
  changes: "",
  diff: "",
  tasks: "",
  memory: "",
  timeline: "",
  radar: "",
  talk: "",
  bus: "",
  result: "",
  doctor: "",
  keys: "",
  todos: "",
  costs: "",
  scores: "",
  web: "",
  peek: "",
  guide: "",
  learned: "",
}

const ASCII: Record<UiGlyph, string> = {
  inbox: "!",
  commands: ">",
  settings: "=",
  help: "?",
  theme: "o",
  style: "*",
  layout: "#",
  history: "<",
  changes: "+",
  diff: "+",
  tasks: "-",
  memory: "@",
  timeline: "|",
  radar: "o",
  talk: ">",
  bus: "=",
  digest: "~",
  result: "#",
  doctor: "+",
  init: "*",
  keys: "^",
  todos: "-",
  costs: "$",
  scores: "*",
  web: "@",
  peek: "o",
  compare: "=",
  guide: "#",
  welcome: "*",
  recipes: "*",
  learned: "~",
}

export function uiGlyph(name: UiGlyph, mode: Mode): string {
  if (mode === "ascii") return ASCII[name]
  if (mode === "nerd") return NERD[name] ?? UNICODE[name]
  return UNICODE[name]
}

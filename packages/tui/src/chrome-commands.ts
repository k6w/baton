import { LOCAL_COMMANDS } from "./completion.ts"

/** TUI-only slash commands, handled in App.tsx (they show up in the completion popup like the others). */
export const CHROME_COMMANDS: Record<string, string> = {
  doctor: "/doctor — check your terminal, agents, logins and config (fix-it keys)",
  init: "/init — set up this project (baton init), then keep or discard what it wrote",
  dictate: "/dictate [install|setup|stop|devices|remove] — speak a message: the text goes into the message box (alt+v)",
  vim: "/vim — vim-style normal / insert modes in the message box (toggle)",
  verbose: "/verbose — verbose transcripts: thoughts, full tool output (ctrl+o)",
  todos: "/todos — every agent's todo list (alt+t)",
}
for (const [k, v] of Object.entries(CHROME_COMMANDS)) if (!(k in LOCAL_COMMANDS)) LOCAL_COMMANDS[k] = v

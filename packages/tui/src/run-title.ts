/** What a run is about (run.title), where the TUI shows it outside the lead pane: the terminal tab. */
import { clip } from "./lines.ts"

/** The terminal tab title: "⚑2 baton · project · what the run is about". */
export function tabTitle(o: { urgent: number; projectName: string; title?: string }): string {
  return `${o.urgent ? `⚑${o.urgent} ` : ""}baton · ${o.projectName || "project"}${o.title ? ` · ${clip(o.title, 40)}` : ""}`
}

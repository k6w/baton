/**
 * `baton web` / `baton --web` / `ui.start = "web"`: Baton with the web view as its interface and
 * no TUI. The pure parts live here (whether to open a browser, how, what to print) so they can be
 * tested; the daemon wiring is in main.ts.
 */

/** Should the browser be opened? Never in CI or tests, and not with --no-open. */
export function shouldOpenBrowser(flags: Record<string, string | boolean>, env: Record<string, string | undefined> = process.env): boolean {
  if (flags["no-open"] === true || flags.open === "false" || flags.open === false) return false
  if (env.BATON_NO_OPEN || env.CI || env.NODE_ENV === "test" || env.BUN_TEST) return false
  return true
}

/** The command that opens `url` in the default browser. */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "darwin") return ["open", url]
  // rundll32 hands the url over untouched (cmd's `start` would need & and ^ escaped)
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url]
  return ["xdg-open", url]
}

/** Open `url` in the default browser; false when there is no way to (headless box, SSH). */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    Bun.spawn(browserCommand(url, platform), { stdio: ["ignore", "ignore", "ignore"], windowsHide: true }).unref()
    return true
  } catch {
    return false
  }
}

/** Does plain `baton` start the web view (ui.start = "web", or --web)? --tui wins over the setting. */
export function startsInWeb(flags: Record<string, string | boolean>, uiStart: string): boolean {
  if (flags.tui) return false
  return !!flags.web || uiStart === "web"
}

/** Is a TUI among the people watching the run? (it says who it is; the web host doesn't) */
export function hasTui(viewers: { via: string }[] | undefined): boolean {
  return !!viewers?.some((v) => v.via === "tui")
}

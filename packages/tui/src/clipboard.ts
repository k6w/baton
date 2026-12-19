/**
 * Copy text: native clipboard tool when we're local (pbcopy / wl-copy / xclip), otherwise
 * OSC 52 through the terminal (works over SSH; tmux needs `set -g set-clipboard on`).
 */
import type { CliRenderer } from "@opentui/core"
import { maskText } from "./ui/mask.ts"

/**
 * In streamer mode the copied text is masked like the screen (a paste lands on stream too); `raw`
 * copies as is — for a link you asked for, which is never shown on screen.
 */
export function copyText(renderer: CliRenderer | undefined, raw: string, opts: { raw?: boolean } = {}): string {
  const text = opts.raw ? raw : maskText(raw)
  const remote = !!(process.env.SSH_TTY || process.env.SSH_CONNECTION)
  if (!remote) {
    const tools: string[][] =
      process.platform === "darwin"
        ? [["pbcopy"]]
        : process.platform === "win32"
          ? [["clip"]]
          : [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]]
    for (const cmd of tools) {
      if (!Bun.which(cmd[0] as string)) continue
      try {
        // clip reads the console code page unless the text is UTF-16 with a byte-order mark
        const input = cmd[0] === "clip" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) : new TextEncoder().encode(text)
        const r = Bun.spawnSync(cmd, { windowsHide: true, stdin: input, stdout: "ignore", stderr: "ignore" })
        if (r.exitCode === 0) return cmd[0] as string
      } catch {}
    }
  }
  try {
    if (renderer?.copyToClipboardOSC52(text)) return "OSC 52"
  } catch {}
  return "nothing (no clipboard available)"
}

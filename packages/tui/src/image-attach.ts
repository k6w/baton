/**
 * ctrl+v in the composer: the clipboard's image becomes an image chip (paste.ts). Terminals only
 * paste text, so the image is read with the OS's own tool — detected, never assumed:
 *   macOS    osascript (`the clipboard as «class PNGf»`)
 *   Windows  PowerShell (System.Windows.Forms.Clipboard.GetImage, saved as PNG)
 *   Linux    wl-paste (Wayland) or xclip (X11)
 * Every failure is a message for the user: no image on the clipboard, the tool is missing, or
 * Baton runs over SSH (the clipboard is on the other machine).
 */
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { PasteStore } from "./paste.ts"

export interface RunResult {
  code: number
  stdout: Uint8Array
  stderr: string
}

/** Everything that touches the machine, so tests inject a fake (never the real clipboard). */
export interface ClipboardDeps {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  which(cmd: string): string | null
  run(cmd: string[]): Promise<RunResult>
  /** A scratch file path (Windows saves the PNG there). */
  tmpFile(): string
  readFile(path: string): Uint8Array
  removeFile(path: string): void
}

export type ClipboardImage = { bytes: Uint8Array; mime: string } | { error: string; empty?: boolean }

export const NO_IMAGE = "no image on the clipboard — copy one first (or drag the file in, or type @path/to/image.png)"

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"]

export function realClipboardDeps(): ClipboardDeps {
  return {
    platform: process.platform,
    env: process.env,
    which: (cmd) => Bun.which(cmd),
    async run(cmd) {
      const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true })
      const [out, err, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited])
      return { code, stdout: new Uint8Array(out), stderr: err }
    },
    tmpFile: () => join(tmpdir(), `baton-clip-${process.pid}-${Date.now()}.png`),
    readFile: (p) => readFileSync(p),
    removeFile: (p) => rmSync(p, { force: true }),
  }
}

const text = (b: Uint8Array) => new TextDecoder().decode(b)

/** `«data PNGf89504E47…»` (osascript's answer) → the bytes. */
export function parseAppleScriptData(out: string): Uint8Array | undefined {
  const m = /«data PNGf([0-9A-Fa-f]+)»/.exec(out)
  if (!m?.[1]) return undefined
  return Uint8Array.from(Buffer.from(m[1], "hex"))
}

/** The image on the clipboard, or why there is none. */
export async function readClipboardImage(deps: ClipboardDeps = realClipboardDeps()): Promise<ClipboardImage> {
  if (deps.env.SSH_TTY || deps.env.SSH_CONNECTION)
    return { error: "can't read the clipboard over SSH (it is on the other machine) — copy the file here and drag it in or type @path" }
  if (deps.platform === "darwin") {
    if (!deps.which("osascript")) return { error: "pasting an image needs osascript (part of macOS)" }
    const r = await deps.run(["osascript", "-e", "the clipboard as «class PNGf»"])
    const bytes = r.code === 0 ? parseAppleScriptData(text(r.stdout)) : undefined
    return bytes ? { bytes, mime: "image/png" } : { error: NO_IMAGE, empty: true }
  }
  if (deps.platform === "win32") {
    const ps = deps.which("powershell") ? "powershell" : deps.which("pwsh") ? "pwsh" : undefined
    if (!ps) return { error: "pasting an image needs PowerShell" }
    const file = deps.tmpFile()
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
      "$i = [System.Windows.Forms.Clipboard]::GetImage()",
      "if ($null -eq $i) { exit 3 }",
      `$i.Save('${file.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    ].join("; ")
    const r = await deps.run([ps, "-NoProfile", "-NonInteractive", "-STA", "-Command", script])
    if (r.code !== 0)
      return r.code === 3 ? { error: NO_IMAGE, empty: true } : { error: `PowerShell couldn't read the clipboard: ${r.stderr.trim() || `exit ${r.code}`}` }
    try {
      return { bytes: deps.readFile(file), mime: "image/png" }
    } catch {
      return { error: NO_IMAGE, empty: true }
    } finally {
      try {
        deps.removeFile(file)
      } catch {}
    }
  }
  // Linux / BSD: Wayland first, then X11
  const wayland = !!deps.env.WAYLAND_DISPLAY && !!deps.which("wl-paste")
  const x11 = !!deps.which("xclip")
  if (!wayland && !x11) return { error: "pasting an image needs wl-paste (wl-clipboard) or xclip — install one" }
  const list = wayland ? ["wl-paste", "--list-types"] : ["xclip", "-selection", "clipboard", "-t", "TARGETS", "-o"]
  const types = await deps.run(list)
  const offered =
    types.code === 0
      ? text(types.stdout)
          .split(/\r?\n/)
          .map((t) => t.trim())
      : []
  const type = IMAGE_TYPES.find((t) => offered.includes(t))
  if (!type) return { error: NO_IMAGE, empty: true }
  const r = await deps.run(wayland ? ["wl-paste", "--no-newline", "--type", type] : ["xclip", "-selection", "clipboard", "-t", type, "-o"])
  if (r.code !== 0 || !r.stdout.byteLength) return { error: NO_IMAGE, empty: true }
  return { bytes: r.stdout, mime: type }
}

/** Read the clipboard's image into `store`: the chip's label to insert, or the message to show. */
export async function attachClipboardImage(store: PasteStore, deps?: ClipboardDeps): Promise<{ label: string } | { error: string; empty?: boolean }> {
  const got = await readClipboardImage(deps)
  if ("error" in got) return got
  const chip = store.addImageBytes(got.bytes, got.mime)
  if (!chip) {
    const error = store.lastError ?? "couldn't attach the clipboard image"
    store.lastError = undefined
    return { error }
  }
  return { label: chip.label }
}

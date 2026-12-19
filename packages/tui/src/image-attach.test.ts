import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { attachClipboardImage, type ClipboardDeps, NO_IMAGE, parseAppleScriptData, type RunResult, readClipboardImage } from "./image-attach.ts"
import { formatSize, imagePath, PasteStore } from "./paste.ts"

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const hex = Buffer.from(PNG).toString("hex").toUpperCase()
const tmp = () => mkdtempSync(join(tmpdir(), "baton-imgattach-"))
const enc = (s: string) => new TextEncoder().encode(s)

/** A fake machine: `tools` on PATH, `answer(cmd)` per command. Never touches the real clipboard. */
function fake(platform: NodeJS.Platform, tools: string[], answer: (cmd: string[]) => Partial<RunResult>, env: Record<string, string> = {}) {
  const calls: string[][] = []
  const files = new Map<string, Uint8Array>()
  const deps: ClipboardDeps = {
    platform,
    env,
    which: (c) => (tools.includes(c) ? `/bin/${c}` : null),
    async run(cmd) {
      calls.push(cmd)
      const r = answer(cmd)
      return { code: r.code ?? 0, stdout: r.stdout ?? new Uint8Array(), stderr: r.stderr ?? "" }
    },
    tmpFile: () => "/tmp/fake-clip.png",
    readFile: (p) => {
      const f = files.get(p)
      if (!f) throw new Error("ENOENT")
      return f
    },
    removeFile: (p) => void files.delete(p),
  }
  return { deps, calls, files }
}

test("macOS: osascript's PNGf data becomes the image", async () => {
  expect(parseAppleScriptData(`«data PNGf${hex}»\n`)).toEqual(PNG)
  expect(parseAppleScriptData("some text")).toBeUndefined()
  const f = fake("darwin", ["osascript"], () => ({ stdout: enc(`«data PNGf${hex}»\n`) }))
  expect(await readClipboardImage(f.deps)).toEqual({ bytes: PNG, mime: "image/png" })
  expect(f.calls[0]?.[0]).toBe("osascript")
  // nothing image-like copied: osascript fails ("Can't make … into type «class PNGf»")
  const none = fake("darwin", ["osascript"], () => ({ code: 1, stderr: "can't make" }))
  expect(await readClipboardImage(none.deps)).toEqual({ error: NO_IMAGE, empty: true })
})

test("Windows: PowerShell saves the clipboard image to a temp file; exit 3 = none", async () => {
  const f = fake("win32", ["powershell"], (cmd) => {
    expect(cmd.slice(0, 4)).toEqual(["powershell", "-NoProfile", "-NonInteractive", "-STA"])
    expect(cmd[5]).toContain("Clipboard]::GetImage()")
    expect(cmd[5]).toContain("/tmp/fake-clip.png")
    f.files.set("/tmp/fake-clip.png", PNG)
    return {}
  })
  expect(await readClipboardImage(f.deps)).toEqual({ bytes: PNG, mime: "image/png" })
  expect(f.files.size).toBe(0) // the temp file is removed
  expect(await readClipboardImage(fake("win32", ["pwsh"], () => ({ code: 3 })).deps)).toEqual({ error: NO_IMAGE, empty: true })
  const missing = await readClipboardImage(fake("win32", [], () => ({})).deps)
  expect("error" in missing && missing.error).toContain("PowerShell")
})

test("Linux: wl-paste on Wayland, else xclip; picks an image type the clipboard offers", async () => {
  const wl = fake("linux", ["wl-paste", "xclip"], (cmd) => (cmd[1] === "--list-types" ? { stdout: enc("text/plain\nimage/jpeg\n") } : { stdout: PNG }), {
    WAYLAND_DISPLAY: "wayland-0",
  })
  expect(await readClipboardImage(wl.deps)).toEqual({ bytes: PNG, mime: "image/jpeg" })
  expect(wl.calls[1]).toEqual(["wl-paste", "--no-newline", "--type", "image/jpeg"])
  // X11: xclip (wl-paste installed but no Wayland session)
  const x = fake("linux", ["wl-paste", "xclip"], (cmd) => (cmd.includes("TARGETS") ? { stdout: enc("TARGETS\nimage/png\n") } : { stdout: PNG }))
  expect(await readClipboardImage(x.deps)).toEqual({ bytes: PNG, mime: "image/png" })
  expect(x.calls[1]).toEqual(["xclip", "-selection", "clipboard", "-t", "image/png", "-o"])
  // text only on the clipboard
  const txt = fake("linux", ["xclip"], () => ({ stdout: enc("UTF8_STRING\ntext/plain\n") }))
  expect(await readClipboardImage(txt.deps)).toEqual({ error: NO_IMAGE, empty: true })
  // no tool: say which to install
  const r = await readClipboardImage(fake("linux", [], () => ({})).deps)
  expect("error" in r && r.error).toContain("wl-paste (wl-clipboard) or xclip")
})

test("over SSH the clipboard is on the other machine", async () => {
  const f = fake("darwin", ["osascript"], () => ({ stdout: enc(`«data PNGf${hex}»`) }), { SSH_CONNECTION: "1 2 3 4" })
  const r = await readClipboardImage(f.deps)
  expect("error" in r && r.error).toContain("SSH")
  expect(f.calls).toEqual([])
})

test("attachClipboardImage: saved as a chip `[image N: name size]`; non-images refused", async () => {
  const root = tmp()
  const store = new PasteStore(root)
  const ok = await attachClipboardImage(store, fake("darwin", ["osascript"], () => ({ stdout: enc(`«data PNGf${hex}»`) })).deps)
  expect(ok).toEqual({ label: "[image 1: pasted.png 16 B]" })
  const chip = store.list()[0]!
  expect(existsSync(chip.body)).toBe(true)
  expect(readFileSync(chip.body)).toEqual(Buffer.from(PNG))
  // on submit the chip becomes the path marker the daemon attaches
  expect(store.expand(`what is this ${chip.label}`)).toBe(`what is this [image: ${chip.body}]`)
  // backspace right after the chip removes it whole
  const text = `x ${chip.label}`
  expect(store.chipBefore(text, text.length)).toBe(chip)
  // bytes that claim to be PNG but aren't
  const bad = await attachClipboardImage(
    store,
    fake("linux", ["xclip"], (c) => (c.includes("TARGETS") ? { stdout: enc("image/png") } : { stdout: enc("hello") })).deps,
  )
  expect("error" in bad && bad.error).toContain("not an image")
  expect(store.lastError).toBeUndefined()
  // no image: the user is told
  const none = await attachClipboardImage(store, fake("darwin", ["osascript"], () => ({ code: 1 })).deps)
  expect(none).toEqual({ error: NO_IMAGE, empty: true })
})

test("a dragged file path (quoted, file://, shell-escaped) is an image; sizes read well", () => {
  const dir = tmp()
  const p = join(dir, "My Shot.png")
  writeFileSync(p, PNG)
  expect(imagePath(`'${p}'`, dir)).toBe(p)
  expect(imagePath(`file://${encodeURI(p)}`, dir)).toBe(p)
  if (process.platform !== "win32") expect(imagePath(p.replace(/ /g, "\\ "), dir)).toBe(p)
  expect(imagePath(join(dir, "x.bmp"), dir)).toBeUndefined()
  const store = new PasteStore(dir)
  expect(store.addImageFile(p)?.label).toBe("[image 1: My-Shot.png 16 B]")
  expect(formatSize(240 * 1024)).toBe("240 KB")
  expect(formatSize(1.5 * 1024 * 1024)).toBe("1.5 MB")
})

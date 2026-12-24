/**
 * Big pastes collapse to a chip in the composer, `[Pasted text #1 · 214 lines]`, and expand
 * back to the full text on submit. Images (a pasted `image/*` payload, the clipboard's image via
 * ctrl+v — image-attach.ts — or a pasted/dragged path to an image file) are saved under
 * `.baton/attachments/` (git-ignored, at most MAX_IMAGE_BYTES, real image bytes only) and shown as
 * `[image 1: shot.png 240 KB]`; on submit the chip becomes `[image: /abs/path]`, which the daemon
 * attaches as an image (daemon/src/attachments.ts) and shows as `[image: shot.png]`.
 * A chip is one unit in the box (ui/atomic-chips.ts): it stays whole or goes as a whole.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, extname, isAbsolute, join, resolve } from "node:path"
import { sniffImage } from "@batonsh/protocol"

export const DEFAULT_COLLAPSE_LINES = 10
export const COLLAPSE_CHARS = 800

export interface Chip {
  n: number
  kind: "text" | "image"
  /** text: the pasted text; image: the saved file's absolute path. */
  body: string
  label: string
  /** image: its file name and size. */
  name?: string
  size?: number
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"])
const MIME_EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" }

/** Pasted / copied images bigger than this are refused (the daemon's cap too: daemon/src/attachments.ts). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** `240 KB`, `1.4 MB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function lineCount(text: string): number {
  return text.replace(/\n$/, "").split("\n").length
}

/** A paste this big goes in as a chip (`lines` = ui.paste_collapse_lines; 0 = never). */
export function shouldCollapse(text: string, lines = DEFAULT_COLLAPSE_LINES): boolean {
  if (lines <= 0) return false
  return lineCount(text) > lines || text.length > COLLAPSE_CHARS
}

/** A pasted path (terminals paste a dragged file as its path) that names an existing image. */
export function imagePath(text: string, cwd: string): string | undefined {
  let t = text.trim()
  if (!t || t.includes("\n")) return undefined
  // quoted, a file:// URL, or with shell escapes (`My\ Shot.png`) as terminals paste a dragged file
  t = t.replace(/^["']|["']$/g, "")
  if (t.startsWith("file://")) {
    t = t.slice(7)
    try {
      t = decodeURI(t)
    } catch {}
  }
  if (!existsSync(t) && /\\./.test(t) && process.platform !== "win32") t = t.replace(/\\(.)/g, "$1")
  if (!IMAGE_EXT.has(extname(t).toLowerCase())) return undefined
  const p = isAbsolute(t) ? t : join(cwd, t)
  try {
    return statSync(p).isFile() ? p : undefined
  } catch {
    return undefined
  }
}

/** A chip's place in the draft. */
export interface ChipRange {
  chip: Chip
  start: number
  end: number
}

/**
 * An edit that cut into a chip, widened to the whole chip: replace `start`–`end` of `before` with
 * `insert`. Undefined when every chip is untouched or gone completely.
 */
export function growEdit(before: string, after: string, chips: ChipRange[]): { start: number; end: number; insert: string } | undefined {
  if (before === after || !chips.length) return undefined
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = before.length
  let to = after.length
  while (end > start && to > start && before[end - 1] === after[to - 1]) {
    end--
    to--
  }
  const insert = after.slice(start, to)
  const splits = (s: number, e: number) => chips.some((c) => s < c.end && c.start < e && (c.start < s || e < c.end))
  if (!insert) {
    // "[" deleted out of "[[": the same edit can be read at several places, one of them may leave every chip whole
    let s = start
    let e = end
    while (s > 0 && before[s - 1] === before[e - 1]) {
      s--
      e--
      if (!splits(s, e)) return undefined
    }
  }
  const cut = chips.filter((c) => c.start < end && start < c.end && !after.includes(c.chip.label))
  const from = Math.min(start, ...cut.map((c) => c.start))
  const until = Math.max(end, ...cut.map((c) => c.end))
  return from === start && until === end ? undefined : { start: from, end: until, insert }
}

export class PasteStore {
  private chips: Chip[] = []
  private next = 1

  /** Why the last image paste was refused (shown to the user). */
  lastError?: string

  constructor(private readonly root: string) {}

  list(): readonly Chip[] {
    return this.chips
  }

  addText(text: string): Chip {
    const n = this.next++
    const rows = lineCount(text)
    const chip: Chip = { n, kind: "text", body: text, label: `[Pasted text #${n} · ${rows} ${rows === 1 ? "line" : "lines"}]` }
    this.chips.push(chip)
    return chip
  }

  private attachmentsDir(): string {
    const dir = join(this.root, ".baton", "attachments")
    mkdirSync(dir, { recursive: true })
    // ignored by git even in a project whose .baton/.gitignore predates attachments
    const gi = join(dir, ".gitignore")
    if (!existsSync(gi)) writeFileSync(gi, "*\n")
    return dir
  }

  private tooBig(bytes: number): boolean {
    if (bytes <= MAX_IMAGE_BYTES) return false
    this.lastError = `image is ${(bytes / 1024 / 1024).toFixed(1)} MB: the limit is ${MAX_IMAGE_BYTES / 1024 / 1024} MB`
    return true
  }

  private notImage(head: Uint8Array): boolean {
    if (sniffImage(head)) return false
    this.lastError = "not an image Baton can attach (PNG, JPEG, GIF or WebP)"
    return true
  }

  /** A folder of its own per image, so the file keeps its name (`[image: shot.png]`). */
  private slot(name: string): string {
    const sub = join(this.attachmentsDir(), `${Date.now().toString(36)}-${this.next}`)
    mkdirSync(sub, { recursive: true })
    return join(sub, name.replace(/[\\/:*?"<>|\s]+/g, "-") || "image.png")
  }

  /** Save pasted image bytes; undefined when it can't be written, is too big or isn't an image (see lastError). */
  addImageBytes(bytes: Uint8Array, mime: string, name?: string): Chip | undefined {
    this.lastError = undefined
    if (this.tooBig(bytes.byteLength) || this.notImage(bytes)) return undefined
    try {
      const file = this.slot(name ?? `pasted${MIME_EXT[sniffImage(bytes) ?? mime] ?? ".png"}`)
      writeFileSync(file, bytes)
      return this.image(file, bytes.byteLength)
    } catch {
      this.lastError = "couldn't save the image under .baton/attachments"
      return undefined
    }
  }

  /** Copy an image file into the attachments (so it survives the original being moved). */
  addImageFile(path: string): Chip | undefined {
    this.lastError = undefined
    try {
      const size = statSync(path).size
      if (this.tooBig(size) || this.notImage(readFileSync(path).subarray(0, 16))) return undefined
      const dir = this.attachmentsDir()
      const file = path.startsWith(dir) ? path : this.slot(basename(path))
      if (file !== path) copyFileSync(path, file)
      return this.image(file, size)
    } catch {
      this.lastError = "couldn't copy the image under .baton/attachments"
      return undefined
    }
  }

  private image(file: string, size: number): Chip {
    const n = this.next++
    const name = basename(file)
    // absolute: a worker's worktree has no .baton/attachments, so a project-relative path wouldn't resolve there
    const chip: Chip = { n, kind: "image", body: resolve(file).replace(/\\/g, "/"), label: `[image ${n}: ${name} ${formatSize(size)}]`, name, size }
    this.chips.push(chip)
    return chip
  }

  /** Where each chip's untouched label is in `text`, in order. */
  ranges(text: string): ChipRange[] {
    const live = this.chips.filter((c) => text.includes(c.label))
    if (!live.length) return []
    const byLabel = new Map(live.map((c) => [c.label, c]))
    const re = new RegExp(live.map((c) => c.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g")
    return [...text.matchAll(re)].map((m) => ({ chip: byLabel.get(m[0]) as Chip, start: m.index, end: m.index + m[0].length }))
  }

  /** The text to send: every chip still in `text`, label untouched, replaced by its content. One that was deleted is never sent. */
  expand(text: string): string {
    let out = ""
    let at = 0
    // one pass: a pasted text that contains another chip's label stays as pasted
    for (const { chip, start, end } of this.ranges(text)) {
      out += text.slice(at, start) + (chip.kind === "text" ? chip.body : `[image: ${chip.body}]`)
      at = end
    }
    return out + text.slice(at)
  }

  /**
   * The message begins with a chip: what it expands to is pasted content, so it's always sent as
   * a plain message (a paste starting with `!!`, `/` or `#` must never run as a command).
   */
  startsWithChip(text: string): boolean {
    const t = text.trimStart()
    return this.ranges(t)[0]?.start === 0
  }

  /** Images still referenced by `text` (for adapters that take attachments). */
  images(text: string): string[] {
    return this.chips.filter((c) => c.kind === "image" && text.includes(c.label)).map((c) => c.body)
  }

  /** Forget chips no longer in the text (after submit or a clear). */
  prune(text: string): void {
    this.chips = this.chips.filter((c) => text.includes(c.label))
    if (!this.chips.length) this.next = 1
  }

  exists(c: Chip): boolean {
    return c.kind === "text" || existsSync(isAbsolute(c.body) ? c.body : join(this.root, c.body))
  }
}

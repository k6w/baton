/**
 * Big pastes collapse to a chip in the composer, `[Pasted text #1 · 214 lines]`, and expand
 * back to the full text on submit. Images (a pasted `image/*` payload, or a pasted path to an
 * image file) are saved under `.baton/attachments/` (git-ignored, at most MAX_IMAGE_BYTES) and
 * shown as `[Image #1]`; the agent gets the file's absolute path (a worker's worktree has no
 * .baton/attachments of its own). Backspace right after a chip removes the whole chip.
 */
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs"
import { extname, isAbsolute, join, resolve } from "node:path"

export const DEFAULT_COLLAPSE_LINES = 10
export const COLLAPSE_CHARS = 800

export interface Chip {
  n: number
  kind: "text" | "image"
  /** text: the pasted text; image: the saved file's absolute path. */
  body: string
  label: string
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"])
const MIME_EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp" }

/** Pasted / copied images bigger than this are refused (they'd bloat the state dir and every agent's context). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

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
  t = t.replace(/^["']|["']$/g, "").replace(/^file:\/\//, "")
  if (!IMAGE_EXT.has(extname(t).toLowerCase())) return undefined
  const p = isAbsolute(t) ? t : join(cwd, t)
  try {
    return statSync(p).isFile() ? p : undefined
  } catch {
    return undefined
  }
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
    const chip: Chip = { n, kind: "text", body: text, label: `[Pasted text #${n} · ${lineCount(text)} lines]` }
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

  /** Save pasted image bytes; undefined when it can't be written or is too big (see lastError). */
  addImageBytes(bytes: Uint8Array, mime: string): Chip | undefined {
    this.lastError = undefined
    if (this.tooBig(bytes.byteLength)) return undefined
    try {
      const n = this.next
      const file = join(this.attachmentsDir(), `paste-${Date.now()}-${n}${MIME_EXT[mime] ?? ".png"}`)
      writeFileSync(file, bytes)
      return this.image(file)
    } catch {
      return undefined
    }
  }

  /** Copy an image file into the attachments (so it survives the original being moved). */
  addImageFile(path: string): Chip | undefined {
    this.lastError = undefined
    try {
      if (this.tooBig(statSync(path).size)) return undefined
      const n = this.next
      const dir = this.attachmentsDir()
      const file = path.startsWith(dir) ? path : join(dir, `image-${Date.now()}-${n}${extname(path).toLowerCase()}`)
      if (file !== path) copyFileSync(path, file)
      return this.image(file)
    } catch {
      return undefined
    }
  }

  private image(file: string): Chip {
    const n = this.next++
    // absolute: a worker's worktree has no .baton/attachments, so a project-relative path wouldn't resolve there
    const chip: Chip = { n, kind: "image", body: resolve(file).replace(/\\/g, "/"), label: `[Image #${n}]` }
    this.chips.push(chip)
    return chip
  }

  /** The text to send: every chip still in `text` replaced by its content. */
  expand(text: string): string {
    const live = this.chips.filter((c) => text.includes(c.label))
    if (!live.length) return text
    // one pass: a pasted text that contains another chip's label stays as pasted
    const re = new RegExp(live.map((c) => c.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g")
    const byLabel = new Map(live.map((c) => [c.label, c.kind === "text" ? c.body : `[Image: ${c.body}]`]))
    return text.replace(re, (m) => byLabel.get(m) ?? m)
  }

  /**
   * The message begins with a chip: what it expands to is pasted content, so it's always sent as
   * a plain message (a paste starting with `!!`, `/` or `#` must never run as a command).
   */
  startsWithChip(text: string): boolean {
    const t = text.trimStart()
    return this.chips.some((c) => t.startsWith(c.label))
  }

  /** Images still referenced by `text` (for adapters that take attachments). */
  images(text: string): string[] {
    return this.chips.filter((c) => c.kind === "image" && text.includes(c.label)).map((c) => c.body)
  }

  /** The chip ending exactly at `cursor` in `text` (backspace there removes it whole). */
  chipBefore(text: string, cursor: number): Chip | undefined {
    const before = text.slice(0, cursor)
    return this.chips.find((c) => before.endsWith(c.label))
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

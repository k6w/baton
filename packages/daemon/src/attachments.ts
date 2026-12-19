/**
 * Images attached to a message to an agent. Two ways in, both resolved here by the daemon so every
 * client gets the same thing:
 *   - `[image: /abs/path.png]` — what the TUI sends for a pasted/dropped image chip. The text the user
 *     sees (and history, export) keeps just `[image: name.png]`.
 *   - `@path/to/shot.png` — a file mention with an image extension: attached instead of inlined.
 * Each one is checked (real image magic bytes, at most MAX_IMAGE_BYTES, at most MAX_IMAGES per message,
 * inside the project or the attachments dir) and stored as a copy under `.baton/attachments/` so the
 * absolute path stays readable by every agent (a worker's worktree has none of its own).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, isAbsolute, join, relative } from "node:path"
import { type AdapterCapabilities, imageFallbackText, isImagePath, type PromptImage, sniffImage } from "@batonsh/protocol"
import { mentionedPaths } from "./file-mentions.ts"

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_IMAGES = 8

/** `[image: <path>]` as the TUI expands an image chip (case-insensitive, `[Image: …]` too). */
const MARKER = /\[image: ([^\]\n]+)\]/gi

export function attachmentsDir(root: string): string {
  return join(root, ".baton", "attachments")
}

function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true })
  const gi = join(dir, ".gitignore")
  if (!existsSync(gi)) writeFileSync(gi, "*\n")
}

const inside = (dir: string, p: string) => {
  const rel = relative(dir, p)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

const isFileAt = (p: string) => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

const realOr = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return undefined
  }
}

export interface ImageCollect {
  /** The text with each `[image: /abs/path]` shortened to `[image: name]`. */
  text: string
  images: PromptImage[]
}

/**
 * The images `text` attaches, validated and stored. Throws (with a message for the user) when one
 * can't be attached: not an image, too big, too many, outside the project. An `@x.png` that names
 * no file is just text.
 */
export function collectImages(text: string, root: string, agentNames: Iterable<string> = []): ImageCollect {
  const realRoot = realOr(root)
  if (!realRoot) return { text, images: [] }
  const dir = attachmentsDir(realRoot)
  const images: PromptImage[] = []
  const seen = new Map<string, PromptImage>()

  const take = (p: string, shown: string): PromptImage | undefined => {
    const real = realOr(isAbsolute(p) ? p : join(realRoot, p))
    if (!real) return undefined
    const known = seen.get(real)
    if (known) return known
    const realDir = realOr(dir)
    if (!inside(realRoot, real) && !(realDir && inside(realDir, real))) throw new Error(`can't attach ${shown}: it is outside the project`)
    const st = statSync(real)
    if (!st.isFile()) throw new Error(`can't attach ${shown}: not a file`)
    if (st.size > MAX_IMAGE_BYTES)
      throw new Error(`can't attach ${shown}: ${(st.size / 1024 / 1024).toFixed(1)} MB is over the ${MAX_IMAGE_BYTES / 1024 / 1024} MB limit`)
    const bytes = readFileSync(real)
    const mediaType = sniffImage(bytes)
    if (!mediaType) throw new Error(`can't attach ${shown}: not a PNG, JPEG, GIF or WebP image`)
    if (images.length >= MAX_IMAGES) throw new Error(`too many images: at most ${MAX_IMAGES} per message`)
    let stored = real
    if (!(realDir && inside(realDir, real))) {
      // a copy: the original may change or move, and the record must keep pointing at what was sent
      const sub = join(dir, `${Date.now().toString(36)}-${images.length + 1}`)
      ensureDir(dir)
      mkdirSync(sub, { recursive: true })
      stored = join(sub, basename(real))
      copyFileSync(real, stored)
    }
    const img: PromptImage = { path: stored.replace(/\\/g, "/"), name: basename(real), mediaType, size: st.size }
    images.push(img)
    seen.set(real, img)
    return img
  }

  const out = text.replace(MARKER, (m, raw: string) => {
    const p = raw.trim()
    if (!isAbsolute(p) && !p.includes("/") && !p.includes("\\")) return m // already just a name
    // only a path that exists is an attachment: `[image: foo/bar]` in a pasted log is just text
    const img = isFileAt(isAbsolute(p) ? p : join(realRoot, p)) ? take(p, basename(p)) : undefined
    return img ? `[image: ${img.name}]` : m
  })
  for (const p of mentionedPaths(out, agentNames)) if (isImagePath(p)) take(p, `@${p}`)
  return { text: out, images }
}

/**
 * The images of an edited held message: what the new text attaches, plus earlier ones it still
 * names as `[image: name]` (a pasted image's marker was shortened when it was first sent).
 */
export function editedImages(text: string, before: readonly PromptImage[] | undefined, root: string, agentNames: Iterable<string> = []): ImageCollect {
  const now = collectImages(text, root, agentNames)
  const kept = (before ?? []).filter((i) => now.text.includes(`[image: ${i.name}]`) && !now.images.some((n) => n.path === i.path))
  const images = [...kept, ...now.images]
  if (images.length > MAX_IMAGES) throw new Error(`too many images: at most ${MAX_IMAGES} per message`)
  return { text: now.text, images }
}

/**
 * What an agent gets for a prompt with images: an adapter that takes images gets them as such;
 * any other gets each one's saved path in the text, with a note to open it.
 */
export function imagePrompt(
  text: string,
  images: PromptImage[] | undefined,
  caps: Pick<AdapterCapabilities, "images"> | undefined,
): { text: string; images?: PromptImage[] } {
  if (!images?.length) return { text }
  if (caps?.images) return { text, images }
  return { text: text + imageFallbackText(images) }
}

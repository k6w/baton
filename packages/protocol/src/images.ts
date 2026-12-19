/**
 * Images attached to a prompt (a pasted screenshot, an `@shot.png` mention). The daemon validates
 * and stores them; adapters whose capabilities say `images: true` hand them to the model as images,
 * every other agent gets the saved file's absolute path in the text (see imageFallbackText).
 */
import { readFileSync } from "node:fs"

export type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

/** One image attached to a prompt. Events carry it without `base64` (never the bytes). */
export interface PromptImage {
  /** Absolute path of the stored copy (readable by every agent, worktrees included). */
  path: string
  /** File name shown to people: `[image: name]`. */
  name: string
  mediaType: ImageMediaType
  /** Bytes on disk. */
  size: number
  /** The file's content, when the sender already has it (adapters read `path` otherwise). */
  base64?: string
}

/** File extensions that make an `@mention` (or a pasted path) an image. */
export const IMAGE_EXTENSIONS: readonly string[] = [".png", ".jpg", ".jpeg", ".gif", ".webp"]

export function isImagePath(p: string): boolean {
  const lower = p.toLowerCase()
  return IMAGE_EXTENSIONS.some((e) => lower.endsWith(e))
}

/** The real type from the file's first bytes (magic numbers); undefined when it isn't one we take. */
export function sniffImage(b: Uint8Array): ImageMediaType | undefined {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x)
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png"
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg"
  if (b.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return "image/gif"
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"
  return undefined
}

/** The image's content as base64 (from `base64`, else read from `path`). */
export function imageBase64(img: PromptImage): string {
  return img.base64 ?? readFileSync(img.path).toString("base64")
}

/** For an agent that can't take images: one line per image naming the saved file ("" when none). */
export function imageFallbackText(images: readonly PromptImage[] | undefined): string {
  if (!images?.length) return ""
  return `\n\n${images.map((i) => `[image saved at ${i.path}; open it with your file tools]`).join("\n")}`
}

/** What a record of the image keeps (no bytes). */
export function imageMeta(img: PromptImage): Omit<PromptImage, "base64"> {
  return { path: img.path, name: img.name, mediaType: img.mediaType, size: img.size }
}

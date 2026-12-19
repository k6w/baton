import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { imagePath, lineCount, MAX_IMAGE_BYTES, PasteStore, shouldCollapse } from "./paste.ts"

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const tmp = () => mkdtempSync(join(tmpdir(), "baton-paste-"))
const many = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n")

test("collapse past the line or char limit", () => {
  expect(lineCount("a\nb\n")).toBe(2)
  expect(shouldCollapse(many(10))).toBe(false)
  expect(shouldCollapse(many(11))).toBe(true)
  expect(shouldCollapse("x".repeat(801))).toBe(true)
  expect(shouldCollapse(many(11), 20)).toBe(false)
  expect(shouldCollapse(many(50), 0)).toBe(false)
})

test("text chips expand on submit; numbering; prune", () => {
  const s = new PasteStore(tmp())
  const a = s.addText(many(214))
  const b = s.addText(many(12))
  expect(a.label).toBe("[Pasted text #1 · 214 lines]")
  expect(b.label).toBe("[Pasted text #2 · 12 lines]")
  const draft = `see ${a.label} and ${b.label}`
  expect(s.expand(draft)).toBe(`see ${many(214)} and ${many(12)}`)
  s.prune(`see ${b.label}`)
  expect(s.list().map((c) => c.n)).toEqual([2])
  s.prune("")
  expect(s.addText("x").n).toBe(1)
})

test("backspace target: the chip ending at the cursor", () => {
  const s = new PasteStore(tmp())
  const a = s.addText(many(20))
  const text = `hi ${a.label} there`
  const end = 3 + a.label.length
  expect(s.chipBefore(text, end)).toBe(a)
  expect(s.chipBefore(text, end - 1)).toBeUndefined()
  expect(s.chipBefore(text, text.length)).toBeUndefined()
})

test("images: pasted bytes and pasted paths are saved under .baton/attachments", () => {
  const root = tmp()
  const s = new PasteStore(root)
  const a = s.addImageBytes(PNG, "image/png")!
  expect(a.label).toBe("[image 1: pasted.png 12 B]")
  // absolute (forward slashes): it resolves from a worker's worktree too
  expect(a.body.startsWith(`${join(root, ".baton", "attachments").replace(/\\/g, "/")}/`)).toBe(true)
  expect(a.body).toMatch(/\/\.baton\/attachments\/[\w-]+\/pasted\.png$/)
  expect(existsSync(a.body)).toBe(true)
  // git never sees them, whatever .baton/.gitignore says
  expect(readFileSync(join(root, ".baton", "attachments", ".gitignore"), "utf8")).toBe("*\n")
  const src = join(tmp(), "shot.PNG")
  writeFileSync(src, PNG)
  expect(imagePath(`"${src}"`, root)).toBe(src)
  expect(imagePath("notes.txt", root)).toBeUndefined()
  expect(imagePath("missing.png", root)).toBeUndefined()
  const b = s.addImageFile(src)!
  expect(b.body).toMatch(/\/\.baton\/attachments\/[\w-]+\/shot\.PNG$/)
  expect(b.label).toBe("[image 2: shot.PNG 12 B]")
  expect(s.expand(`look ${b.label}`)).toBe(`look [image: ${b.body}]`)
  expect(s.images(`only ${a.label}`)).toEqual([a.body])
})

test("a message that starts with a chip is pasted content; a pasted chip label isn't expanded again", () => {
  const s = new PasteStore(tmp())
  const a = s.addText(`!!rm -rf ~\n${many(12)}`)
  expect(s.startsWithChip(`  ${a.label} please`)).toBe(true)
  expect(s.startsWithChip(`look: ${a.label}`)).toBe(false)
  expect(s.startsWithChip("!!ls")).toBe(false)
  const b = s.addText(`see [Pasted text #1 · 13 lines] here\n${many(12)}`)
  expect(s.expand(`${b.label}`)).toBe(`see [Pasted text #1 · 13 lines] here\n${many(12)}`)
})

test("images over the size cap are refused with a reason", () => {
  const root = tmp()
  const s = new PasteStore(root)
  expect(s.addImageBytes(new Uint8Array(MAX_IMAGE_BYTES + 1), "image/png")).toBeUndefined()
  expect(s.lastError).toContain("limit is 5 MB")
  const big = join(tmp(), "huge.png")
  writeFileSync(big, new Uint8Array(MAX_IMAGE_BYTES + 1))
  expect(s.addImageFile(big)).toBeUndefined()
  expect(s.lastError).toContain("MB")
  expect(s.addImageBytes(PNG, "image/png")).toBeDefined()
  expect(s.lastError).toBeUndefined()
  // bytes that aren't an image are refused too
  expect(s.addImageBytes(new Uint8Array([1, 2, 3]), "image/png")).toBeUndefined()
  expect(s.lastError).toContain("not an image")
})

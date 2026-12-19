import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { imageFallbackText, type PromptImage, type PromptInput, sniffImage } from "@batonsh/protocol"
import { claudeUserContent } from "../../adapters/claude/src/images.ts"
import { textInput as codexTurnInput } from "../../adapters/codex/src/session.ts"
import { nativeUserMessage } from "../../adapters/native/src/prompt-images.ts"
import { attachmentsDir, collectImages, editedImages, imagePrompt, MAX_IMAGE_BYTES, MAX_IMAGES } from "./attachments.ts"
import { type Daemon, startDaemon } from "./daemon.ts"
import { inlineFileMentions } from "./file-mentions.ts"
import { handleInput } from "./input.ts"

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])
const GIF = new TextEncoder().encode("GIF89a\x01\x00\x01\x00")
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50])
const tmp = (p = "baton-attach-") => realpathSync(mkdtempSync(join(tmpdir(), p)))

test("magic bytes decide the type, not the extension", () => {
  expect(sniffImage(PNG)).toBe("image/png")
  expect(sniffImage(JPEG)).toBe("image/jpeg")
  expect(sniffImage(GIF)).toBe("image/gif")
  expect(sniffImage(WEBP)).toBe("image/webp")
  expect(sniffImage(new TextEncoder().encode("not an image at all"))).toBeUndefined()
  expect(sniffImage(PNG.subarray(0, 4))).toBeUndefined()
  // RIFF but not WebP (a WAV)
  expect(sniffImage(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeUndefined()
})

// stored paths always use forward slashes, on Windows too
const fwd = (p: string) => p.replace(/\\/g, "/")

test("@image mentions attach (stored as a copy); the text stays as typed; files aren't inlined", () => {
  const root = tmp()
  mkdirSync(join(root, "docs"))
  writeFileSync(join(root, "docs", "shot.png"), PNG)
  writeFileSync(join(root, "photo.JPG"), JPEG)
  const r = collectImages("compare @docs/shot.png with @photo.JPG and @missing.png", root)
  expect(r.text).toBe("compare @docs/shot.png with @photo.JPG and @missing.png")
  expect(r.images.map((i) => [i.name, i.mediaType, i.size])).toEqual([
    ["shot.png", "image/png", PNG.length],
    ["photo.JPG", "image/jpeg", JPEG.length],
  ])
  for (const i of r.images) {
    expect(i.path.startsWith(fwd(attachmentsDir(root)))).toBe(true)
    expect(existsSync(i.path)).toBe(true)
    expect(i.base64).toBeUndefined() // events/records never carry bytes
  }
  expect(readFileSync(join(attachmentsDir(root), ".gitignore"), "utf8")).toBe("*\n")
  // file-mentions leaves images to attachments.ts (no "binary file" note); a missing one gets a note
  expect(inlineFileMentions("see @docs/shot.png", root)).toBe("")
  expect(inlineFileMentions("see @missing.png", root)).toBe('\n\n<file path="missing.png" note="not attached: image not found" />')
  expect(inlineFileMentions("see @missing.txt", root)).toBe("")
  // the same image twice is one attachment
  expect(collectImages("@docs/shot.png again @docs/shot.png", root).images.length).toBe(1)
})

test("TUI chip markers `[image: /abs]` attach and are shortened to `[image: name]`", () => {
  const root = tmp()
  const dir = join(attachmentsDir(root), "x1")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "pasted.png"), PNG)
  const r = collectImages(`what's wrong here [image: ${join(dir, "pasted.png")}] ?`, root)
  expect(r.text).toBe("what's wrong here [image: pasted.png] ?")
  // already in the attachments dir: not copied again
  expect(r.images).toEqual([{ path: fwd(join(dir, "pasted.png")), name: "pasted.png", mediaType: "image/png", size: PNG.length }])
  // a bare name (already shortened, e.g. an edited message) is left alone
  expect(collectImages("[image: pasted.png]", root)).toEqual({ text: "[image: pasted.png]", images: [] })
  // a marker naming no file is ordinary text (a pasted log): left alone, nothing attached
  const log = `ERROR [image: ${join(dir, "gone.png")}] and [image: foo/bar] failed`
  expect(collectImages(log, root)).toEqual({ text: log, images: [] })
  // an existing file that isn't valid still fails the send
  writeFileSync(join(dir, "fake.png"), "text")
  expect(() => collectImages(`[image: ${join(dir, "fake.png")}]`, root)).toThrow("not a PNG")
})

test("refused: not an image, too big, too many, outside the project (also via a symlink)", () => {
  const root = tmp()
  writeFileSync(join(root, "fake.png"), "just text pretending")
  expect(() => collectImages("@fake.png", root)).toThrow("not a PNG, JPEG, GIF or WebP image")
  const big = new Uint8Array(MAX_IMAGE_BYTES + 1)
  big.set(PNG)
  writeFileSync(join(root, "big.png"), big)
  expect(() => collectImages("@big.png", root)).toThrow("over the 5 MB limit")
  for (let i = 0; i <= MAX_IMAGES; i++) writeFileSync(join(root, `i${i}.png`), PNG)
  const many = Array.from({ length: MAX_IMAGES + 1 }, (_, i) => `@i${i}.png`).join(" ")
  expect(() => collectImages(many, root)).toThrow(`at most ${MAX_IMAGES}`)
  expect(collectImages(many.split(" ").slice(0, MAX_IMAGES).join(" "), root).images.length).toBe(MAX_IMAGES)
  const outside = tmp("baton-outside-")
  writeFileSync(join(outside, "secret.png"), PNG)
  expect(() => collectImages(`[image: ${join(outside, "secret.png")}]`, root)).toThrow("outside the project")
  expect(() => collectImages(`@${join(outside, "secret.png")}`, root)).toThrow("outside the project")
  symlinkSync(join(outside, "secret.png"), join(root, "link.png"))
  expect(() => collectImages("@link.png", root)).toThrow("outside the project")
})

const img = (dir: string): PromptImage => {
  writeFileSync(join(dir, "a.png"), PNG)
  return { path: join(dir, "a.png"), name: "a.png", mediaType: "image/png", size: PNG.length }
}

test("imagePrompt: images for adapters that take them, the saved path + a note for every other", () => {
  const i = img(tmp())
  expect(imagePrompt("hi", [i], { images: true })).toEqual({ text: "hi", images: [i] })
  const other = imagePrompt("hi", [i], { images: false })
  expect(other.images).toBeUndefined()
  expect(other.text).toBe(`hi\n\n[image saved at ${i.path}; open it with your file tools]`)
  expect(imagePrompt("hi", [i], undefined).text).toBe(`hi${imageFallbackText([i])}`)
  expect(imagePrompt("hi", [], { images: true })).toEqual({ text: "hi" })
})

test("Claude: text block + base64 image block in the user message", () => {
  const i = img(tmp())
  expect(claudeUserContent("plain", undefined)).toBe("plain")
  expect(claudeUserContent("look", [i])).toEqual([
    { type: "text", text: "look" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from(PNG).toString("base64") } },
  ])
})

test("Codex: a localImage input item per image after the text", () => {
  const i = img(tmp())
  expect(codexTurnInput("look", [i])).toEqual([
    { type: "text", text: "look", text_elements: [] },
    { type: "localImage", path: i.path },
  ])
  expect(codexTurnInput("plain").length).toBe(1)
})

test("native: image file parts with vision, the saved path without", () => {
  const i = img(tmp())
  const input: PromptInput = { text: "look", from: "user", images: [i] }
  expect(nativeUserMessage(input, true)).toEqual({
    role: "user",
    content: [
      { type: "text", text: "look" },
      { type: "file", data: Buffer.from(PNG).toString("base64"), mediaType: "image/png", filename: "a.png" },
    ],
  })
  expect(nativeUserMessage(input, false)).toEqual({ role: "user", content: `look${imageFallbackText([i])}` })
  expect(nativeUserMessage({ text: "x", from: "lead" }, true)).toEqual({ role: "user", content: "[message from lead]\nx" })
})

// ───────────── end to end: the input router → runtime → the adapter's prompt ─────────────

let daemon: Daemon
const root = tmp("baton-attach-e2e-")

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  writeFileSync(join(root, "shot.png"), PNG)
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, policy: { preset: "strict" } },
  })
})

afterAll(async () => {
  await daemon?.stop()
})

async function sendAndCapture(text: string, images: boolean): Promise<{ prompt: PromptInput; shown: unknown }> {
  const orch = await daemon.runtime.ensureOrchestrator()
  const rt = daemon.runtime.agents.get(orch.info.agentId)!
  await rt.startSettled
  const session = rt.session!
  rt.caps = { ...rt.caps, images }
  const got: PromptInput[] = []
  const orig = session.prompt.bind(session)
  session.prompt = async (p) => {
    got.push(p)
    return orig({ ...p, images: undefined })
  }
  try {
    const r = await handleInput(daemon.runtime, text, {})
    for (let i = 0; i < 100 && !got.length; i++) await Bun.sleep(20)
    const ev = daemon.runtime.store.query({ types: ["input.pending"] }).find((e) => e.type === "input.pending" && e.data.inputId === r.inputIds?.[0])
    for (let i = 0; i < 100 && rt.busy; i++) await Bun.sleep(20)
    return { prompt: got[0]!, shown: ev?.type === "input.pending" ? ev.data : undefined }
  } finally {
    session.prompt = orig
  }
}

test("a message with @shot.png: an image-taking adapter gets the image; the event records name, not bytes", async () => {
  const { prompt, shown } = await sendAndCapture("what is in @shot.png", true)
  expect(prompt.text).toBe("what is in @shot.png")
  expect(prompt.images?.length).toBe(1)
  expect(prompt.images?.[0]?.mediaType).toBe("image/png")
  expect(shown).toMatchObject({ text: "what is in @shot.png", images: [{ name: "shot.png", mediaType: "image/png", size: PNG.length }] })
  expect(JSON.stringify(shown)).not.toContain(Buffer.from(PNG).toString("base64"))
})

test("an adapter without images gets the saved path and a note in the text", async () => {
  const { prompt } = await sendAndCapture("again @shot.png", false)
  expect(prompt.images).toBeUndefined()
  expect(prompt.text).toMatch(/^again @shot\.png\n\n\[image saved at .*\/\.baton\/attachments\/.*\/shot\.png; open it with your file tools\]$/)
})

test("a refused image fails the send with a reason", async () => {
  writeFileSync(join(root, "fake.png"), "nope")
  await expect(handleInput(daemon.runtime, "see @fake.png", {})).rejects.toThrow("not a PNG")
})

test("editedImages: the new text decides; a shortened `[image: name]` it still has keeps its image", () => {
  const root = tmp()
  writeFileSync(join(root, "a.png"), PNG)
  writeFileSync(join(root, "b.png"), JPEG)
  const first = collectImages("look @a.png", root).images
  const edited = editedImages("look @b.png", first, root)
  expect(edited.images.map((i) => i.name)).toEqual(["b.png"])
  const pasted: PromptImage = { ...first[0]!, name: "pasted.png" }
  const kept = editedImages("now [image: pasted.png] and @b.png", [pasted], root)
  expect(kept.images.map((i) => i.name)).toEqual(["pasted.png", "b.png"])
  expect(editedImages("no images now", [pasted], root).images).toEqual([])
})

test("editing a held message re-reads its images (runtime.editInput)", async () => {
  writeFileSync(join(root, "a.png"), PNG)
  writeFileSync(join(root, "b.png"), JPEG)
  const orch = await daemon.runtime.ensureOrchestrator()
  const rt = daemon.runtime.agents.get(orch.info.agentId)!
  const held = { inputId: "in_edit_test", text: "look @a.png", mode: "queue" as const, handed: false, images: collectImages("look @a.png", root).images }
  rt.inputs.push(held)
  try {
    daemon.runtime.editInput("in_edit_test", "look @b.png instead")
    expect(held.text).toBe("look @b.png instead")
    expect(held.images?.map((i) => [i.name, i.mediaType])).toEqual([["b.png", "image/jpeg"]])
    daemon.runtime.editInput("in_edit_test", "never mind the pictures")
    expect(held.images).toBeUndefined()
  } finally {
    rt.inputs.splice(rt.inputs.indexOf(held), 1)
  }
})

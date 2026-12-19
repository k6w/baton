/**
 * Prompt images for the native agent: a model with vision gets them as image file parts of the user
 * message; any other gets the saved paths in the text (it can open them with its tools).
 */
import { imageBase64, imageFallbackText, type PromptInput } from "@batonsh/protocol"
import type { ModelMessage } from "ai"

export function nativeUserMessage(input: PromptInput, vision: boolean): ModelMessage {
  const from = input.from && input.from !== "user" ? `[message from ${input.from}]\n` : ""
  const text = from + input.text
  const images = input.images ?? []
  if (!images.length) return { role: "user", content: text }
  if (!vision) return { role: "user", content: text + imageFallbackText(images) }
  return {
    role: "user",
    content: [{ type: "text", text }, ...images.map((i) => ({ type: "file" as const, data: imageBase64(i), mediaType: i.mediaType, filename: i.name }))],
  }
}

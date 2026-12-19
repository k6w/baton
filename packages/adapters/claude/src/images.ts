/**
 * Prompt images for Claude: the user message's content becomes text + base64 image blocks
 * (the Messages API's `image` content block, which the SDK's streaming input passes through).
 */
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { imageBase64, type PromptImage } from "@batonsh/protocol"

type Content = SDKUserMessage["message"]["content"]

/** The user message content for `text` with `images` (plain text when there are none). */
export function claudeUserContent(text: string, images: readonly PromptImage[] | undefined): Content {
  if (!images?.length) return text
  return [
    { type: "text", text },
    ...images.map((img) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: img.mediaType, data: imageBase64(img) },
    })),
  ]
}

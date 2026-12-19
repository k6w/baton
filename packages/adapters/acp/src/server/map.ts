/**
 * Baton → ACP mapping for the server side (`baton acp`): BEP events become `session/update`
 * payloads an editor shows. Pure helpers, no I/O.
 */
import type * as acp from "@agentclientprotocol/sdk"
import type { PermissionOption, TaskView, ToolContent, ToolKind } from "@batonsh/protocol"

/** ACP has every BEP tool kind except `delegate` (spawning / messaging another agent). */
export function acpKind(kind: ToolKind | undefined): acp.ToolKind {
  return !kind || kind === "delegate" ? "other" : kind
}

/** A tool call id unique across agents (every agent numbers its own calls). */
export function acpToolId(agentId: string, toolCallId: string): string {
  return `${agentId}/${toolCallId}`
}

export function acpToolContent(content: readonly ToolContent[] | undefined): acp.ToolCallContent[] | undefined {
  if (!content?.length) return undefined
  const out: acp.ToolCallContent[] = []
  for (const c of content) {
    if (c.type === "text") out.push({ type: "content", content: { type: "text", text: c.text } })
    else if (c.type === "diff") out.push({ type: "diff", path: c.path, oldText: c.oldText ?? null, newText: c.newText ?? "" })
    // Baton's terminals live in the agents' processes, not the editor's: send their output as text
    else
      out.push({
        type: "content",
        content: {
          type: "text",
          text: `${c.command ? `$ ${c.command}\n` : ""}${c.output}${c.exitCode != null && c.exitCode !== 0 ? `\n(exit ${c.exitCode})` : ""}`,
        },
      })
  }
  return out
}

/** The ACP plan: the team's task plan when the lead made one, else the lead's own todo list. */
export function acpPlan(
  tasks: readonly TaskView[],
  leadTodos: readonly { content: string; status: "pending" | "in_progress" | "completed"; priority?: "high" | "medium" | "low" }[] | undefined,
  ownerName: (id: string) => string | undefined,
): acp.PlanEntry[] {
  if (tasks.length)
    return tasks.map((t) => {
      const owner = t.owner ? ownerName(t.owner) : undefined
      const failed = t.state === "failed" || t.state === "canceled" || t.state === "rejected"
      return {
        content: `${t.title}${owner ? ` (${owner})` : ""}${failed ? ` — ${t.state}` : ""}`,
        priority: "medium",
        status: t.state === "submitted" ? "pending" : t.state === "completed" || failed ? "completed" : "in_progress",
      }
    })
  return (leadTodos ?? []).map((e) => ({ content: e.content, priority: e.priority ?? "medium", status: e.status }))
}

/** Permission options as ACP has them (the same kinds; an empty list gets allow / reject). */
export function acpPermissionOptions(options: readonly PermissionOption[]): acp.PermissionOption[] {
  if (options.length) return options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }))
  return [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ]
}

/** Saves an image block's bytes where Baton can attach them; returns the file's absolute path. */
export type SaveImage = (data: string, mimeType: string, n: number) => string | undefined

/**
 * A prompt's content blocks as the text Baton's lead gets (files and resources by reference or
 * inline). Images become `[image: /abs/path]` — saved by `saveImage` when they come as data — which
 * the daemon attaches to the prompt like a pasted image. Audio has no way in (see `hasAudio`).
 */
export function promptText(blocks: readonly acp.ContentBlock[], saveImage?: SaveImage): string {
  const parts: string[] = []
  let n = 0
  for (const b of blocks) {
    if (b.type === "text") parts.push(b.text)
    else if (b.type === "resource_link") parts.push(`@${uriPath(b.uri)}`)
    else if (b.type === "resource") {
      const r = b.resource as { uri: string; text?: string; mimeType?: string | null }
      if (typeof r.text === "string") parts.push(`\n${uriPath(r.uri)}:\n\`\`\`\n${r.text}\n\`\`\`\n`)
      else parts.push(`@${uriPath(r.uri)}`)
    } else if (b.type === "image") {
      const path = b.data ? saveImage?.(b.data, b.mimeType, ++n) : b.uri?.startsWith("file://") ? uriPath(b.uri) : undefined
      if (path) parts.push(`[image: ${path}]`)
    }
  }
  return parts.join(" ").trim()
}

/** The prompt has audio (Baton can't pass it on: the client is told so instead of silence). */
export function hasAudio(blocks: readonly acp.ContentBlock[]): boolean {
  return blocks.some((b) => b.type === "audio")
}

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp" }

/** File extension for an image's MIME type ("png" when unknown: the daemon checks the bytes anyway). */
export function imageExt(mimeType: string): string {
  return IMAGE_EXT[mimeType.toLowerCase()] ?? "png"
}

function uriPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri
  try {
    return decodeURIComponent(new URL(uri).pathname)
  } catch {
    return uri.slice("file://".length)
  }
}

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

/** A prompt's content blocks as the text Baton's lead gets (files and resources by reference or inline). */
export function promptText(blocks: readonly acp.ContentBlock[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    if (b.type === "text") parts.push(b.text)
    else if (b.type === "resource_link") parts.push(`@${uriPath(b.uri)}`)
    else if (b.type === "resource") {
      const r = b.resource as { uri: string; text?: string; mimeType?: string | null }
      if (typeof r.text === "string") parts.push(`\n${uriPath(r.uri)}:\n\`\`\`\n${r.text}\n\`\`\`\n`)
      else parts.push(`@${uriPath(r.uri)}`)
    }
    // images and audio: the lead is reached through text (Baton's input line), so they are left out
  }
  return parts.join(" ").trim()
}

function uriPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri
  try {
    return decodeURIComponent(new URL(uri).pathname)
  } catch {
    return uri.slice("file://".length)
  }
}

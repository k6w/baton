/**
 * An agent's transcript as markdown, for a read-only virtual document that is regenerated as
 * events arrive. It is shown as text in an editor (never a webview), so agent output can't run
 * anything; code and tool output go in fences long enough that their content can't close them.
 */
import type { FeedItem, RunState } from "../../kernel/src/projection.ts"

const MAX_OUTPUT_LINES = 40

/** A fence longer than any backtick run inside `text`. */
export function fence(text: string, lang = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const f = "`".repeat(longest + 1)
  return `${f}${lang}\n${text.replace(/\n+$/, "")}\n${f}`
}

const time = (ts: number) => new Date(ts).toISOString().slice(11, 19)

function tail(text: string, n = MAX_OUTPUT_LINES): string {
  const lines = text.replace(/\n+$/, "").split("\n")
  return lines.length > n ? [`… ${lines.length - n} earlier lines`, ...lines.slice(-n)].join("\n") : lines.join("\n")
}

export function renderItem(it: FeedItem): string {
  switch (it.kind) {
    case "message":
      return it.role === "thought"
        ? `> _thinking_ ${time(it.ts)}\n>\n${it.text
            .split("\n")
            .map((l) => `> ${l}`)
            .join("\n")}`
        : `**assistant** · ${time(it.ts)}\n\n${it.text}`
    case "user":
      return `**${it.from ?? "you"}** · ${time(it.ts)}\n\n${it.text}`
    case "tool": {
      const head = `**tool** \`${it.toolKind}\` ${it.title.replace(/\n/g, " ")} — ${it.status}${it.exitCode !== undefined && it.exitCode !== null ? ` (exit ${it.exitCode})` : ""}`
      const parts = [head]
      for (const d of it.diffs) parts.push(`${d.path} +${d.added} −${d.removed}`)
      if (it.output) parts.push(fence(tail(it.output)))
      return parts.join("\n\n")
    }
    case "bus":
      return `**${it.direction === "in" ? `message from ${it.from}` : `message to ${it.to}`}** · ${time(it.ts)}\n\n${it.body}`
    case "permission":
      return `**approval** ${it.title}${it.resolved ? ` — ${it.resolved}` : " — waiting"}`
    case "question": {
      const qs = it.questions.map((q) => `- ${q.question}${it.answers?.[q.question] ? ` → ${it.answers[q.question]}` : ""}`).join("\n")
      return `**question**${it.resolved ? ` (${it.resolved})` : " — waiting"}\n\n${qs}`
    }
    case "error":
      return `**error** ${it.text}`
    case "note":
      return `_${it.text}_`
    case "todo":
      return `**todo**\n\n${it.entries.map((e) => `- [${e.status === "completed" ? "x" : " "}] ${e.content}${e.status === "in_progress" ? " (now)" : ""}`).join("\n")}`
  }
}

export function renderTranscript(run: RunState, agentId: string): string {
  const a = run.agents.get(agentId)
  if (!a) return `# Unknown agent\n\nNo agent ${agentId} in this run.\n`
  const head = [
    `# ${a.name}`,
    `${a.adapter}${a.model ? ` · ${a.model}` : ""} · ${a.status}${a.label ? ` · ${a.label}` : ""} · $${a.usage.costUsd.toFixed(2)}`,
    "_Read-only, updates live._",
  ]
  const items = run.feeds.get(agentId)?.items ?? []
  return `${[...head, ...items.map((it) => `---\n\n${renderItem(it)}`)].join("\n\n")}\n`
}

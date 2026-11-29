/**
 * Remote notifications (webhook / command) fired by the daemon, so you hear about approvals, questions and
 * finished work even when no TUI is attached. Same events and rules as the TUI's notifications.
 *
 * Approvals carry the full command (redacted, clipped to what the provider shows) and where it runs;
 * questions carry their options. When a phone can reach the web view they also get one-tap links
 * (remote-act.ts): signed for that one request, expiring after 15 minutes, single use.
 */
import { noticeFor, projectName, redactSecrets } from "@batonsh/kernel"
import { shellCommand } from "@batonsh/protocol"
import { approvalLinks, questionLinks } from "./remote.ts"
import type { Runtime } from "./runtime.ts"

/**
 * One-tap links. `allow` POSTs straight from a button; `review` (shell commands) opens the confirm page that
 * shows the whole command first, so a command is never allowed blind; `open` opens the web view at the request.
 */
export type NotifyActions = { allow?: string; review?: string; deny: string; open?: string }

export interface NotifyQuestion {
  text: string
  multiSelect: boolean
  /** `url`: a one-tap answer (single question, single choice only). */
  options: { label: string; description?: string; url?: string }[]
  /** Further questions in the same request (answered in the web view). */
  more: number
}

export interface NotifyPayload {
  kind: string
  title: string
  body: string
  project: string
  agent?: string
  ts?: number
  actions?: NotifyActions
  /** The full command being approved (redacted) and where it runs. */
  command?: string
  cwd?: string
  question?: NotifyQuestion
  /** The web view at this request (questions: for several choices or your own answer). */
  open?: string
}

const red = (t: string) => redactSecrets(t).text

/** The payload for one event, or undefined when it doesn't notify. */
export function notifyPayload(rt: Runtime, e: Parameters<Parameters<Runtime["store"]["subscribe"]>[0]>[0]): NotifyPayload | undefined {
  const cfg = rt.config.notify
  const n = noticeFor(e, rt.state)
  if (!n || !cfg.events.includes(n.kind)) return undefined
  const p: NotifyPayload = {
    kind: n.kind,
    // notifications leave the machine (ntfy, Slack, a script): never with a secret an agent printed
    title: red(n.title),
    body: red(n.body),
    project: rt.state.projectName || projectName(rt.projectRoot),
    agent: e.agentId ? rt.state.agents.get(e.agentId)?.name : undefined,
    ts: e.ts,
  }
  if (e.type === "permission.requested") {
    if (e.data.command) p.command = red(e.data.command)
    if (e.data.cwd) p.cwd = red(e.data.cwd)
    const all = e.agentId ? approvalLinks(rt, e.agentId, e.data.requestId) : undefined
    if (all) {
      // a shell command is never allowed straight from a button (ntfy's POST without showing it):
      // Allow goes through the confirm page, which shows the full command first
      const isCommand = e.data.kind === "execute" || e.data.command !== undefined
      p.actions = isCommand ? { review: all.allow, deny: all.deny, open: all.open } : all
      p.open = all.open
    }
  }
  if (e.type === "question.requested" && e.agentId) {
    const q = e.data.questions[0]
    const links = questionLinks(rt, { agentId: e.agentId, requestId: e.data.requestId, questions: e.data.questions, ts: e.ts })
    if (q)
      p.question = {
        text: red(q.question),
        multiSelect: q.multiSelect,
        options: q.options.map((o, i) => ({
          label: red(o.label),
          ...(o.description ? { description: red(o.description) } : {}),
          ...(links?.options[i] ? { url: links.options[i].url } : {}),
        })),
        more: e.data.questions.length - 1,
      }
    if (links) p.open = links.open
  }
  return p
}

export function attachRemoteNotify(rt: Runtime): () => void {
  return rt.store.subscribe((e) => {
    const cfg = rt.config.notify
    if (!cfg.webhook && !cfg.command) return
    const payload = notifyPayload(rt, e)
    if (!payload) return
    if (cfg.webhook)
      void postWebhook(cfg.webhook, cfg.webhook_format, payload).catch((err) =>
        rt.emit({ type: "log", data: { level: "warn", message: `notify webhook: ${err}` } }),
      )
    if (cfg.command) {
      try {
        Bun.spawn(shellCommand(cfg.command), {
          windowsHide: true,
          cwd: rt.projectRoot,
          stdin: new TextEncoder().encode(JSON.stringify({ ...payload, ...(payload.command ? { command: clipText(payload.command, LIMITS.json) } : {}) })),
          stdout: "ignore",
          stderr: "ignore",
          env: { ...process.env, BATON_TITLE: payload.title, BATON_BODY: payload.body, BATON_KIND: payload.kind },
        })
      } catch (err) {
        rt.emit({ type: "log", data: { level: "warn", message: `notify command: ${err}` } })
      }
    }
  })
}

// ───────────────────────────── formatting ─────────────────────────────

/** How much of a command each provider shows (ntfy turns messages over 4 KB into attachments). */
export const LIMITS = {
  ntfy: { lines: 25, chars: 2500 },
  slack: { lines: 60, chars: 6000 },
  json: { lines: 400, chars: 32_000 },
} as const

/** Clip text to whole lines within the limits, ending with "…+N lines" for what was left out. */
export function clipText(text: string, lim: { lines: number; chars: number }): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n")
  const out: string[] = []
  let used = 0
  for (const line of lines) {
    if (out.length >= lim.lines) break
    const room = lim.chars - used
    if (line.length > room) {
      // one long line (a minified one-liner): keep what fits of it
      if (room > 40 || out.length === 0) out.push(`${line.slice(0, Math.max(0, room - 1))}…`)
      break
    }
    out.push(line)
    used += line.length + 1
  }
  const rest = lines.length - out.length
  return rest > 0 ? `${out.join("\n")}\n…+${rest} line${rest === 1 ? "" : "s"}` : out.join("\n")
}

/** The message text for a provider: the notice, then the command and cwd, or the question's options. */
export function notifyText(p: NotifyPayload, format: "ntfy" | "slack" | "json"): string {
  const lim = LIMITS[format]
  const code = (t: string) => (format === "slack" ? `\`\`\`${t.replace(/```/g, "'''")}\`\`\`` : t)
  const parts = [p.body]
  if (p.command) parts.push(code(clipText(p.command, lim)))
  if (p.cwd) parts.push(`in ${p.cwd}`)
  if (p.question) {
    const q = p.question
    const opts = q.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""}`)
    parts.push(clipText(opts.join("\n"), { lines: 12, chars: 1200 }))
    if (q.multiSelect) parts.push("(pick several in the web view)")
    if (q.more > 0) parts.push(`+${q.more} more question${q.more === 1 ? "" : "s"} — open the web view`)
  }
  return parts.join(format === "slack" ? "\n" : "\n\n")
}

export async function postWebhook(url: string, format: "json" | "ntfy" | "slack", p: NotifyPayload): Promise<void> {
  const ntfy = ntfyButtons(p)
  const init: RequestInit =
    format === "ntfy"
      ? {
          method: "POST",
          body: notifyText(p, "ntfy"),
          headers: {
            Title: headerText(`${p.title} · ${p.project}`),
            Tags: p.kind === "approval" ? "warning" : p.kind === "question" ? "question" : p.kind === "error" ? "x" : "white_check_mark",
            ...(p.kind === "approval" || p.kind === "question" ? { Priority: "high" } : {}),
            // tapping the notification opens the web view at the request
            ...(p.open ? { Click: p.open } : {}),
            // ntfy action buttons: "http" POSTs the signed link back to the daemon, "view" opens it
            ...(ntfy ? { Actions: headerText(ntfy) } : {}),
          },
        }
      : format === "slack"
        ? {
            method: "POST",
            body: JSON.stringify({ text: slackText(p) }),
            headers: { "content-type": "application/json" },
          }
        : {
            method: "POST",
            body: JSON.stringify({ ...p, ...(p.command ? { command: clipText(p.command, LIMITS.json) } : {}) }),
            headers: { "content-type": "application/json" },
          }
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

/** ntfy labels are comma / semicolon separated: keep those (and quotes) out of them. */
const ntfyLabel = (t: string) =>
  t
    .replace(/[,;"'\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40) || "Option"

/** ntfy action buttons (at most 3). */
export function ntfyButtons(p: NotifyPayload): string | undefined {
  const b: string[] = []
  const http = (label: string, url: string) => `http, ${ntfyLabel(label)}, ${url}, method=POST, clear=true`
  const view = (label: string, url: string) => `view, ${ntfyLabel(label)}, ${url}`
  const a = p.actions
  if (a) {
    if (a.allow) b.push(http("Allow", a.allow))
    else if (a.review) b.push(view("Review", a.review))
    b.push(http("Deny", a.deny))
    if (a.open) b.push(view("Open", a.open))
  } else if (p.question) {
    const one = p.question.options.filter((o) => o.url)
    // up to three answers as buttons; with fewer, Open takes the last slot (several choices / Other)
    if (one.length > 0 && one.length <= 3) for (const o of one) b.push(http(o.label, o.url as string))
    else if (one.length > 3) for (const o of one.slice(0, 2)) b.push(http(o.label, o.url as string))
    if (b.length < 3 && p.open) b.push(view("Open", p.open))
  }
  return b.length ? b.slice(0, 3).join("; ") : undefined
}

const slackEsc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
function slackText(p: NotifyPayload): string {
  const links: [string, string][] = []
  const a = p.actions
  if (a) {
    // a Slack link opens the confirm page (GET never acts), so Allow is safe to offer for commands too
    if (a.allow ?? a.review) links.push([a.review ? "Review & allow" : "Allow", (a.allow ?? a.review) as string])
    links.push(["Deny", a.deny])
  }
  for (const o of p.question?.options ?? []) if (o.url) links.push([o.label, o.url])
  if (p.open) links.push(["Open", p.open])
  const text = `*${slackEsc(p.title)}* (${slackEsc(p.project)})\n${slackEsc(notifyText(p, "slack"))}`
  return links.length ? `${text}\n${links.map(([l, u]) => `<${u}|${slackEsc(l).replace(/\|/g, "/")}>`).join(" · ")}` : text
}

/** Header values must be ASCII: non-ASCII text goes RFC 2047 encoded (ntfy decodes it). */
export const headerText = (t: string) => (/^[ -~]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t, "utf8").toString("base64")}?=`)

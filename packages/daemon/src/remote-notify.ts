/**
 * Remote notifications (webhook / command) fired by the daemon, so you hear about approvals and
 * finished work even when no TUI is attached. Same events and rules as the TUI's notifications.
 */
import { noticeFor, projectName, redactSecrets } from "@batonsh/kernel"
import { shellCommand } from "@batonsh/protocol"
import { approvalLinks } from "./remote.ts"
import type { Runtime } from "./runtime.ts"

export function attachRemoteNotify(rt: Runtime): () => void {
  return rt.store.subscribe((e) => {
    const cfg = rt.config.notify
    if (!cfg.webhook && !cfg.command) return
    const n = noticeFor(e, rt.state)
    if (!n || !cfg.events.includes(n.kind)) return
    // approvals get one-tap Allow / Deny links when a phone can reach the web view
    const all = n.kind === "approval" && e.type === "permission.requested" && e.agentId ? approvalLinks(rt, e.agentId, e.data.requestId) : undefined
    // a shell command is never allowed straight from a notification (ntfy's buttons POST without showing it):
    // keep Deny, and allowing goes through the web view, which shows the full command first
    const isCommand = e.type === "permission.requested" && (e.data.kind === "execute" || e.data.command !== undefined)
    const links: NotifyActions | undefined = all ? (isCommand ? { deny: all.deny } : all) : undefined
    const payload = {
      ...(links ? { actions: links } : {}),
      kind: n.kind,
      // notifications leave the machine (ntfy, Slack, a script): never with a secret an agent printed
      title: redactSecrets(n.title).text,
      body: redactSecrets(n.body).text,
      project: rt.state.projectName || projectName(rt.projectRoot),
      agent: e.agentId ? rt.state.agents.get(e.agentId)?.name : undefined,
      ts: e.ts,
    }
    if (cfg.webhook)
      void postWebhook(cfg.webhook, cfg.webhook_format, payload).catch((err) =>
        rt.emit({ type: "log", data: { level: "warn", message: `notify webhook: ${err}` } }),
      )
    if (cfg.command) {
      try {
        Bun.spawn(shellCommand(cfg.command), {
          windowsHide: true,
          cwd: rt.projectRoot,
          stdin: new TextEncoder().encode(JSON.stringify(payload)),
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

export type NotifyActions = { allow?: string; deny: string }

export async function postWebhook(
  url: string,
  format: "json" | "ntfy" | "slack",
  p: { title: string; body: string; kind: string; project: string; actions?: NotifyActions },
): Promise<void> {
  const init: RequestInit =
    format === "ntfy"
      ? {
          method: "POST",
          body: p.body,
          headers: {
            Title: headerText(`${p.title} · ${p.project}`),
            Tags: p.kind === "approval" ? "warning" : p.kind === "error" ? "x" : "white_check_mark",
            // ntfy action buttons: tapping one POSTs the signed link back to the daemon
            ...(p.actions ? { Actions: ntfyActions(p.actions) } : {}),
          },
        }
      : format === "slack"
        ? {
            method: "POST",
            body: JSON.stringify({
              text: `*${p.title}* (${p.project})\n${p.body}${p.actions ? `\n${slackActions(p.actions)}` : ""}`,
            }),
            headers: { "content-type": "application/json" },
          }
        : { method: "POST", body: JSON.stringify(p), headers: { "content-type": "application/json" } }
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

const actionList = (a: NotifyActions): [string, string][] => [...(a.allow ? [["Allow", a.allow] as [string, string]] : []), ["Deny", a.deny]]
const ntfyActions = (a: NotifyActions) =>
  actionList(a)
    .map(([label, url]) => `http, ${label}, ${url}, method=POST, clear=true`)
    .join("; ")
const slackActions = (a: NotifyActions) =>
  actionList(a)
    .map(([label, url]) => `<${url}|${label}>`)
    .join(" · ")
/** Header values must be ASCII: non-ASCII text goes RFC 2047 encoded (ntfy decodes it). */
export const headerText = (t: string) => (/^[ -~]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t, "utf8").toString("base64")}?=`)

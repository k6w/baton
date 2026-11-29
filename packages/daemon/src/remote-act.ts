/**
 * One-tap links in notifications: answer an approval (`/act/<agent>/<request>/<allow|deny>`) or a question
 * (`/ans/<agent>/<request>/<option #>`) without a token. Each link is HMAC-signed for that one request and
 * answer, expires (15 minutes), and is single use: once a request is answered (here or anywhere else) every
 * link for it shows "Already answered". GET only shows a confirm page with everything being approved (link
 * previews fetch URLs and must never act); POST acts.
 */
import { createHmac, timingSafeEqual } from "node:crypto"
import { redactSecrets } from "@batonsh/kernel"
import type { PendingApproval, PendingQuestion } from "@batonsh/protocol"
import type { Runtime } from "./runtime.ts"

export const ACT_TTL_MS = 15 * 60_000

export type LinkKind = "act" | "ans"

/** The signature of one link: bound to the kind, agent, request, answer and expiry. */
export function signLink(secret: string, kind: LinkKind, agentId: string, requestId: string, choice: string, exp: number): string {
  return createHmac("sha256", secret).update(`${kind}|${agentId}|${requestId}|${choice}|${exp}`).digest("base64url").slice(0, 32)
}

export function mintLink(base: string, secret: string, kind: LinkKind, agentId: string, requestId: string, choice: string, now = Date.now()): string {
  const exp = now + ACT_TTL_MS
  return `${base}/${kind}/${agentId}/${requestId}/${choice}?exp=${exp}&sig=${signLink(secret, kind, agentId, requestId, choice, exp)}`
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export type LinkCheck = "ok" | "bad" | "expired"

export function checkLink(
  secret: string,
  kind: LinkKind,
  agentId: string,
  requestId: string,
  choice: string,
  exp: string | null,
  sig: string | null,
  now = Date.now(),
): LinkCheck {
  const e = Number(exp)
  if (!exp || !Number.isSafeInteger(e)) return "bad"
  if (!same(sig ?? "", signLink(secret, kind, agentId, requestId, choice, e))) return "bad"
  // a link can't be minted for longer than the TTL: a far-future exp means a forged or tampered one
  if (e - now > ACT_TTL_MS + 60_000) return "bad"
  return now > e ? "expired" : "ok"
}

/** Requests answered through a link, so a second tap (or a replay) can't act again. */
export class UsedLinks {
  private used = new Map<string, number>()
  constructor(private readonly now: () => number = Date.now) {}
  /** Claim `requestId`; false when it was already used. Kept for the TTL (links are dead after that anyway). */
  take(requestId: string): boolean {
    const t = this.now()
    for (const [k, until] of this.used) if (until <= t) this.used.delete(k)
    if (this.used.has(requestId)) return false
    this.used.set(requestId, t + ACT_TTL_MS + 60_000)
    return true
  }
  release(requestId: string): void {
    this.used.delete(requestId)
  }
}

// ───────────────────────────── pages ─────────────────────────────

export const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c)
const r = (t: string) => redactSecrets(t).text

const CSS =
  "body{font:17px/1.45 system-ui,sans-serif;margin:0;padding:1.2em;background:#0b0b0c;color:#eee;max-width:42em}" +
  "h1{font-size:1.15em;margin:.2em 0 .6em}dl{display:grid;grid-template-columns:auto 1fr;gap:.3em .9em;margin:0 0 1em}" +
  "dt{opacity:.6}dd{margin:0;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#1b1b1e;" +
  "border:1px solid #333;border-radius:8px;padding:.7em;font:14px/1.4 ui-monospace,Menlo,Consolas,monospace;max-height:60vh;overflow:auto}" +
  "button{font:inherit;font-weight:600;width:100%;padding:.9em;border-radius:10px;border:0;margin-top:.6em}" +
  ".allow{background:#ff7b3a;color:#1b0b02}.deny{background:#333;color:#eee}.note{opacity:.6;font-size:.85em}" +
  "ul{padding-left:1.2em}li.on{font-weight:700}a{color:#ff9b68}"

export function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="dark"><title>${esc(title)}</title><style>${CSS}</style><body>${body}</body></html>`
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  })
}

const left = (exp: number, now: number) => {
  const m = Math.max(0, Math.round((exp - now) / 60_000))
  return m <= 1 ? "under a minute" : `${m} minutes`
}

/** The confirm page for an approval link: who asks, why, the whole command and where it runs. */
export function approvalConfirmHtml(p: PendingApproval, o: { agent: string; project: string; decision: "allow" | "deny"; exp: number; now?: number }): string {
  const rows: [string, string][] = [
    ["Agent", o.agent],
    ["Project", o.project],
    ...(p.kind ? [["Kind", p.kind] as [string, string]] : []),
    ...(p.cwd ? [["In", r(p.cwd)] as [string, string]] : []),
  ]
  const lines = p.command ? p.command.split("\n").length : 0
  return (
    `<h1>${esc(o.agent)} asks to ${p.command ? "run a command" : "go ahead"}</h1>` +
    `<p>${esc(r(p.title))}</p>` +
    (p.detail && p.detail !== p.command ? `<p class="note">${esc(r(p.detail))}</p>` : "") +
    `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` +
    (p.command ? `<p class="note">Full command${lines > 1 ? ` (${lines} lines)` : ""}:</p><pre>${esc(r(p.command))}</pre>` : "") +
    `<form method="post"><button class="${o.decision}">${o.decision === "allow" ? "Allow" : "Deny"}</button></form>` +
    `<p class="note">This link works once and expires in ${left(o.exp, o.now ?? Date.now())}.</p>`
  )
}

/** The confirm page for a question link: the question, every option, the one this link picks. */
export function questionConfirmHtml(q: PendingQuestion, idx: number, o: { agent: string; project: string; exp: number; now?: number }): string {
  const qq = q.questions[0]
  const opt = qq?.options[idx]
  if (!qq || !opt) return "<h1>This option no longer exists</h1>"
  return (
    `<h1>${esc(o.agent)} asks</h1><p>${esc(r(qq.question))}</p>` +
    `<ul>${qq.options.map((x, i) => `<li${i === idx ? ' class="on"' : ""}>${esc(r(x.label))}${x.description ? ` <span class="note">— ${esc(r(x.description))}</span>` : ""}</li>`).join("")}</ul>` +
    `<dl><dt>Project</dt><dd>${esc(o.project)}</dd></dl>` +
    `<form method="post"><button class="allow">Answer: ${esc(r(opt.label))}</button></form>` +
    `<p class="note">This link works once and expires in ${left(o.exp, o.now ?? Date.now())}. For several choices or your own answer, <a href="/#/inbox/${esc(q.requestId)}">open the web view</a>.</p>`
  )
}

const ANSWERED = () =>
  page("Already answered", '<h1>Already answered</h1><p>This request was answered already (here or elsewhere).</p><p><a href="/">Open the web view</a></p>')

// ───────────────────────────── routes ─────────────────────────────

const usedByProject = new Map<string, UsedLinks>()
const usedFor = (root: string) => {
  const u = usedByProject.get(root) ?? new UsedLinks()
  usedByProject.set(root, u)
  return u
}

/** Handle `/act/…` and `/ans/…`; undefined for any other path. */
export async function handleLink(
  rt: Runtime,
  req: Request,
  url: URL,
  secret: string,
  respond: (agentId: string, requestId: string, decision: "allow" | "deny") => Promise<boolean>,
  project: string,
): Promise<Response | undefined> {
  const m = /^\/(act|ans)\/([\w-]+)\/([\w-]+)\/(allow|deny|\d{1,2})$/.exec(url.pathname)
  if (!m) return undefined
  const [, kind, agentId, requestId, choice] = m as unknown as [string, LinkKind, string, string, string]
  if ((kind === "act") !== (choice === "allow" || choice === "deny")) return new Response("not found", { status: 404 })
  const exp = url.searchParams.get("exp")
  const check = checkLink(secret, kind, agentId, requestId, choice, exp, url.searchParams.get("sig"))
  if (check === "bad") return new Response("bad signature", { status: 403 })
  const used = usedFor(rt.projectRoot)
  const approval = kind === "act" ? rt.state.approvals.get(requestId) : undefined
  const question = kind === "ans" ? rt.state.questions.get(requestId) : undefined
  const pending = approval ?? question
  if (!pending || pending.agentId !== agentId) return ANSWERED()
  if (check === "expired")
    return page(
      "Link expired",
      '<h1>This link expired</h1><p>One-tap links work for 15 minutes. The request is still waiting: <a href="/">open the web view</a> to answer it.</p>',
      410,
    )
  const agent = rt.state.agents.get(agentId)?.name ?? "agent"
  if (req.method === "GET") {
    const opts = { agent, project, exp: Number(exp) }
    return page(
      "Confirm",
      approval
        ? approvalConfirmHtml(approval, { ...opts, decision: choice as "allow" | "deny" })
        : questionConfirmHtml(question as PendingQuestion, Number(choice), opts),
    )
  }
  if (req.method !== "POST") return new Response(null, { status: 405 })
  if (!used.take(requestId)) return ANSWERED()
  try {
    if (approval) {
      if (!(await respond(agentId, requestId, choice as "allow" | "deny"))) return ANSWERED()
      return page("Done", `<h1>${choice === "allow" ? "Allowed" : "Denied"} ✓</h1><p>${esc(agent)}: ${esc(r(approval.title))}</p>`)
    }
    const q = (question as PendingQuestion).questions[0]
    const opt = q?.options[Number(choice)]
    if (!q || !opt) {
      used.release(requestId)
      return new Response("no such option", { status: 404 })
    }
    await rt.answerQuestion(agentId, requestId, { [q.question]: opt.label })
    return page("Done", `<h1>Answered ✓</h1><p>${esc(r(q.question))}</p><p><b>${esc(r(opt.label))}</b></p>`)
  } catch {
    return ANSWERED()
  }
}

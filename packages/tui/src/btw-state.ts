/**
 * `/btw` side threads as the TUI sees them: built from the daemon's btw.* events (which are never
 * part of any agent's feed). One store per UI; the panel (components/Btw.tsx) renders it.
 */
import type { BatonEvent } from "@batonsh/protocol"
import { type Accessor, createSignal } from "solid-js"

export interface BtwItem {
  btwId: string
  question: string
  answer: string
  done: boolean
  error?: string
  path: "fork" | "digest"
  costUsd?: number
}

export interface BtwThread {
  threadId: string
  agentId: string
  agent: string
  items: BtwItem[]
  closed: boolean
}

export class BtwStore {
  readonly threads = new Map<string, BtwThread>()
  /** The thread the panel shows (the latest one asked). */
  current: string | undefined
  readonly version: Accessor<number>
  private bump: () => void

  constructor() {
    const [v, setV] = createSignal(0)
    this.version = v
    this.bump = () => setV((n) => n + 1)
  }

  /** Apply one event; true when a new side question was asked (the panel opens). */
  apply(e: BatonEvent): boolean {
    switch (e.type) {
      case "btw.asked": {
        let t = this.threads.get(e.data.threadId)
        if (!t) {
          t = { threadId: e.data.threadId, agentId: e.data.agentId, agent: e.data.agent, items: [], closed: false }
          this.threads.set(t.threadId, t)
        }
        if (!t.items.some((i) => i.btwId === e.data.btwId))
          t.items.push({ btwId: e.data.btwId, question: e.data.question, answer: "", done: false, path: e.data.path })
        this.current = t.threadId
        this.bump()
        return true
      }
      case "btw.delta": {
        const it = this.item(e.data.threadId, e.data.btwId)
        if (!it || it.done) return false
        it.answer += e.data.text
        this.bump()
        return false
      }
      case "btw.answered": {
        const it = this.item(e.data.threadId, e.data.btwId)
        if (!it) return false
        it.done = true
        if (e.data.text) it.answer = e.data.text
        if (e.data.error) it.error = e.data.error
        if (e.data.path) it.path = e.data.path
        if (e.data.costUsd) it.costUsd = e.data.costUsd
        this.bump()
        return false
      }
      case "btw.closed": {
        const t = this.threads.get(e.data.threadId)
        if (t) t.closed = true
        this.bump()
        return false
      }
      default:
        return false
    }
  }

  thread(id = this.current): BtwThread | undefined {
    return id ? this.threads.get(id) : undefined
  }

  private item(threadId: string, btwId: string): BtwItem | undefined {
    return this.threads.get(threadId)?.items.find((i) => i.btwId === btwId)
  }
}

const stores = new WeakMap<object, BtwStore>()
/** The UI's side-thread store (created on first use). */
export function btwStore(ui: object): BtwStore {
  let s = stores.get(ui)
  if (!s) {
    s = new BtwStore()
    stores.set(ui, s)
  }
  return s
}

/**
 * Feed a live event to the UI's side threads; true when it was a btw.* event (it goes nowhere else).
 * A question you asked opens the panel (when nothing else is open).
 */
export function onBtwEvent(ui: { me?: string; overlay(): unknown; setOverlay(o: "btw"): void }, e: BatonEvent): boolean {
  if (!e.type.startsWith("btw.")) return false
  const mine = e.type !== "btw.asked" || !e.data.author || e.data.author === ui.me
  if (btwStore(ui).apply(e) && mine && ui.overlay() === null) ui.setOverlay("btw")
  return true
}

/** The panel as markdown: each question, then its answer (streaming ones end with a cursor). */
export function btwMarkdown(t: BtwThread): string {
  return t.items
    .map((i) => {
      const status = i.error ? `\n\n_(${i.error === "closed" ? "stopped" : `failed: ${i.error}`})_` : i.done ? "" : " ▍"
      return `**› ${i.question}**\n\n${i.answer || (i.done ? "" : "…")}${status}`
    })
    .join("\n\n---\n\n")
}

/** "side answer from w's context" / "… from a summary of w's work". */
export function btwLabel(t: BtwThread): string {
  const last = t.items.at(-1)
  return last?.path === "digest" ? `side answer from a summary of ${t.agent}'s work (not its full context)` : `side answer from ${t.agent}'s context`
}

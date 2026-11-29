/**
 * Demo director: when the orchestrator is the mock adapter, turn each user request into a
 * convincing multi-agent run (spawn workers, dispatch, cross-agent chatter) with no real
 * agents and no tokens. Powers `baton demo` and the TUI screenshots/tests.
 */
import { join } from "node:path"
import type { Runtime } from "./runtime.ts"

const LABELS = ["find typo", "verify fix", "typo tests", "changelog", "benchmark", "persona", "voice", "memory", "humor", "deploy"]
const CHATTER = [
  "tailwind landed · re-snap",
  "38 snaps drifted 1px",
  "need tokens as configmap",
  "#3b82f6 used 824×",
  "rebased on main, no conflicts",
  "tests green on my side",
  "can you take the CSS? I'm on the API",
  "found it: README.md:14",
]
const REVIEWS = [
  "LGTM: the guard rejects //evil.com and the test covers it",
  "approved; nice catch on the protocol-relative URL",
  "looks right, tests pass on my side",
]

/**
 * `showcase` (set by `baton demo`, off for tests): named todos, context gauges and code blocks on the
 * cards, only the first worker asks on "ask me", and each finished worker goes through review and merge.
 */
export function attachDemoDirector(rt: Runtime, opts: { workers?: number; speed?: number; showcase?: boolean } = {}): () => void {
  const showcase = !!opts.showcase
  const speed = opts.speed ?? 1
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t)
      fn()
    }, ms * speed)
    timers.add(t)
  }
  const nextName = (vendor: string) => {
    let k = 1
    while (rt.findAgent(`${vendor}-${k}`)) k++
    return `${vendor}-${k}`
  }
  const unsubscribe = rt.store.subscribe((e) => {
    if (e.type !== "turn.started" || !e.agentId) return
    const orch = rt.orchestrator()
    if (!orch || orch.info.agentId !== e.agentId || orch.info.adapter !== "mock") return
    const prompt = e.data.prompt ?? ""
    if (prompt.startsWith("[baton]")) return // results coming back, not a new request
    const m = /(\d+)\s*(?:agents?|workers?|x|×)/i.exec(prompt)
    const n = Math.min(10, Math.max(1, m ? Number(m[1]) : (opts.workers ?? 5)))
    // a mixed team by default (what Baton is for); "claude" / "codex" in the prompt pins one vendor
    const adapterPersona = /\bclaude\b/i.test(prompt) ? "claude" : /\bcodex\b/i.test(prompt) ? "codex" : "mixed"
    const TEAM = ["claude", "codex", "gemini", "opencode"] as const
    rt.emit({ type: "orch.note", data: { text: `Dispatching to ${n} agents in parallel.` } }, orch.info.agentId)
    void (async () => {
      const spawned: string[] = []
      // one question is enough for a demo: only the first worker sees "ask me"
      const quiet = !showcase ? prompt : prompt.replace(/[\s,]*\bask me\b[,.]?/gi, "").trim() || prompt
      for (let i = 0; i < n; i++) {
        const vendor: string = adapterPersona === "mixed" ? (TEAM[i % TEAM.length] ?? "claude") : adapterPersona
        // the mock speaks claude or codex dialect; others use the generic one
        const persona = vendor === "claude" || vendor === "codex" ? vendor : "generic"
        try {
          const info = await rt.spawn({
            adapter: "mock",
            name: nextName(vendor),
            label: LABELS[i % LABELS.length],
            parentId: orch.info.agentId,
            approval: i === 1 ? "ask" : "auto",
            options: { persona, speed, seed: i * 7919 + 1, ...(showcase ? { showcase: true } : {}) },
          })
          spawned.push(info.agentId)
          const branch = `baton/${info.name}`
          if (showcase)
            rt.emit(
              { type: "workspace.created", data: { path: join(rt.projectRoot, ".baton", "worktrees", info.name), branch, mode: "worktree" } },
              info.agentId,
            )
          await rt.promptAgent(info.agentId, `${LABELS[i % LABELS.length]}: ${i === 0 ? prompt : quiet}`, { from: orch.info.agentId })
        } catch {}
      }
      const chat = () => {
        if (spawned.length < 2) return
        const live = spawned.filter((id) => rt.agents.get(id)?.busy)
        if (live.length >= 2) {
          const a = live[Math.floor(Math.random() * live.length)] as string
          let b = live[Math.floor(Math.random() * live.length)] as string
          if (a === b) b = live[(live.indexOf(a) + 1) % live.length] as string
          try {
            rt.send({ from: a, to: b, body: CHATTER[Math.floor(Math.random() * CHATTER.length)] as string, kind: "chat", delivery: "steer" })
          } catch {}
        }
        if (spawned.some((id) => rt.agents.get(id)?.busy)) later(2500 + Math.random() * 3000, chat)
      }
      later(2000, chat)
    })()
  })
  // simulated worktrees: a worker's edits add up on its card; once it finishes, its change is
  // reviewed by a teammate and goes through the merge queue
  const changes = new Map<string, Map<string, { path: string; added: number; removed: number }>>()
  const finished: string[] = []
  const totals = (files: { added: number; removed: number }[]) => ({
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
  })
  const unsubscribeWork = rt.store.subscribe((e) => {
    if (!showcase || !e.agentId) return
    const a = rt.agents.get(e.agentId)
    if (a?.info.adapter !== "mock" || !a.info.parentId) return
    if (e.type === "tool.update") {
      const diffs = (e.data.content ?? []).flatMap((c) => (c.type === "diff" ? [c] : []))
      if (!diffs.length) return
      const mine = changes.get(e.agentId) ?? new Map()
      changes.set(e.agentId, mine)
      for (const d of diffs) {
        const f = mine.get(d.path) ?? { path: d.path, added: 0, removed: 0 }
        mine.set(d.path, { path: d.path, added: f.added + (d.added ?? 0), removed: f.removed + (d.removed ?? 0) })
      }
      const files = [...mine.values()]
      rt.emit({ type: "workspace.changed", data: { files, ...totals(files) } }, e.agentId)
      return
    }
    if (e.type !== "turn.completed" || e.data.stopReason !== "end_turn" || finished.includes(e.agentId)) return
    const author = e.agentId
    const k = finished.push(author) - 1
    const files = [...(changes.get(author)?.values() ?? [])]
    if (!files.length) return
    const others = [...rt.agents.values()].filter((x) => x.info.agentId !== author && x.info.parentId && x.info.adapter === "mock")
    const reviewer = others[k % Math.max(1, others.length)]?.info.agentId
    if (!reviewer) return
    const reviewId = `rv_demo_${k}`
    const { added, removed } = totals(files)
    later(700, () => rt.emit({ type: "review.requested", data: { reviewId, author, reviewer } }, author))
    later(3200, () => {
      rt.emit({ type: "review.verdict", data: { reviewId, author, reviewer, verdict: "approve", notes: REVIEWS[k % REVIEWS.length] as string } }, author)
      rt.emit({ type: "workspace.merge", data: { status: "queued" } }, author)
    })
    later(4200, () => rt.emit({ type: "workspace.merge", data: { status: "verifying" } }, author))
    later(5600, () => {
      const commit = (0x1f3a5c7 + k * 0x9e3779).toString(16).slice(0, 7)
      rt.emit({ type: "workspace.merge", data: { status: "merged", commit, files: files.map((f) => f.path), added, removed } }, author)
      rt.emit({ type: "workspace.changed", data: { files: [], added: 0, removed: 0 } }, author)
    })
  })
  return () => {
    unsubscribe()
    unsubscribeWork()
    for (const t of timers) clearTimeout(t)
  }
}

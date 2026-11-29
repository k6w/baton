/**
 * The shareable HTML run report (`baton export <run> --format html`): one self-contained page,
 * no scripts, no external assets, light and dark. Sections:
 *   summary (stats + what happened) · timeline (a lane per agent: turns, merges, reviews,
 *   approvals waited on, errors) · agents (role, model, cost, turns, changes, final result) ·
 *   costs · changes (files per agent, merged or not) · results & reviews · full transcript.
 * Secrets are redacted by the caller (run.export) unless asked not to; the footer says which.
 */
import { digest, type FeedItem, formatCost, formatDuration, RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { mdToHtml } from "./md-html.ts"

const BRAND: Record<string, string> = {
  claude: "#d97757",
  codex: "#9aa3b2",
  opencode: "#f5a623",
  gemini: "#4f8ef7",
  cursor: "#a78bfa",
  copilot: "#6cc644",
  goose: "#ff6f61",
  qwen: "#7c5cff",
  amp: "#f59e0b",
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c)

export interface ReportMeta {
  runId: string
  title: string
  projectName?: string
  startedAt?: number
  endedAt?: number
  merged?: number
  /** The text will be redacted (shown in the footer). */
  redacted?: boolean
}

export interface TurnSpan {
  start: number
  end?: number
  outcome: "ok" | "failed" | "interrupted" | "open"
}

export interface Marker {
  ts: number
  kind: "merge" | "merge-failed" | "review" | "error" | "approval" | "result" | "result-failed"
  title: string
  /** approvals: how long it waited. */
  until?: number
}

export interface AgentReport {
  id: string
  name: string
  adapter: string
  model?: string
  role?: string
  label?: string
  lead: boolean
  spawnedAt: number
  exitedAt?: number
  exitReason?: string
  costUsd: number
  input: number
  output: number
  toolCalls: number
  turns: TurnSpan[]
  markers: Marker[]
  files: { path: string; added: number; removed: number }[]
  added: number
  removed: number
  mergedFiles: string[]
  /** Its last result (to whoever dispatched it), else its last message. */
  final?: { text: string; outcome?: "ok" | "failed" | "interrupted"; ts: number }
}

export interface ReportModel {
  start: number
  end: number
  agents: AgentReport[]
  results: { from: string; to: string; outcome: "ok" | "failed" | "interrupted"; body: string; ts: number }[]
  reviews: { author: string; reviewer: string; verdict: string; notes: string; ts: number }[]
  totals: { costUsd: number; toolCalls: number; added: number; removed: number; turns: number; failedTurns: number }
  headline: string
}

function fold(events: readonly BatonEvent[]): RunState {
  const st = new RunState()
  st.trimExited = false
  for (const e of events) st.apply(e)
  return st
}

/** Everything the report shows, from a run's events (pure). */
export function reportModel(events: readonly BatonEvent[], st: RunState = fold(events)): ReportModel {
  const start = events[0]?.ts ?? 0
  const end = Math.max(start + 1, events.at(-1)?.ts ?? start)
  const byId = new Map<string, AgentReport>()
  const nameOf = (ref?: string) => (ref ? (byId.get(ref)?.name ?? st.findAgent(ref)?.name ?? ref) : "baton")
  const openApprovals = new Map<string, { agentId: string; ts: number; title: string }>()
  const lastMessage = new Map<string, { text: string; ts: number }>()
  const results: ReportModel["results"] = []
  const reviews: ReportModel["reviews"] = []
  for (const e of events) {
    const a = e.agentId ? byId.get(e.agentId) : undefined
    switch (e.type) {
      case "agent.spawned":
        byId.set(e.data.agentId, {
          id: e.data.agentId,
          name: e.data.name,
          adapter: e.data.adapter,
          ...(e.data.model ? { model: e.data.model } : {}),
          ...(e.data.role ? { role: e.data.role } : {}),
          ...(e.data.label ? { label: e.data.label } : {}),
          lead: !!e.data.isOrchestrator,
          spawnedAt: e.ts,
          costUsd: 0,
          input: 0,
          output: 0,
          toolCalls: 0,
          turns: [],
          markers: [],
          files: [],
          added: 0,
          removed: 0,
          mergedFiles: [],
        })
        break
      case "agent.updated":
        if (a) {
          if (e.data.model) a.model = e.data.model
          if (e.data.name) a.name = e.data.name
          if (e.data.label) a.label = e.data.label
        }
        break
      case "turn.started":
        if (a) {
          const open = a.turns.at(-1)
          if (open && open.outcome === "open") open.end = e.ts
          a.turns.push({ start: e.ts, outcome: "open" })
        }
        break
      case "turn.completed":
      case "turn.interrupted": {
        const t = a?.turns.at(-1)
        if (t && t.outcome === "open") {
          t.end = e.ts
          t.outcome = e.type === "turn.interrupted" ? "interrupted" : e.data.stopReason === "error" ? "failed" : "ok"
        }
        break
      }
      case "message.completed":
        if (a && e.data.role === "assistant" && e.data.text.trim()) lastMessage.set(a.id, { text: e.data.text.trim(), ts: e.ts })
        break
      case "agent.exited":
        if (a) {
          a.exitedAt = e.ts
          a.exitReason = e.data.reason ?? (e.data.code ? `exit code ${e.data.code}` : undefined)
          const t = a.turns.at(-1)
          if (t && t.outcome === "open") {
            t.end = e.ts
            t.outcome = "interrupted"
          }
        }
        break
      case "workspace.changed":
        if (a) {
          a.files = e.data.files.map((f) => ({ ...f }))
          a.added = e.data.added
          a.removed = e.data.removed
        }
        break
      case "workspace.merge":
        if (a && (e.data.status === "merged" || e.data.status === "failed" || e.data.status === "conflict")) {
          const files = e.data.files ?? []
          if (e.data.status === "merged") for (const f of files) if (!a.mergedFiles.includes(f)) a.mergedFiles.push(f)
          a.markers.push({
            ts: e.ts,
            kind: e.data.status === "merged" ? "merge" : "merge-failed",
            title: `merge ${e.data.status}${files.length ? `: ${files.slice(0, 6).join(", ")}${files.length > 6 ? ", …" : ""}` : ""}${e.data.detail ? ` — ${e.data.detail.split("\n")[0]}` : ""}`,
          })
        }
        break
      case "review.verdict": {
        reviews.push({ author: nameOf(e.data.author), reviewer: nameOf(e.data.reviewer), verdict: e.data.verdict, notes: e.data.notes, ts: e.ts })
        byId.get(e.data.author)?.markers.push({
          ts: e.ts,
          kind: "review",
          title: `review by ${nameOf(e.data.reviewer)}: ${e.data.verdict === "approve" ? "approved" : "changes requested"}`,
        })
        break
      }
      case "permission.requested":
        if (e.agentId) openApprovals.set(e.data.requestId, { agentId: e.agentId, ts: e.ts, title: e.data.title })
        break
      case "permission.resolved": {
        const p = openApprovals.get(e.data.requestId)
        openApprovals.delete(e.data.requestId)
        if (p && e.ts - p.ts >= 1000)
          byId.get(p.agentId)?.markers.push({
            ts: p.ts,
            until: e.ts,
            kind: "approval",
            title: `waited ${formatDuration(e.ts - p.ts)} for approval: ${p.title} (${e.data.kind?.startsWith("allow") ? "allowed" : e.data.kind ? "denied" : "no answer"})`,
          })
        break
      }
      case "error":
        if (a) a.markers.push({ ts: e.ts, kind: "error", title: e.data.message.split("\n")[0]?.slice(0, 160) ?? "error" })
        break
      case "bus.message": {
        if (e.data.kind !== "result") break
        const m = /^result (ok|failed|interrupted)/.exec(e.data.body)
        if (!m) break
        const outcome = m[1] as "ok" | "failed" | "interrupted"
        const from = byId.get(e.data.from)
        results.push({ from: nameOf(e.data.from), to: nameOf(e.data.to), outcome, body: e.data.body, ts: e.ts })
        if (from) {
          from.final = { text: e.data.body.replace(/^result \w+(?: \([^)]*\))?\n?/, "").trim(), outcome, ts: e.ts }
          from.markers.push({ ts: e.ts, kind: outcome === "ok" ? "result" : "result-failed", title: `result ${outcome}` })
        }
        break
      }
    }
  }
  for (const [id, a] of byId) {
    const v = st.agents.get(id)
    if (v) {
      a.costUsd = v.usage.costUsd
      a.input = v.usage.input
      a.output = v.usage.output
      a.toolCalls = v.toolCalls
      if (!a.files.length && (v.diff.added || v.diff.removed)) {
        a.added = v.diff.added
        a.removed = v.diff.removed
      }
    }
    for (const t of a.turns) if (t.outcome === "open") t.end = a.exitedAt ?? end
    // the lead answers the user in messages; a worker's last result says it best, else its last message
    const msg = lastMessage.get(id)
    if (msg && (a.lead || !a.final)) a.final = msg
  }
  const agents = [...byId.values()].sort((x, y) => Number(y.lead) - Number(x.lead) || x.spawnedAt - y.spawnedAt)
  const turns = agents.flatMap((a) => a.turns)
  return {
    start,
    end,
    agents,
    results,
    reviews,
    totals: {
      costUsd: st.totals.costUsd,
      toolCalls: st.totals.toolCalls,
      // edit tools' own diffs miss shell-made changes: the worktrees' real diffs win when larger
      added: Math.max(
        st.totals.added,
        agents.reduce((n, a) => n + a.added, 0),
      ),
      removed: Math.max(
        st.totals.removed,
        agents.reduce((n, a) => n + a.removed, 0),
      ),
      turns: turns.length,
      failedTurns: turns.filter((t) => t.outcome === "failed").length,
    },
    headline: digest(events, start, end).headline.replace(/^In /, "Over "),
  }
}

function colorOf(a: { adapter: string; lead: boolean } | undefined): string {
  if (!a) return "#8a93a5"
  if (a.lead) return "#e8774e"
  const key = Object.keys(BRAND).find((k) => a.adapter.startsWith(k))
  return key ? (BRAND[key] as string) : "#7aa2f7"
}

const pct = (x: number) => `${Math.max(0, Math.min(100, x)).toFixed(2)}%`

function elapsed(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  return formatDuration(ms)
}

function timeline(m: ReportModel): string {
  const span = Math.max(1, m.end - m.start)
  const at = (ts: number) => ((ts - m.start) / span) * 100
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => `<span class="tick" style="left:${pct(f * 100)}">+${esc(elapsed(f * span))}</span>`).join("")
  const lanes = m.agents.map((a) => {
    const color = colorOf(a)
    const bars = a.turns
      .map((t) => {
        const left = at(t.start)
        const width = Math.max(0.4, at(t.end ?? m.end) - left)
        return `<i class="bar ${t.outcome}" style="left:${pct(left)};width:${pct(width)};--c:${color}" title="${esc(`turn ${t.outcome} · ${elapsed((t.end ?? m.end) - t.start)}`)}"></i>`
      })
      .join("")
    const marks = a.markers
      .map((k) => {
        const glyph = { merge: "⎇", "merge-failed": "⎇", review: "◇", error: "✗", approval: "◆", result: "●", "result-failed": "●" }[k.kind]
        const wait =
          k.kind === "approval" && k.until ? `<i class="wait" style="left:${pct(at(k.ts))};width:${pct(Math.max(0.3, at(k.until) - at(k.ts)))}"></i>` : ""
        return `${wait}<b class="mk ${k.kind}" style="left:${pct(at(k.ts))}" title="${esc(k.title)}">${glyph}</b>`
      })
      .join("")
    const life =
      a.exitedAt !== undefined
        ? `<i class="life" style="left:${pct(at(a.spawnedAt))};width:${pct(Math.max(0.4, at(a.exitedAt) - at(a.spawnedAt)))}"></i>`
        : `<i class="life" style="left:${pct(at(a.spawnedAt))};right:0"></i>`
    return `<div class="lane"><div class="lname" style="color:${color}" title="${esc(`${a.adapter}${a.model ? ` · ${a.model}` : ""}`)}">${esc(a.name)}</div><div class="track">${life}${bars}${marks}</div></div>`
  })
  return `<section><h2>Timeline</h2>
<div class="tl"><div class="lane axis"><div class="lname"></div><div class="track">${ticks}</div></div>${lanes.join("")}</div>
<div class="legend"><span><i class="sw ok"></i>turn</span><span><i class="sw failed"></i>failed</span><span><i class="sw interrupted"></i>interrupted</span><span>● result</span><span>⎇ merge</span><span>◇ review</span><span>◆ waited on approval</span><span>✗ error</span></div>
</section>`
}

function agentCards(m: ReportModel): string {
  const cards = m.agents.map((a) => {
    const color = colorOf(a)
    const dur = (a.exitedAt ?? m.end) - a.spawnedAt
    const failed = a.turns.filter((t) => t.outcome === "failed").length
    const facts = [
      `${a.turns.length} turn${a.turns.length === 1 ? "" : "s"}${failed ? ` (${failed} failed)` : ""}`,
      `${a.toolCalls} tool calls`,
      formatCost(a.costUsd),
      `${Math.round((a.input + a.output) / 1000)}k tokens`,
      a.added || a.removed ? `<span class="add">+${a.added}</span> <span class="del">−${a.removed}</span>` : "",
      elapsed(dur),
    ]
      .filter(Boolean)
      .join(" · ")
    const status =
      a.final?.outcome === "failed"
        ? `<span class="pill bad">failed</span>`
        : a.final?.outcome === "ok"
          ? `<span class="pill good">result ok</span>`
          : a.exitReason && !/closed|killed|run ended|shutdown/i.test(a.exitReason)
            ? `<span class="pill bad">${esc(a.exitReason)}</span>`
            : ""
    const final = a.final?.text
      ? `<details${a.lead ? "" : " open"}><summary>${a.final.outcome ? "Final result" : "Last message"}</summary><div class="md">${mdToHtml(a.final.text.slice(0, 6000))}</div></details>`
      : ""
    return `<article class="card" style="--c:${color}"><header><b style="color:${color}">${esc(a.name)}</b> ${status}<div class="muted">${esc([a.lead ? "lead" : a.role, a.adapter, a.model, a.label && a.label !== a.role ? `“${a.label}”` : undefined].filter(Boolean).join(" · "))}</div></header><div class="facts">${facts}</div>${final}</article>`
  })
  return `<section><h2>Agents</h2><div class="cards">${cards.join("")}</div></section>`
}

function costs(m: ReportModel): string {
  const total = m.totals.costUsd
  if (total <= 0) return ""
  const rows = [...m.agents]
    .filter((a) => a.costUsd > 0)
    .sort((x, y) => y.costUsd - x.costUsd)
    .map(
      (a) =>
        `<tr><td style="color:${colorOf(a)}"><b>${esc(a.name)}</b></td><td class="muted">${esc(a.adapter)}${a.model ? ` · ${esc(a.model)}` : ""}</td><td class="num">${esc(formatCost(a.costUsd))}</td><td class="barcell"><i style="width:${pct((a.costUsd / total) * 100)};background:${colorOf(a)}"></i></td><td class="num muted">${Math.round((a.costUsd / total) * 100)}%</td></tr>`,
    )
  const hours = (m.end - m.start) / 3_600_000
  return `<section><h2>Costs</h2><table class="t"><tbody>${rows.join("")}</tbody><tfoot><tr><td><b>total</b></td><td class="muted">${hours > 0.02 ? `${esc(formatCost(total / hours))}/h over ${esc(elapsed(m.end - m.start))}` : ""}</td><td class="num"><b>${esc(formatCost(total))}</b></td><td></td><td></td></tr></tfoot></table></section>`
}

function changes(m: ReportModel): string {
  const blocks = m.agents
    .filter((a) => a.files.length || a.mergedFiles.length)
    .map((a) => {
      const merged = new Set(a.mergedFiles)
      const listed = new Set(a.files.map((f) => f.path))
      const rows = [
        ...a.files.map(
          (f) =>
            `<tr><td><code>${esc(f.path)}</code></td><td class="num add">+${f.added}</td><td class="num del">−${f.removed}</td><td>${merged.has(f.path) ? `<span class="pill good">merged</span>` : `<span class="pill">unmerged</span>`}</td></tr>`,
        ),
        ...a.mergedFiles
          .filter((p) => !listed.has(p))
          .map((p) => `<tr><td><code>${esc(p)}</code></td><td class="num"></td><td class="num"></td><td><span class="pill good">merged</span></td></tr>`),
      ]
      return `<details open><summary><b style="color:${colorOf(a)}">${esc(a.name)}</b> <span class="muted">${a.files.length || a.mergedFiles.length} file${(a.files.length || a.mergedFiles.length) === 1 ? "" : "s"}${a.added || a.removed ? ` · <span class="add">+${a.added}</span> <span class="del">−${a.removed}</span>` : ""}</span></summary><table class="t">${rows.join("")}</table></details>`
    })
  if (!blocks.length) return ""
  return `<section><h2>Changes</h2>${blocks.join("")}</section>`
}

function resultsAndReviews(m: ReportModel): string {
  const results = m.results.map(
    (r) =>
      `<details class="res ${r.outcome}"><summary><span class="pill ${r.outcome === "ok" ? "good" : "bad"}">${esc(r.outcome)}</span> <b>${esc(r.from)}</b> <span class="muted">→ ${esc(r.to)} · +${esc(elapsed(r.ts - m.start))}</span></summary><div class="md">${mdToHtml(r.body.replace(/^result \w+(?: \([^)]*\))?\n?/, "").slice(0, 8000))}</div></details>`,
  )
  const reviews = m.reviews.map(
    (r) =>
      `<details class="rev"><summary><span class="pill ${r.verdict === "approve" ? "good" : "warn"}">${r.verdict === "approve" ? "approved" : "changes requested"}</span> <b>${esc(r.author)}</b> <span class="muted">reviewed by ${esc(r.reviewer)}</span></summary><div class="md">${mdToHtml(r.notes)}</div></details>`,
  )
  if (!results.length && !reviews.length) return ""
  return `<section><h2>Results${reviews.length ? " &amp; reviews" : ""}</h2>${results.join("")}${reviews.join("")}</section>`
}

/** Every agent's work on one chronological feed (collapsed by default). */
function transcript(st: RunState, events: readonly BatonEvent[], m: ReportModel): string {
  const meta = new Map(m.agents.map((a) => [a.id, a]))
  const find = (ref?: string) => (ref ? (meta.get(ref) ?? m.agents.find((a) => a.name === ref)) : undefined)
  const who = (id?: string) => {
    const a = find(id)
    return `<span class="who" style="color:${colorOf(a)}">${esc(a?.name ?? id ?? "baton")}</span>`
  }
  const rows: { ts: number; html: string }[] = []
  for (const [id] of st.agents) {
    for (const it of st.feed(id).items as FeedItem[]) {
      switch (it.kind) {
        case "user":
          if (it.text.startsWith("[baton]")) break
          rows.push({
            ts: it.ts,
            html: `<div class="ev user">${(it.from && it.from !== "user" ? who(it.from) : `<span class="who">you</span>`).replace(">baton<", ">you<")} → ${who(id)}<div class="txt">${esc(it.text)}</div></div>`,
          })
          break
        case "message":
          if (it.role === "assistant" && it.text.trim())
            rows.push({ ts: it.ts, html: `<div class="ev msg">${who(id)}<div class="txt md">${mdToHtml(it.text)}</div></div>` })
          break
        case "tool": {
          const diffs = it.diffs
            .map(
              (d) =>
                `<div class="path">${esc(d.path)} <span class="add">+${d.added}</span> <span class="del">−${d.removed}</span></div><pre class="diff">${d.lines
                  .slice(0, 200)
                  .map((l) => `<span class="${l.kind}">${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} ${esc(l.text)}</span>`)
                  .join("\n")}</pre>`,
            )
            .join("")
          const body = diffs || (it.output ? `<pre>${esc(it.output.slice(-4000))}</pre>` : "")
          const mark = it.status === "completed" ? "✓" : it.status === "failed" ? "✗" : "●"
          const head = `${who(id)} <span class="st ${it.status}">${mark}</span> <code>${esc(it.title)}</code>${it.summary ? ` <span class="muted">${esc(it.summary)}</span>` : ""}`
          rows.push({ ts: it.ts, html: body ? `<details class="ev tool"><summary>${head}</summary>${body}</details>` : `<div class="ev tool">${head}</div>` })
          break
        }
        case "error":
          rows.push({ ts: it.ts, html: `<div class="ev err">${who(id)} ✗ ${esc(it.text)}</div>` })
          break
      }
    }
  }
  for (const b of st.bus) {
    if (b.kind === "heartbeat" || b.kind === "progress") continue
    rows.push({ ts: b.ts, html: `<div class="ev bus">⇄ ${who(b.from)} → ${who(b.to)} <span class="muted">${esc(b.body.split("\n")[0] ?? "")}</span></div>` })
  }
  for (const e of events) {
    if (
      e.type === "workspace.merge" &&
      (e.data.status === "merged" || e.data.status === "failed" || e.data.status === "conflict" || e.data.status === "undone")
    )
      rows.push({
        ts: e.ts,
        html: `<div class="ev merge ${e.data.status}">⎇ merge ${e.data.status} · ${who(e.agentId)}${e.data.files?.length ? ` <span class="muted">${esc(e.data.files.join(", "))}</span>` : ""}${e.data.detail ? `<div class="txt">${esc(e.data.detail)}</div>` : ""}</div>`,
      })
    if (e.type === "review.verdict")
      rows.push({
        ts: e.ts,
        html: `<div class="ev review">✎ review of ${who(e.data.author)} by ${who(e.data.reviewer)}: <b>${esc(e.data.verdict)}</b><div class="txt md">${mdToHtml(e.data.notes)}</div></div>`,
      })
  }
  rows.sort((a, b) => a.ts - b.ts)
  return `<section><details class="transcript"><summary><h2>Full transcript</h2> <span class="muted">${rows.length} entries</span></summary>${rows.map((r) => r.html).join("\n")}</details></section>`
}

const CSS = `:root{--bg:#0f1117;--panel:#171a22;--line:#2a2f3d;--text:#e6e8ee;--muted:#9aa3b2;--ok:#8bd17c;--err:#f07178;--warn:#e6c15a;--track:#1d212b}
@media (prefers-color-scheme:light){:root{--bg:#f6f7f9;--panel:#fff;--line:#dfe3ea;--text:#1d2230;--muted:#5b6475;--ok:#2f8a3a;--err:#c8333d;--warn:#a77b00;--track:#eef0f4}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:1040px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:24px;margin:2px 0 4px;letter-spacing:-.01em} h2{font-size:15px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:30px 0 10px;display:inline-block}
.meta{color:var(--muted);font-size:14px} .logo{color:#e8774e;font-weight:800} .headline{margin:8px 0 0;font-size:15px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:18px 0 0} .stat{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 12px;color:var(--muted);font-size:13px}
.stat b{display:block;font-size:20px;color:var(--text);font-weight:650}
.tl{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 14px 6px}
.lane{display:flex;align-items:center;height:26px} .lname{width:130px;flex:none;font-weight:650;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-right:8px}
.track{position:relative;flex:1;height:100%} .lane:not(.axis) .track{border-bottom:1px solid var(--line)}
.axis{height:18px} .tick{position:absolute;top:0;transform:translateX(-50%);font-size:11px;color:var(--muted)} .tick:first-child{transform:none} .tick:last-child{transform:translateX(-100%)}
.life{position:absolute;top:12px;height:2px;background:var(--track)}
.bar{position:absolute;top:6px;height:14px;border-radius:4px;background:var(--c);opacity:.85} .bar.failed{background:var(--err)} .bar.interrupted{background:repeating-linear-gradient(45deg,var(--c),var(--c) 4px,transparent 4px,transparent 7px)}
.wait{position:absolute;top:5px;height:16px;border-radius:4px;background:var(--warn);opacity:.35}
.mk{position:absolute;top:2px;transform:translateX(-50%);font-size:13px;line-height:22px;font-weight:700;cursor:default}
.mk.merge,.mk.result{color:var(--ok)} .mk.merge-failed,.mk.error,.mk.result-failed{color:var(--err)} .mk.review{color:var(--warn)} .mk.approval{color:var(--warn)}
.legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:var(--muted);margin:8px 2px} .sw{display:inline-block;width:14px;height:9px;border-radius:2px;margin-right:5px;background:#7aa2f7;vertical-align:middle} .sw.failed{background:var(--err)} .sw.interrupted{background:repeating-linear-gradient(45deg,#7aa2f7,#7aa2f7 3px,transparent 3px,transparent 5px)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.card{background:var(--panel);border:1px solid var(--line);border-top:3px solid var(--c);border-radius:10px;padding:10px 14px}
.card header{margin-bottom:6px} .facts{font-size:13px;color:var(--muted)} .card details{margin-top:8px}
.pill{display:inline-block;font-size:11.5px;border-radius:999px;padding:1px 8px;border:1px solid var(--line);color:var(--muted);vertical-align:1px} .pill.good{color:var(--ok);border-color:var(--ok)} .pill.bad{color:var(--err);border-color:var(--err)} .pill.warn{color:var(--warn);border-color:var(--warn)}
table.t{width:100%;border-collapse:collapse;font-size:14px;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden;margin:6px 0}
.t td{padding:6px 10px;border-top:1px solid var(--line)} .t tr:first-child td{border-top:none} .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.barcell{width:30%} .barcell i{display:block;height:8px;border-radius:4px;min-width:2px}
details>summary{cursor:pointer} section>details{margin:6px 0} .res,.rev{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:8px 12px;margin:8px 0} .res.failed{border-color:var(--err)}
.transcript>summary{list-style:none} .transcript>summary h2{margin:30px 8px 10px 0}
.ev{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:8px 12px;margin:8px 0}
.ev.bus,.ev.tool{background:transparent;border-style:dashed} .who{font-weight:700} .muted{color:var(--muted)}
.txt{white-space:pre-wrap;margin-top:4px} code{font:13px ui-monospace,Menlo,monospace} .txt.md{white-space:normal} .md p,.md ul,.md ol,.md pre{margin:4px 0} .md code{background:#8882;padding:1px 4px;border-radius:4px} .md pre{background:#8881;padding:8px;border-radius:6px;overflow:auto} .md blockquote{border-left:3px solid #8886;margin:4px 0;padding-left:10px}
.st.completed{color:var(--ok)} .st.failed{color:var(--err)}
pre{font:12.5px/1.4 ui-monospace,Menlo,monospace;overflow:auto;background:var(--bg);border-radius:8px;padding:8px;margin:6px 0 0}
.diff .add{color:var(--ok)} .diff .del{color:var(--err)} .diff .ctx{color:var(--muted)} .path{margin-top:8px;font:13px ui-monospace,Menlo,monospace}
.add{color:var(--ok)} .del{color:var(--err)} .merge.merged{border-color:var(--ok)} .merge.failed,.merge.conflict,.err{border-color:var(--err)} .review{border-color:var(--warn)}
footer{margin-top:34px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:12px}
@media print{details{display:block}details>summary{display:block}.transcript{display:none}}`

/** The whole report page. */
export function renderRunReport(events: readonly BatonEvent[], meta: ReportMeta): string {
  const st = fold(events)
  const m = reportModel(events, st)
  const started = meta.startedAt ?? m.start
  const lasted = (meta.endedAt ?? m.end) - started
  const failed = m.results.filter((r) => r.outcome === "failed").length
  const approved = m.reviews.filter((r) => r.verdict === "approve").length
  const stats = [
    [String(m.agents.length), "agents"],
    [elapsed(Math.max(0, lasted)), "duration"],
    [formatCost(m.totals.costUsd), "cost"],
    [`<span class="add">+${m.totals.added}</span> <span class="del">−${m.totals.removed}</span>`, "lines"],
    [String(meta.merged ?? m.agents.reduce((n, a) => n + a.markers.filter((k) => k.kind === "merge").length, 0)), "merges"],
    [`${m.results.length - failed}${failed ? ` <span class="del">/ ${failed} ✗</span>` : ""}`, "results"],
    [m.reviews.length ? `${approved}/${m.reviews.length}` : "0", "reviews approved"],
    [String(m.totals.toolCalls), "tool calls"],
  ]
    .map(([v, l]) => `<div class="stat"><b>${v}</b>${l}</div>`)
    .join("")
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(meta.title)} · baton</title>
<style>
${CSS}
</style></head><body><main>
<div class="meta"><span class="logo">baton</span> · ${esc(meta.projectName || "project")} · ${esc(new Date(started).toLocaleString())}${lasted > 0 ? ` · ${esc(formatDuration(lasted))}` : ""}</div>
<h1>${esc(meta.title)}</h1>
<p class="headline">${esc(m.headline)}</p>
<div class="stats">${stats}</div>
${m.agents.length ? timeline(m) : ""}
${m.agents.length ? agentCards(m) : ""}
${costs(m)}
${changes(m)}
${resultsAndReviews(m)}
${transcript(st, events, m)}
<footer>Exported from Baton · run ${esc(meta.runId)} · ${meta.redacted === false ? "not redacted — may contain secrets" : "secrets redacted"}</footer>
</main></body></html>
`
}

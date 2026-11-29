/**
 * Command palette previews: what a consequential action would do, shown beside the selected entry
 * before you run it. Previews read (control `preview.*` ops, `workspace.diff`, the run state) and
 * never change anything; they load lazily and a newer selection cancels an older load.
 */
import type { AgentPreview, AutonomyPreview, ForkPreview, MergePreview } from "@batonsh/protocol"
import { splitPatch } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { clip, type Line, type Seg, wrap } from "./lines.ts"

export type Tone = "text" | "muted" | "subtle" | "ok" | "warn" | "error" | "info" | "accent" | "add" | "del"
/** A preview row: text (wrapped to the pane) or ready-made segments (clipped). */
export type PreviewRow = { text: string; tone?: Tone; bold?: boolean } | { segs: Seg[] }
export interface PreviewDoc {
  title: string
  rows: PreviewRow[]
}
/** Builds a preview; `signal` aborts when the selection moves on (stop work, the result is dropped). */
export type PreviewFn = (signal: AbortSignal) => PreviewDoc | Promise<PreviewDoc>

const t = (text: string, tone: Tone = "text", bold = false): PreviewRow => ({ text, tone, bold })
const blank: PreviewRow = { text: "" }
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const mb = (b: number) => `${Math.round(b / 1048576)} MB`

/** `/merge <agent>`: files and stat, the house rules, predicted conflicts, the commit message. */
export function mergeDoc(name: string, p: MergePreview): PreviewDoc {
  const rows: PreviewRow[] = []
  if (p.mode === "none") return { title: `Merge ${name}`, rows: [t(`${name} has no workspace: nothing would land.`, "muted")] }
  if (p.mode === "shared") return { title: `Merge ${name}`, rows: [t(`${name} edits the project directly (shared): its changes are already there.`, "muted")] }
  if (!p.files.length || p.merged)
    return {
      title: `Merge ${name}`,
      rows: [t(p.merged ? "Already merged: nothing new would land." : "No changes in the worktree: nothing would land.", "muted")],
    }
  rows.push(t(`${plural(p.files.length, "file")}  +${p.added} −${p.removed}${p.branch ? `  from ${p.branch}` : ""}`, "text", true))
  for (const f of p.files.slice(0, 8))
    rows.push({ segs: [{ text: `  ${f.path} ` }, { text: `+${f.added}`, fg: "add" }, { text: " " }, { text: `−${f.removed}`, fg: "del" }] })
  if (p.files.length > 8) rows.push(t(`  … ${p.files.length - 8} more`, "subtle"))
  rows.push(blank)
  if (p.rules === "none") rows.push(t("House rules: none configured", "muted"))
  else if (p.rules === "ok") rows.push(t("✓ House rules: all pass", "ok"))
  else {
    rows.push(t(`✗ House rules: ${plural(p.violations.length, "problem")} — you'll be asked to confirm`, "error", true))
    for (const v of p.violations.slice(0, 4)) rows.push(t(`  ${v}`, "error"))
  }
  if (!p.conflicts.length) rows.push(t("✓ No conflicts predicted with other worktrees", "ok"))
  else for (const c of p.conflicts) rows.push(t(`▲ Conflicts with ${c.with}: ${c.files.join(", ")}`, "warn"))
  rows.push(blank)
  rows.push(t("Commit message", "muted"))
  rows.push(t(`  ${p.message}`, "accent"))
  return { title: `Merge ${name}`, rows }
}

/** `/fork` (or f in a replay): which workers would start, native or from a summary, from which event. */
export function forkDoc(p: ForkPreview): PreviewDoc {
  const when = p.ts ? new Date(p.ts).toISOString().replace("T", " ").slice(11, 19) : ""
  const rows: PreviewRow[] = [t(`From event #${p.seq}${when ? ` (${when})` : ""}`, "text", true)]
  if (!p.agents.length) return { title: "Fork", rows: [...rows, t("No workers were running at that point: nothing would start.", "warn")] }
  rows.push(t(`${plural(p.agents.length, "new worker")} in fresh worktrees:`, "muted"))
  for (const a of p.agents)
    rows.push({
      segs: [
        { text: `  ${a.name}`, bold: true },
        { text: ` ← ${a.from} (${a.adapter}) ` },
        a.mode === "native" ? { text: "native session fork", fg: "ok" } : { text: "from a transcript summary", fg: "warn" },
      ],
    })
  rows.push(blank)
  rows.push(t("The originals keep running; forks redo their edits from the base branch.", "subtle"))
  return { title: "Fork", rows }
}

const DECISION: Record<"allow" | "deny" | "ask", { word: string; tone: Tone }> = {
  allow: { word: "auto-approved", tone: "warn" },
  ask: { word: "asks you", tone: "ok" },
  deny: { word: "denied", tone: "error" },
}

/** Autonomy switch: what the new level auto-approves, waiting approvals it would settle, who switches. */
export function autonomyDoc(label: string, blurb: string, p: AutonomyPreview): PreviewDoc {
  const rows: PreviewRow[] = [t(blurb, "muted")]
  if (p.mode === p.current) rows.push(t("This is the current level: nothing changes.", "ok"))
  rows.push(blank)
  for (const r of p.rules) {
    const d = DECISION[r.decision]
    rows.push({ segs: [{ text: `  ${r.what.padEnd(30)} ` }, { text: d.word, fg: d.tone }] })
  }
  if (p.decided.length) {
    rows.push(blank)
    rows.push(t("Waiting approvals", "muted"))
    for (const x of p.decided.slice(0, 5)) {
      const d = DECISION[x.decision]
      rows.push({
        segs: [
          { text: `  ${x.agent}: ${x.title} → ` },
          { text: x.decision === "ask" ? "still asks" : x.decision === "allow" ? "approved now" : "denied now", fg: d.tone },
        ],
      })
    }
  }
  rows.push(blank)
  if (p.live.length) rows.push(t(`Switched in place: ${p.live.join(", ")}`, "text"))
  if (p.pending.length) rows.push(t(`Keep their sandbox until restarted: ${p.pending.join(", ")}`, "warn"))
  if (!p.live.length && !p.pending.length) rows.push(t("No running agent changes its approval mode.", "subtle"))
  return { title: `Autonomy: ${label}`, rows }
}

export type AgentAction = "kill" | "sleep" | "interrupt" | "message"

/** Kill / sleep / interrupt / message: what's running, what's waiting, what stays behind. */
export function agentDoc(action: AgentAction, p: AgentPreview): PreviewDoc {
  const title = { kill: "Kill", sleep: "Sleep", interrupt: "Interrupt", message: "Message" }[action]
  const rows: PreviewRow[] = []
  const state = !p.running ? "not running" : p.sleeping ? "asleep" : p.busy ? "turn in progress" : "idle"
  rows.push({
    segs: [
      { text: `${p.name} `, bold: true },
      { text: `${p.status} · ${state}`, fg: p.busy ? "warn" : "muted" },
    ],
  })
  if (p.currentTool && p.busy) rows.push(t(`  last tool: ${p.currentTool}`, "muted"))
  if (p.queuedInputs) rows.push(t(`  ${plural(p.queuedInputs, "message")} from you not delivered yet`, "info"))
  if (p.inbox) rows.push(t(`  ${plural(p.inbox, "bus message")} waiting in its inbox`, "info"))
  if (p.background) rows.push(t(`  ${plural(p.background, "background job")} still open`, "warn"))
  rows.push(blank)
  if (action === "message") {
    const how = {
      prompt: { text: "It's idle: your message starts a new turn.", tone: "ok" as Tone },
      steer: { text: "It will steer: the running turn picks your message up at its next step.", tone: "info" as Tone },
      queue: { text: "It will queue: this agent can't take a message mid-turn; it arrives when the turn ends.", tone: "warn" as Tone },
      none: { text: "It isn't running: the message can't be delivered.", tone: "error" as Tone },
    }[p.delivery]
    rows.push(t(how.text, how.tone, true))
    return { title: `${title} ${p.name}`, rows }
  }
  if (action === "interrupt")
    rows.push(
      t(
        p.busy ? "Stops the current turn; the session stays and queued messages go next." : "Nothing to interrupt: no turn in progress.",
        p.busy ? "text" : "muted",
      ),
    )
  if (action === "sleep")
    rows.push(
      t(
        p.sleeping
          ? "Already asleep."
          : p.busy
            ? "Busy: it can only sleep once the turn ends."
            : "Closes the session to free memory; the next message wakes it with its history.",
        p.busy ? "warn" : "text",
      ),
    )
  if (action === "kill") {
    rows.push(t(p.busy ? "Ends the turn in progress and the session: this can't be resumed in place." : "Ends the session.", p.busy ? "warn" : "text", p.busy))
    if (p.queuedInputs || p.inbox) rows.push(t("Undelivered messages are dropped.", "warn"))
  }
  if (p.worktree && action !== "interrupt") {
    if (p.worktree.unmerged)
      rows.push(
        t(
          `⚠ ${plural(p.worktree.unmerged, "unmerged file")}: stopping keeps the worktree (${p.worktree.branch ?? p.worktree.path}) — merge or review it later`,
          "warn",
        ),
      )
    else rows.push(t(`Worktree: ${p.worktree.branch ?? p.worktree.path} (nothing unmerged)`, "muted"))
  }
  if (p.processes.length && action !== "interrupt") {
    rows.push(blank)
    rows.push(t(action === "kill" ? "Processes that end with it" : "Processes", "muted"))
    for (const x of p.processes.slice(0, 5)) rows.push(t(`  ${String(x.pid).padStart(6)}  ${x.name}  ${mb(x.rss)}`, "subtle"))
  }
  return { title: `${title} ${p.name}`, rows }
}

/** Reject a hunk: the hunk that would be reverted in the worker's worktree. */
export function hunkDoc(name: string, file: string, patch: string, index = 0): PreviewDoc & { lines?: string[] } {
  const f = splitPatch(patch).find((x) => x.path === file)
  const h = f?.hunks[index]
  if (!f || !h) return { title: `Reject: ${file}`, rows: [t(`No hunk ${index + 1} in ${file} any more.`, "muted")] }
  const rows: PreviewRow[] = [
    t(`Reverts this hunk in ${name}'s worktree (hunk ${index + 1} of ${f.hunks.length}); ${name} is told not to redo it.`, "muted"),
    blank,
    t(`@@ −${h.oldStart} +${h.newStart} @@`, "info"),
  ]
  for (const l of h.lines.slice(0, 30)) rows.push({ segs: [{ text: l, fg: l[0] === "+" ? "add" : l[0] === "-" ? "del" : "subtle" }] })
  if (h.lines.length > 30) rows.push(t(`… ${h.lines.length - 30} more lines`, "subtle"))
  return { title: `Reject: ${file}`, rows, lines: h.lines }
}

/** Theme / layout entries: a ready-made picture. */
export function pictureDoc(title: string, lines: Line[], note?: string): PreviewDoc {
  return { title, rows: [...lines.map((l) => ({ segs: l.segs })), ...(note ? [blank, t(note, "muted")] : [])] }
}

const TONE: Record<Tone, keyof ResolvedTheme> = {
  text: "text",
  muted: "textMuted",
  subtle: "textSubtle",
  ok: "success",
  warn: "warning",
  error: "error",
  info: "info",
  accent: "accent",
  add: "diffAdded",
  del: "diffRemoved",
}
const color = (th: ResolvedTheme, fg: string | undefined): string | undefined => (fg && fg in TONE ? (th[TONE[fg as Tone]] as string) : fg)

/** The preview pane's lines: a title rule, then the rows wrapped / clipped to `width`, cut at `height`. */
export function renderPreview(
  doc: PreviewDoc | undefined,
  state: "idle" | "loading" | "error",
  th: ResolvedTheme,
  width: number,
  height: number,
  error?: string,
): Line[] {
  const out: Line[] = []
  const head = doc?.title ?? "Preview"
  out.push({ segs: [{ text: clip(head, width), fg: th.text, bold: true }] })
  out.push({ segs: [{ text: "─".repeat(Math.max(0, width)), fg: th.borderSubtle }] })
  if (state === "loading") out.push({ segs: [{ text: "working out what this would do…", fg: th.textSubtle }] })
  else if (state === "error") for (const l of wrap(`couldn't preview: ${error ?? "unknown error"}`, width)) out.push({ segs: [{ text: l, fg: th.error }] })
  else if (!doc) out.push({ segs: [{ text: "No preview for this entry: enter runs it.", fg: th.textSubtle }] })
  else
    for (const r of doc.rows) {
      if ("segs" in r) {
        let room = width
        const segs: Seg[] = []
        for (const s of r.segs) {
          if (room <= 0) break
          const text = clip(s.text, room)
          room -= Bun.stringWidth(text)
          segs.push({ ...s, text, fg: color(th, s.fg) })
        }
        out.push({ segs })
      } else {
        const fg = color(th, r.tone ?? "text")
        const parts = r.text ? wrap(r.text, width) : [""]
        for (const l of parts) out.push({ segs: [{ text: l, fg, bold: r.bold }] })
      }
    }
  if (out.length > height) {
    out.length = height
    out[height - 1] = { segs: [{ text: "…", fg: th.textSubtle }] }
  }
  return out
}

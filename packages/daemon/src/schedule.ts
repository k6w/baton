/**
 * Scheduled and chained runs, handled by the daemon (persisted in the project's state store, so
 * they survive restarts):
 *
 *   /schedule "every weekday 9:00" /recipe implement-review triage new issues
 *   /schedule "30 8 * * 1-5" /issue 42          (cron: minute hour day-of-month month day-of-week)
 *   /schedule "in 20m" @codex-1 status?          · "at 18:30" · "every 30m" · "hourly"
 *   /after codex-1 /spawn reviewer review codex-1's work    (when codex-1 next reports)
 *   /schedule list · /schedule cancel <id>
 *
 * A command is any input line (a /command, @mentions, or text for the orchestrator). Times are
 * local. A one-off whose time passed while the daemon was down runs once at the next start.
 */
import type { BatonEvent } from "@batonsh/protocol"
import type { Runtime } from "./runtime.ts"

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export interface ScheduleEntry {
  id: string
  kind: "schedule" | "after"
  /** What the user typed for when ("every weekday 9:00", a cron line, "in 20m"). */
  spec?: string
  /** after: the agent (by name) whose report triggers it. */
  agent?: string
  command: string
  createdAt: number
  /** schedule: when it runs next (epoch ms). */
  nextAt?: number
  runs: number
  lastRunAt?: number
  lastOutput?: string
  who?: string
  /** `remote`: added from the web view, so it only ever runs what a phone may (`[remote] commands`). */
  origin?: "remote"
}

// ───────────────────────────── when ─────────────────────────────

export type When = { type: "cron"; fields: CronFields; text: string } | { type: "every"; ms: number; text: string } | { type: "once"; at: number; text: string }

interface CronFields {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  domAny: boolean
  dowAny: boolean
}

const DAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

function field(spec: string, min: number, max: number, names?: Record<string, number>): Set<number> | undefined {
  const out = new Set<number>()
  for (const part of spec.toLowerCase().split(",")) {
    const m = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/.exec(part)
    if (!m) return undefined
    const step = m[2] ? Number(m[2]) : 1
    if (!step) return undefined
    const val = (s: string) => {
      const n = names?.[s.slice(0, 3)] ?? (/^\d+$/.test(s) ? Number(s) : Number.NaN)
      return n
    }
    let lo = min
    let hi = max
    if (m[1] !== "*") {
      const [a, b] = (m[1] as string).split("-") as [string, string | undefined]
      lo = val(a)
      hi = b !== undefined ? val(b) : m[2] ? max : lo
    }
    // cron allows 7 for Sunday
    if (names === DAYS && hi === 7) hi = 6
    if (names === DAYS && lo === 7) lo = 0
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) return undefined
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out.size ? out : undefined
}

export function parseCron(text: string): CronFields | undefined {
  const parts = text.trim().split(/\s+/)
  if (parts.length !== 5) return undefined
  const [mi, h, dom, mon, dow] = parts as [string, string, string, string, string]
  const minute = field(mi, 0, 59)
  const hour = field(h, 0, 23)
  const d = field(dom, 1, 31)
  const month = field(mon, 1, 12)
  const w = field(dow, 0, 7, DAYS)
  if (!minute || !hour || !d || !month || !w) return undefined
  return { minute, hour, dom: d, month, dow: w, domAny: dom === "*", dowAny: dow === "*" }
}

/** Next minute strictly after `after` that matches (local time); undefined if none within ~4 years. */
export function nextCron(f: CronFields, after: number): number | undefined {
  const d = new Date(after)
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 1)
  const limit = after + 4 * 366 * 86_400_000
  const dayOk = (x: Date) => {
    const dom = f.dom.has(x.getDate())
    const dow = f.dow.has(x.getDay())
    // cron: when both are restricted, either matches
    if (f.domAny && f.dowAny) return true
    if (f.domAny) return dow
    if (f.dowAny) return dom
    return dom || dow
  }
  while (d.getTime() <= limit) {
    if (!f.month.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1)
      d.setHours(0, 0, 0, 0)
      continue
    }
    if (!dayOk(d)) {
      d.setDate(d.getDate() + 1)
      d.setHours(0, 0, 0, 0)
      continue
    }
    if (!f.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0)
      continue
    }
    if (!f.minute.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0)
      continue
    }
    return d.getTime()
  }
  return undefined
}

function hm(s: string): { h: number; m: number } | undefined {
  const t = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(s.trim())
  if (!t) return undefined
  let h = Number(t[1])
  const m = t[2] ? Number(t[2]) : 0
  const ap = t[3]?.toLowerCase()
  if (ap === "pm" && h < 12) h += 12
  if (ap === "am" && h === 12) h = 0
  if (h > 23 || m > 59) return undefined
  return { h, m }
}

const UNIT: Record<string, number> = { s: 1000, m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000 }

function duration(s: string): number | undefined {
  const t = /^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/i.exec(s.trim())
  if (!t) return undefined
  const u = (t[2] as string).toLowerCase()
  const ms = UNIT[u.startsWith("mi") ? "min" : (u[0] as string)] as number
  return Number(t[1]) * ms
}

/**
 * "every weekday 9:00" · "every day 18:30" · "daily 9am" · "every mon,thu 10:00" · "hourly" ·
 * "every 30m" · "in 20m" · "at 18:30" · a 5-field cron line.
 */
export function parseWhen(text: string, now: number): When | undefined {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ")
  if (!t) return undefined
  const cron = parseCron(t)
  if (cron) return { type: "cron", fields: cron, text: t }
  if (t === "hourly" || t === "every hour") return { type: "cron", fields: parseCron("0 * * * *") as CronFields, text: t }
  let m = /^in (.+)$/.exec(t)
  if (m) {
    const ms = duration(m[1] as string)
    return ms ? { type: "once", at: now + ms, text: t } : undefined
  }
  m = /^(?:at |today )?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/.exec(t)
  if (m && (t.startsWith("at ") || t.startsWith("today ") || /:/.test(t))) {
    const x = hm(m[1] as string)
    if (!x) return undefined
    const d = new Date(now)
    d.setHours(x.h, x.m, 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return { type: "once", at: d.getTime(), text: t }
  }
  m = /^every (\d+(?:\.\d+)?\s*[a-z]+)$/.exec(t)
  if (m) {
    const ms = duration(m[1] as string)
    if (ms && ms >= 60_000) return { type: "every", ms, text: t }
  }
  m = /^(?:every |each )?(day|daily|weekday|weekdays|weekend|weekends|[a-z,]+) (?:at )?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/.exec(
    t.replace(/^daily /, "every day "),
  )
  if (m) {
    const x = hm(m[2] as string)
    if (!x) return undefined
    const which = m[1] as string
    let dow: string
    if (which === "day" || which === "daily") dow = "*"
    else if (which.startsWith("weekday")) dow = "1-5"
    else if (which.startsWith("weekend")) dow = "0,6"
    else {
      const days = which.split(",").map((d) => DAYS[d.replace(/s$/, "").slice(0, 3)])
      if (days.some((d) => d === undefined)) return undefined
      dow = days.join(",")
    }
    const fields = parseCron(`${x.m} ${x.h} * * ${dow}`)
    return fields ? { type: "cron", fields, text: t } : undefined
  }
  return undefined
}

export function nextRun(w: When, after: number): number | undefined {
  if (w.type === "once") return w.at > after ? w.at : undefined
  if (w.type === "every") return after + w.ms
  return nextCron(w.fields, after)
}

/**
 * `"every weekday 9:00" /recipe x` or `every weekday 9:00 /recipe x` or `0 9 * * 1-5 /recipe x`
 * → the when-part and the command. Unquoted: the longest leading run of words that parses.
 */
export function splitSchedule(rest: string, now: number): { when: When; command: string } | undefined {
  const s = rest.trim()
  const q = /^(["'])(.*?)\1\s+([\s\S]+)$/.exec(s)
  if (q) {
    const when = parseWhen(q[2] as string, now)
    return when ? { when, command: (q[3] as string).trim() } : undefined
  }
  const words = s.split(/\s+/)
  for (let n = Math.min(6, words.length - 1); n >= 1; n--) {
    const when = parseWhen(words.slice(0, n).join(" "), now)
    if (when) return { when, command: words.slice(n).join(" ") }
  }
  return undefined
}

// ───────────────────────────── the scheduler ─────────────────────────────

const KV = "schedules"
/** setTimeout can't wait longer than ~24.8 days; re-arm at least hourly. */
const MAX_WAIT_MS = 3_600_000

export class Scheduler {
  private entries: ScheduleEntry[] = []
  private timer: unknown
  private counter = 0
  private unsubscribe?: () => void
  private stopped = false

  constructor(
    private rt: Runtime,
    private run: (command: string, entry: ScheduleEntry) => Promise<{ output?: string } | undefined>,
    private clock: Clock = realClock,
  ) {
    this.load()
    this.unsubscribe = rt.store.subscribe((e) => this.onEvent(e))
    // one-offs that came due while the daemon was down run now (once)
    queueMicrotask(() => this.tick())
  }

  list(): readonly ScheduleEntry[] {
    return this.entries
  }

  private load() {
    try {
      const raw = this.rt.store.getKV(KV)
      const list = raw ? (JSON.parse(raw) as ScheduleEntry[]) : []
      this.entries = Array.isArray(list) ? list.filter((e) => e && typeof e.id === "string" && typeof e.command === "string") : []
    } catch {
      this.entries = []
    }
    for (const e of this.entries) {
      const n = Number(/^s(\d+)$/.exec(e.id)?.[1] ?? 0)
      if (n > this.counter) this.counter = n
      // recurring entries continue from now (missed runs are skipped); one-offs keep their time
      if (e.kind === "schedule" && e.spec) {
        const w = parseWhen(e.spec, e.createdAt)
        if (w && w.type !== "once" && (e.nextAt ?? 0) < this.clock.now()) e.nextAt = nextRun(w, this.clock.now())
      }
    }
    this.arm()
  }

  private save() {
    try {
      this.rt.store.setKV(KV, JSON.stringify(this.entries))
    } catch {}
  }

  add(spec: string, command: string, who?: string, origin?: "remote"): ScheduleEntry {
    const now = this.clock.now()
    const when = parseWhen(spec, now)
    if (!when) throw new Error(`can't read "${spec}" as a time: try "every weekday 9:00", "every 30m", "in 20m", "at 18:30" or a cron line like "0 9 * * 1-5"`)
    if (!command.trim()) throw new Error("what should run? /schedule <when> <command>")
    const nextAt = nextRun(when, now)
    if (nextAt === undefined) throw new Error(`"${spec}" never comes`)
    // a one-off keeps its absolute time: the spec is relative ("in 20m"), so it is stored resolved
    const entry: ScheduleEntry = {
      id: `s${++this.counter}`,
      kind: "schedule",
      spec: when.type === "once" ? `@${nextAt}` : when.text,
      command: command.trim(),
      createdAt: now,
      nextAt,
      runs: 0,
      ...(who ? { who } : {}),
      ...(origin ? { origin } : {}),
    }
    this.entries.push(entry)
    this.save()
    this.arm()
    return entry
  }

  after(agent: string, command: string, who?: string, origin?: "remote"): ScheduleEntry {
    if (!command.trim()) throw new Error("what should run? /after <agent> <command>")
    const a = this.rt.findAgent(agent)
    if (!a || a.closing) throw new Error(`no agent "${agent}"`)
    const entry: ScheduleEntry = {
      id: `s${++this.counter}`,
      kind: "after",
      agent: a.info.name,
      command: command.trim(),
      createdAt: this.clock.now(),
      runs: 0,
      ...(who ? { who } : {}),
      ...(origin ? { origin } : {}),
    }
    this.entries.push(entry)
    this.save()
    return entry
  }

  cancel(id: string): boolean {
    const at = this.entries.findIndex((e) => e.id === id)
    if (at < 0) return false
    this.entries.splice(at, 1)
    this.save()
    this.arm()
    return true
  }

  /** Run whatever is due now (the timer calls it; tests call it after moving the clock). */
  tick(): void {
    if (this.stopped) return
    const now = this.clock.now()
    for (const e of [...this.entries]) {
      if (e.kind !== "schedule" || e.nextAt === undefined || e.nextAt > now) continue
      const when = e.spec ? (e.spec.startsWith("@") ? undefined : parseWhen(e.spec, now)) : undefined
      const next = when ? nextRun(when, now) : undefined
      if (next === undefined) this.entries.splice(this.entries.indexOf(e), 1)
      else e.nextAt = next
      void this.fire(e)
    }
    this.save()
    this.arm()
  }

  private arm() {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer)
    this.timer = undefined
    if (this.stopped) return
    const next = Math.min(...this.entries.filter((e) => e.kind === "schedule" && e.nextAt !== undefined).map((e) => e.nextAt as number))
    if (!Number.isFinite(next)) return
    const wait = Math.max(0, Math.min(MAX_WAIT_MS, next - this.clock.now()))
    this.timer = this.clock.setTimeout(() => this.tick(), wait)
  }

  private onEvent(e: BatonEvent) {
    if (this.stopped) return
    const pending = this.entries.filter((x) => x.kind === "after")
    if (!pending.length) return
    let from: ReturnType<Runtime["agents"]["get"]>
    // its result went out (to whoever dispatched it)
    if (e.type === "bus.message" && e.data.kind === "result") from = this.rt.agents.get(e.data.from)
    else if (e.agentId && (e.type === "turn.completed" || e.type === "agent.exited")) {
      const agent = this.rt.agents.get(e.agentId)
      // nobody dispatched it: the end of its turn is its report (a dispatched one reports with its result)
      if (e.type === "agent.exited" || (agent && agent.resultTo.size === 0 && !agent.finishing)) from = agent
    }
    if (!from) return
    const name = from.info.name.toLowerCase()
    const due = pending.filter((x) => x.agent?.toLowerCase() === name)
    if (!due.length) return
    for (const x of due) this.entries.splice(this.entries.indexOf(x), 1)
    this.save()
    // after the event is stored and handled (the runtime acts on it right after its listeners)
    queueMicrotask(() => {
      for (const x of due) void this.fire(x)
    })
  }

  private async fire(e: ScheduleEntry) {
    e.runs++
    e.lastRunAt = this.clock.now()
    const what = e.kind === "after" ? `after ${e.agent} reported` : `scheduled (${describeWhen(e)})`
    try {
      const r = await this.run(e.command, e)
      e.lastOutput = r?.output?.slice(0, 500)
      this.rt.emit(
        {
          type: "orch.note",
          data: { level: "info", text: `⏲ ${e.id} ${what}: ${e.command}${r?.output ? ` → ${r.output.split("\n")[0]?.slice(0, 160)}` : ""}` },
        },
        this.rt.orchestrator()?.info.agentId,
      )
    } catch (err) {
      e.lastOutput = err instanceof Error ? err.message : String(err)
      this.rt.emit(
        { type: "orch.note", data: { level: "warn", text: `⏲ ${e.id} ${what}: ${e.command} failed — ${e.lastOutput}` } },
        this.rt.orchestrator()?.info.agentId,
      )
    }
    if (this.entries.includes(e)) this.save()
  }

  stop() {
    this.stopped = true
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer)
    this.unsubscribe?.()
  }
}

export function describeWhen(e: ScheduleEntry): string {
  if (e.kind === "after") return `after ${e.agent} reports`
  if (e.spec?.startsWith("@")) return `once at ${fmtTime(Number(e.spec.slice(1)))}`
  return e.spec ?? "?"
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function scheduleLines(s: Scheduler): string[] {
  return s
    .list()
    .map(
      (e) =>
        `${e.id.padEnd(4)} ${describeWhen(e).padEnd(26)} ${e.nextAt !== undefined ? `next ${fmtTime(e.nextAt)}  ` : ""}→ ${e.command}${e.runs ? ` (ran ${e.runs}×)` : ""}`,
    )
}

const schedulers = new WeakMap<Runtime, Scheduler>()

/** The runtime's scheduler (started by the daemon; created on first use otherwise). */
export function schedulerFor(rt: Runtime, run?: (command: string, entry: ScheduleEntry) => Promise<{ output?: string } | undefined>, clock?: Clock): Scheduler {
  let s = schedulers.get(rt)
  if (!s) {
    if (!run) throw new Error("the scheduler isn't running")
    s = new Scheduler(rt, run, clock)
    schedulers.set(rt, s)
  }
  return s
}

export function stopScheduler(rt: Runtime): void {
  schedulers.get(rt)?.stop()
  schedulers.delete(rt)
}

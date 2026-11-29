import { afterEach, describe, expect, test } from "bun:test"
import { handleInput, startScheduler } from "./input.ts"
import type { Runtime } from "./runtime.ts"
import { type Clock, nextCron, parseCron, parseWhen, Scheduler, scheduleLines, splitSchedule, stopScheduler } from "./schedule.ts"
import { endTurn, harness } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) {
    stopScheduler(r)
    await r.close()
  }
})

const MIN = 60_000
/** Friday 2026-11-27 10:00 local time. */
const FRI_10 = new Date(2026, 10, 27, 10, 0, 0, 0).getTime()

class FakeClock implements Clock {
  timers: { at: number; fn: () => void; id: number }[] = []
  private id = 0
  constructor(public t: number) {}
  now() {
    return this.t
  }
  setTimeout(fn: () => void, ms: number) {
    const id = ++this.id
    this.timers.push({ at: this.t + ms, fn, id })
    return id
  }
  clearTimeout(h: unknown) {
    this.timers = this.timers.filter((x) => x.id !== h)
  }
  /** Move time forward, firing timers as their time comes. */
  advance(ms: number) {
    const end = this.t + ms
    for (;;) {
      const due = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.timers = this.timers.filter((x) => x !== due)
      this.t = Math.max(this.t, due.at)
      due.fn()
    }
    this.t = end
  }
}

const local = (ts: number | undefined) => {
  const d = new Date(ts as number)
  return [d.getDay(), d.getHours(), d.getMinutes()]
}

describe("when", () => {
  test("natural phrases and cron lines", () => {
    const wd = parseWhen("every weekday 9:00", FRI_10)
    expect(wd?.type).toBe("cron")
    // Friday 10:00 → Monday 09:00
    expect(local(nextCron((wd as { fields: NonNullable<ReturnType<typeof parseCron>> }).fields, FRI_10))).toEqual([1, 9, 0])
    expect(parseWhen("every 30m", FRI_10)).toMatchObject({ type: "every", ms: 30 * MIN })
    expect(parseWhen("in 20m", FRI_10)).toMatchObject({ type: "once", at: FRI_10 + 20 * MIN })
    // 18:30 later today; 9:00 already passed → tomorrow
    expect(local((parseWhen("at 18:30", FRI_10) as { at: number }).at)).toEqual([5, 18, 30])
    expect(local((parseWhen("at 9:00", FRI_10) as { at: number }).at)).toEqual([6, 9, 0])
    expect(local(nextCron(parseCron("0 9 * * 1-5") as NonNullable<ReturnType<typeof parseCron>>, FRI_10))).toEqual([1, 9, 0])
    expect(local(nextCron(parseCron("*/15 * * * *") as NonNullable<ReturnType<typeof parseCron>>, FRI_10))).toEqual([5, 10, 15])
    const monThu = parseWhen("every mon,thu 10:00", FRI_10) as { fields: NonNullable<ReturnType<typeof parseCron>> }
    expect(local(nextCron(monThu.fields, FRI_10))).toEqual([1, 10, 0])
    expect(local(nextCron((parseWhen("daily 7pm", FRI_10) as { fields: NonNullable<ReturnType<typeof parseCron>> }).fields, FRI_10))).toEqual([5, 19, 0])
    expect(parseWhen("hourly", FRI_10)?.type).toBe("cron")
    expect(parseWhen("sometime soon", FRI_10)).toBeUndefined()
    expect(parseCron("61 * * * *")).toBeUndefined()
    expect(parseWhen("every 10s", FRI_10)).toBeUndefined()
  })

  test("splitSchedule: quoted or the longest leading phrase", () => {
    expect(splitSchedule('"every weekday 9:00" /recipe implement-review triage', FRI_10)?.command).toBe("/recipe implement-review triage")
    const u = splitSchedule("every weekday 9:00 /recipe x", FRI_10)
    expect(u?.when.text).toBe("every weekday 9:00")
    expect(u?.command).toBe("/recipe x")
    expect(splitSchedule("0 9 * * 1-5 /issue 4", FRI_10)?.command).toBe("/issue 4")
    expect(splitSchedule("whenever /x", FRI_10)).toBeUndefined()
  })
})

describe("Scheduler", () => {
  test("recurring and one-off entries run when their time comes; cancel stops them", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const clock = new FakeClock(FRI_10)
    const ran: string[] = []
    const s = new Scheduler(
      h.rt,
      async (c) => {
        ran.push(c)
        return { output: "ok" }
      },
      clock,
    )
    const every = s.add("every 30m", "/agents")
    s.add("in 10m", "/team")
    clock.advance(10 * MIN)
    expect(ran).toEqual(["/team"])
    clock.advance(20 * MIN)
    expect(ran).toEqual(["/team", "/agents"])
    expect(s.list().length).toBe(1)
    clock.advance(30 * MIN)
    expect(ran.filter((x) => x === "/agents").length).toBe(2)
    expect(s.cancel(every.id)).toBe(true)
    clock.advance(60 * MIN)
    expect(ran.filter((x) => x === "/agents").length).toBe(2)
    expect(clock.timers.length).toBe(0)
    await Bun.sleep(5)
    const notes = h.rt.store.query({ runId: h.rt.runId, types: ["orch.note"] }).filter((e) => e.type === "orch.note" && e.data.text.startsWith("⏲"))
    expect(notes.length).toBe(3)
    s.stop()
  })

  test("entries persist in the state store; recurring ones skip runs missed while down", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const clock = new FakeClock(FRI_10)
    const ran: string[] = []
    const run = async (c: string) => {
      ran.push(c)
      return undefined
    }
    const a = new Scheduler(h.rt, run, clock)
    a.add("every weekday 9:00", "/recipe triage new issues")
    a.add("in 5m", "/team")
    a.stop()
    // the daemon is down for a week
    clock.t = FRI_10 + 7 * 24 * 60 * MIN
    const b = new Scheduler(h.rt, run, clock)
    expect(b.list().length).toBe(2)
    await Bun.sleep(5)
    // the missed one-off runs once at start; the weekday one waits for the next 9:00
    expect(ran).toEqual(["/team"])
    expect(local(b.list()[0]?.nextAt)).toEqual([1, 9, 0])
    expect(scheduleLines(b)[0]).toContain("every weekday 9:00")
    b.stop()
  })
})

describe("/schedule and /after", () => {
  test("from a phone: the scheduled command must itself be one a phone may run, then and when it fires", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const clock = new FakeClock(FRI_10)
    startScheduler(h.rt, clock)
    await h.rt.spawn({ adapter: "fake", name: "w", prompt: "work" })
    h.rt.config.remote.commands = [...h.rt.config.remote.commands, "schedule", "after", "label"]
    const refused = (p: Promise<unknown>) =>
      p.then(
        () => "",
        (e: Error) => e.message,
      )
    expect(await refused(handleInput(h.rt, '/schedule "in 1m" /yolo', { origin: "remote" }))).toMatch(/isn't allowed from a phone/)
    expect(await refused(handleInput(h.rt, "/after w /yolo", { origin: "remote" }))).toMatch(/isn't allowed from a phone/)
    // nested: the inner /schedule is allowed, the /yolo it would schedule is not
    await handleInput(h.rt, '/schedule "in 1m" /schedule "in 1m" /yolo', { origin: "remote" })
    expect(startScheduler(h.rt).list()).toMatchObject([{ origin: "remote" }])
    clock.advance(2 * MIN)
    await Bun.sleep(10)
    expect(startScheduler(h.rt).list().length).toBe(0)
    expect(h.rt.autonomy).not.toBe("yolo")
    // allowed when added, no longer when it fires: refused then
    await handleInput(h.rt, '/schedule "in 1m" /label w later', { origin: "remote" })
    h.rt.config.remote.commands = h.rt.config.remote.commands.filter((c) => c !== "label")
    clock.advance(2 * MIN)
    await Bun.sleep(10)
    expect(h.rt.findAgent("w")?.info.label).toBeUndefined()
    // the same typed in the terminal is fine
    expect((await handleInput(h.rt, '/schedule "in 1m" /yolo')).output).toContain("/yolo")
  })

  test("/after runs its command when that agent reports", async () => {
    const h = harness()
    runtimes.push(h.rt)
    startScheduler(h.rt, new FakeClock(FRI_10))
    await h.rt.spawn({ adapter: "fake", name: "w", prompt: "work" })
    const r = await handleInput(h.rt, "/after w /label w reviewed")
    expect(r.output).toContain("when w reports → /label w reviewed")
    expect((await handleInput(h.rt, "/schedule list")).output).toContain("after w reports")
    endTurn(h.fake("w"), "done")
    await Bun.sleep(20)
    expect(h.rt.findAgent("w")?.info.label).toBe("reviewed")
    expect((await handleInput(h.rt, "/schedule list")).output).toContain("nothing scheduled")
  })

  test("/after a dispatched worker waits for its result, not just its turn", async () => {
    const h = harness()
    runtimes.push(h.rt)
    startScheduler(h.rt, new FakeClock(FRI_10))
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    await handleInput(h.rt, "/after w /label w next")
    // still waiting on its background job: held back (nudged), not a report
    endTurn(h.fake("w"), "Waiting for the test run to finish.")
    await Bun.sleep(20)
    expect(h.rt.findAgent("w")?.info.label).toBeUndefined()
    endTurn(h.fake("w"), "All tests pass.")
    await Bun.sleep(30)
    expect(h.rt.findAgent("w")?.info.label).toBe("next")
  })

  test("/schedule with a quoted time runs at that time; /schedule cancel", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const clock = new FakeClock(Date.now())
    startScheduler(h.rt, clock)
    await h.rt.spawn({ adapter: "fake", name: "w" })
    const r = await handleInput(h.rt, '/schedule "in 10m" /label w later')
    expect(r.output).toMatch(/^s\d+: once at .* → \/label w later/)
    const other = await handleInput(h.rt, "/schedule every 2h /agents")
    const id = /^(s\d+)/.exec(other.output ?? "")?.[1] as string
    expect((await handleInput(h.rt, `/schedule cancel ${id}`)).output).toBe(`cancelled ${id}`)
    clock.advance(10 * MIN)
    await Bun.sleep(10)
    expect(h.rt.findAgent("w")?.info.label).toBe("later")
    await expect(handleInput(h.rt, "/schedule whenever /agents")).rejects.toThrow("usage")
  })
})

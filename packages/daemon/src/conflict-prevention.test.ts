import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "./daemon.ts"
import { git, parseHunks } from "./git.ts"

// real git worktrees: slow machines need more than the 5s default
setDefaultTimeout(60_000)

let d: Daemon
let root: string

async function until(pred: () => boolean, ms = 15_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(15)
  }
}

const TEN = `${Array.from({ length: 10 }, (_, i) => `export const v${i + 1} = ${i + 1}`).join("\n")}\n`
/** TEN with some lines replaced (1-based). */
const edit = (lines: Record<number, string>) =>
  `${TEN.trimEnd()
    .split("\n")
    .map((l, i) => lines[i + 1] ?? l)
    .join("\n")}\n`

/** A mock worker kept busy (a very slow turn), so prevention applies. */
async function busyWorker(name: string) {
  const info = await d.runtime.spawn({ adapter: "mock", name, prompt: "work on it", options: { speed: 500 } })
  await until(() => d.runtime.agents.get(info.agentId)?.busy === true)
  return { id: info.agentId, path: d.runtime.state.workspaces.get(info.agentId)!.path }
}

const leadId = () => d.runtime.orchestrator()!.info.agentId
const toLead = (text: string) => d.runtime.state.bus.some((m) => m.from === "baton" && m.to === leadId() && m.body.includes(text))
const steersTo = (id: string) => d.runtime.state.bus.filter((m) => m.from === "baton" && m.to === id && m.delivery === "steer")
const waitingOn = (id: string) => d.runtime.state.agents.get(id)?.waitingOn?.agentId

/** w1 edits `file` first, then w2: both changed the given lines. */
async function collide(file: string, a: { id: string; path: string }, b: { id: string; path: string }, la: Record<number, string>, lb: Record<number, string>) {
  writeFileSync(join(a.path, file), edit(la))
  await d.runtime.collab.refresh(a.id)
  await Bun.sleep(5) // a later first edit
  writeFileSync(join(b.path, file), edit(lb))
  await d.runtime.collab.refresh(b.id)
}

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  root = mkdtempSync(join(tmpdir(), "baton-prevent-"))
  await git(root, ["init", "-q", "-b", "main"])
  for (const f of ["one.ts", "two.ts", "three.ts", "four.ts", "five.ts", "six.ts", "seven.ts"]) writeFileSync(join(root, f), TEN)
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  await d.runtime.ensureOrchestrator()
})

afterAll(async () => {
  await d?.stop()
})

describe("parseHunks", () => {
  test("zero-context hunks: base start, count and the +/- lines", () => {
    const patch = ["diff --git a/x b/x", "index 1..2 100644", "--- a/x", "+++ b/x", "@@ -3 +3 @@", "-old", "+new", "@@ -7,0 +8,2 @@ ctx", "+a", "+b"].join("\n")
    expect(parseHunks(patch)).toEqual([
      { start: 3, count: 1, lines: ["-old", "+new"] },
      { start: 7, count: 0, lines: ["+a", "+b"] },
    ])
  })
})

describe("conflict prevention", () => {
  test("same lines: the later editor is steered and waits, the lead gets both hunks; merging the first syncs and resumes it", async () => {
    const w1 = await busyWorker("p1")
    const w2 = await busyWorker("p2")
    await collide("one.ts", w1, w2, { 3: "export const v3 = 'p1'" }, { 3: "export const v3 = 'p2'" })
    await until(() => waitingOn(w2.id) === w1.id)
    expect(waitingOn(w1.id)).toBeUndefined()
    expect(d.runtime.collab.pausedOn(w2.id)).toBe(w1.id)
    // the yielding worker is told where, why and to wait
    const steer = steersTo(w2.id).at(-1)!
    expect(steer.body).toContain("Stop editing one.ts line 3: p1 is changing the same code")
    expect(steer.body).toContain("wait")
    expect(steersTo(w1.id)).toHaveLength(0)
    // the lead: both overlapping hunks and the options
    await until(() => toLead("are changing the same lines"))
    const note = d.runtime.state.bus.findLast((m) => m.to === leadId() && m.body.includes("same lines"))!.body
    expect(note).toContain("I paused p2")
    expect(note).toContain("+export const v3 = 'p1'")
    expect(note).toContain("+export const v3 = 'p2'")
    expect(note).toContain("sync")

    // merge the first: the second is synced (conflict markers handed over) and resumed
    const r = await d.runtime.collab.merge(w1.id)
    expect(r.status).toBe("merged")
    expect(readFileSync(join(root, "one.ts"), "utf8")).toContain("'p1'")
    await until(() => waitingOn(w2.id) === undefined)
    expect(d.runtime.collab.pausedOn(w2.id)).toBeUndefined()
    expect(readFileSync(join(w2.path, "one.ts"), "utf8")).toContain("<<<<<<<")
    await until(() => d.runtime.state.bus.some((m) => m.to === w2.id && m.body.includes("is merged into your worktree with conflict markers")))
    expect(toLead("Resumed p2")).toBe(true)
    await d.runtime.kill(w1.id)
    await d.runtime.kill(w2.id)
  })

  test("same file, different regions: nobody is paused", async () => {
    const a = await busyWorker("r1")
    const b = await busyWorker("r2")
    await collide("two.ts", a, b, { 1: "export const v1 = 'r1'" }, { 9: "export const v9 = 'r2'" })
    await Bun.sleep(300)
    expect(d.runtime.state.workspaces.get(b.id)!.files.map((f) => f.path)).toEqual(["two.ts"])
    expect(waitingOn(a.id)).toBeUndefined()
    expect(waitingOn(b.id)).toBeUndefined()
    expect(steersTo(a.id)).toHaveLength(0)
    expect(steersTo(b.id)).toHaveLength(0)
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("adjacent lines (a merge conflict, but no shared line): predicted in state only — not paused, the lead isn't alarmed", async () => {
    const a = await busyWorker("j1")
    const b = await busyWorker("j2")
    await collide("three.ts", a, b, { 4: "export const v4 = 'j1'" }, { 5: "export const v5 = 'j2'" })
    await until(() => (d.runtime.state.workspaces.get(b.id)?.conflicts.length ?? 0) > 0)
    await Bun.sleep(200)
    expect(toLead("j2 and j1 both changed three.ts") || toLead("j1 and j2 both changed three.ts")).toBe(false)
    expect(waitingOn(b.id)).toBeUndefined()
    expect(steersTo(b.id)).toHaveLength(0)
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("the change stops overlapping: the paused worker resumes without a merge", async () => {
    const a = await busyWorker("o1")
    const b = await busyWorker("o2")
    await collide("four.ts", a, b, { 2: "export const v2 = 'o1'" }, { 2: "export const v2 = 'o2'" })
    await until(() => waitingOn(b.id) === a.id)
    // o1 backs its change out
    writeFileSync(join(a.path, "four.ts"), TEN)
    await d.runtime.collab.refresh(a.id)
    await until(() => waitingOn(b.id) === undefined)
    await until(() => d.runtime.state.bus.some((m) => m.to === b.id && m.body.includes("no longer overlaps")))
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("a file claim decides who yields, whoever edited first", async () => {
    const a = await busyWorker("c1")
    const b = await busyWorker("c2")
    // c2 holds the claim but edits later: c1 yields
    expect(d.runtime.collab.claim(b.id, ["five.ts"]).ok).toBe(true)
    await collide("five.ts", a, b, { 6: "export const v6 = 'c1'" }, { 6: "export const v6 = 'c2'" })
    await until(() => waitingOn(a.id) === b.id)
    expect(waitingOn(b.id)).toBeUndefined()
    expect(d.runtime.collab.pickYielder(a.id, leadId(), ["five.ts"]).yielder).toBe(a.id) // never the lead
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("an adapter that can't steer: queued, and the turn interrupted with conflict_interrupt", async () => {
    const ws = d.runtime.config.workspace
    ws.conflict_interrupt = true
    try {
      const a = await busyWorker("n1")
      const b = await busyWorker("n2")
      const rt = d.runtime.agents.get(b.id)!
      rt.caps = { ...rt.caps, steer: false }
      await collide("six.ts", a, b, { 8: "export const v8 = 'n1'" }, { 8: "export const v8 = 'n2'" })
      await until(() => waitingOn(b.id) === a.id)
      // the turn is cut short; the message then reaches it as its next prompt
      await until(() => d.runtime.store.query({ runId: d.runtime.runId, types: ["turn.interrupted"] }).some((e) => e.agentId === b.id))
      await d.runtime.kill(a.id)
      await d.runtime.kill(b.id)
    } finally {
      ws.conflict_interrupt = false
    }
  })

  test('"warn" tells the lead only; "off" keeps the plain prediction', async () => {
    const ws = d.runtime.config.workspace
    ws.conflict_prevention = "warn"
    try {
      const a = await busyWorker("m1")
      const b = await busyWorker("m2")
      await collide("seven.ts", a, b, { 10: "export const v10 = 'm1'" }, { 10: "export const v10 = 'm2'" })
      await until(() => toLead("Nobody was paused (conflict_prevention = warn)"))
      expect(waitingOn(b.id)).toBeUndefined()
      expect(steersTo(b.id)).toHaveLength(0)
      await d.runtime.kill(a.id)
      await d.runtime.kill(b.id)

      ws.conflict_prevention = "off"
      const c = await busyWorker("f1")
      const e = await busyWorker("f2")
      await collide("seven.ts", c, e, { 1: "export const v1 = 'f1'" }, { 1: "export const v1 = 'f2'" })
      await until(() => toLead("f2 and f1 both changed seven.ts") || toLead("f1 and f2 both changed seven.ts"))
      expect(waitingOn(e.id)).toBeUndefined()
      expect(steersTo(e.id)).toHaveLength(0)
      expect(toLead("are changing the same lines (seven.ts line 1)")).toBe(false)
      await d.runtime.kill(c.id)
      await d.runtime.kill(e.id)
    } finally {
      ws.conflict_prevention = "pause"
    }
  })
})

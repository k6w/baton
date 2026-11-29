import { expect, test } from "bun:test"
import { type FeedItem, RunState } from "@batonsh/kernel"
import type { AgentView, BusMessageView } from "@batonsh/protocol"
import { loadTheme } from "@batonsh/themes"
import { clippedMessages, latestResult, resultsByAgent } from "./full-result.ts"
import { renderFeed } from "./lines.ts"

const t = loadTheme("github-dark")
const rows = (items: FeedItem[]) =>
  renderFeed(items, {
    theme: t,
    width: 100,
    look: "claude",
    showThoughts: false,
    maxDiffLines: 10,
    maxOutputLines: 10,
    who: (n: string) => ({ name: n, color: t.text }),
  }).map((l) => l.segs.map((s) => s.text).join(""))

const msg = (id: string, sec: number, from: string, kind: BusMessageView["kind"], extra: Partial<BusMessageView> = {}): BusMessageView => ({
  messageId: id,
  ts: sec * 1000,
  from,
  to: "lead",
  kind,
  body: `${kind} from ${from}`,
  delivery: "queue",
  ...extra,
})

function run() {
  const r = new RunState()
  for (const [agentId, name] of [
    ["a1", "w1"],
    ["a2", "w2"],
  ] as const)
    r.agents.set(agentId, { agentId, name, status: "idle" } as unknown as AgentView)
  r.bus.push(
    msg("m1", 1, "a1", "result", { resultId: "w1-1" }),
    msg("m2", 2, "a2", "chat", { omitted: 9000 }),
    msg("m3", 3, "a2", "result", { resultId: "w2-1", omitted: 40_000 }),
    msg("m4", 4, "a1", "result", { resultId: "w1-2" }),
  )
  return r
}

test("latestResult: the newest result, or the newest of one agent; none for an unknown agent", () => {
  const r = run()
  expect(latestResult(r)?.messageId).toBe("m4")
  expect(latestResult(r, "w2")).toEqual({ messageId: "m3", resultId: "w2-1", from: "a2", ts: 3000 })
  expect(latestResult(r, "@w1")?.resultId).toBe("w1-2")
  expect(latestResult(r, "nobody")).toBeUndefined()
  expect(latestResult(new RunState())).toBeUndefined()
})

test("the palette lists each agent's newest result and the clipped plain messages", () => {
  const r = run()
  expect(resultsByAgent(r).map((x) => x.resultId)).toEqual(["w1-2", "w2-1"])
  expect(clippedMessages(r).map((x) => x.messageId)).toEqual(["m2"])
})

test("a clipped card says how much was cut and how to open the full text", () => {
  const base = { kind: "bus", from: "w1", to: "lead", body: "result ok\nlong…", direction: "in", ts: 1 } as const
  const clipped: FeedItem = { ...base, id: "b1", messageId: "m1", resultId: "w1-1", omitted: 12_340 }
  const out = rows([clipped])
  expect(out.join("\n")).toContain("12,340 chars clipped — /result w1 (alt+o) opens the full text")
  expect(rows([{ ...base, id: "b2" }]).join("\n")).not.toContain("clipped")
})

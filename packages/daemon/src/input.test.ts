/**
 * The user's input after the lead's CLI cancelled a wait_for_results: no wait is live, so the
 * message must go to the running session (a steer), not into the dead wait's unread reply.
 */
import { afterEach, describe, expect, test } from "bun:test"
import type { BatonEvent } from "@batonsh/protocol"
import { until, type WaitRig, waitRig } from "./fixtures/wait-lead.ts"

let rig: WaitRig | undefined
afterEach(async () => {
  await rig?.stop()
  rig = undefined
})

describe("input after a cancelled wait", () => {
  test("is steered into the lead's live turn, not delivered via the cancelled wait", async () => {
    rig = await waitRig()
    const r = rig
    const ac = new AbortController()
    const first = r.wait({ signal: ac.signal, progress: true }).catch(() => "cancelled")
    await until(() => r.waiters() === 1)
    ac.abort("user pressed esc")
    await first
    await Bun.sleep(100)
    const res = await r.client.submit("still there?")
    const id = res.inputIds?.[0]
    await until(() => r.steers.length > 0)
    expect(r.steers.map((s) => s.text)).toEqual(["still there?"])
    const via = r.events.filter((e): e is BatonEvent<"input.delivered"> => e.type === "input.delivered" && e.data.inputId === id).map((e) => e.data.via)
    expect(via).not.toContain("wait")
  })
})

/**
 * wait_for_results over real MCP HTTP: the user's message typed while the lead waits (client.submit,
 * the TUI's path) must come back in the lead's live wait — also after the lead's CLI cancelled an
 * earlier wait (Esc, tool timeout) whose HTTP stream it leaves open.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { until, type WaitRig, waitRig } from "./fixtures/wait-lead.ts"

let rig: WaitRig | undefined
afterEach(async () => {
  await rig?.stop()
  rig = undefined
})

describe("wait_for_results and the user's message", () => {
  for (const progress of [false, true])
    test(`a live wait returns at once with what the user typed (progress token: ${progress})`, async () => {
      rig = await waitRig()
      const r = rig
      const t0 = Date.now()
      const wait = r.wait({ progress })
      await until(() => r.waiters() === 1)
      await r.client.submit("how is it going?")
      const text = await wait
      expect(Date.now() - t0).toBeLessThan(5000)
      expect(text).toContain("how is it going?")
      expect(text).toContain("returned early because the user sent you a message")
    })

  for (const progress of [false, true])
    test(`a wait the client cancelled doesn't swallow the message meant for the next wait (progress token: ${progress})`, async () => {
      rig = await waitRig()
      const r = rig
      const ac = new AbortController()
      const first = r.wait({ signal: ac.signal, progress }).catch((e: unknown) => `cancelled: ${e}`)
      await until(() => r.waiters() === 1)
      // the CLI cancels (notifications/cancelled) but keeps the call's HTTP stream open
      ac.abort("user pressed esc")
      expect(await first).toContain("cancelled")
      await until(() => r.waiters() === 0)
      const second = r.wait({ progress })
      await until(() => r.waiters() === 1)
      await r.client.submit("are you there?")
      const text = await Promise.race([second, Bun.sleep(3000).then(() => "(second wait never returned)")])
      expect(text).toContain("are you there?")
    })
})

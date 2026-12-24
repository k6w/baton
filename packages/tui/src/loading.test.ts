import { expect, test } from "bun:test"
import type { BatonEvent } from "@batonsh/protocol"
import { LiveRun } from "@batonsh/sdk"
import { followLoading, isNews } from "./loading.ts"

const fakeUi = () => {
  const toasts: [string, string | undefined][] = []
  const loading: (number | undefined)[] = []
  const ui = { toast: (t: string, level?: string) => toasts.push([t, level]), setLoading: (n: number | undefined) => loading.push(n), bump: () => {} }
  return { ui: ui as never, toasts, loading }
}
const ev = (seq: number, type = "permission.requested", extra = {}) =>
  ({ id: `e${seq}`, seq, ts: seq, runId: "r", agentId: "a", type, data: {}, ...extra }) as BatonEvent

test("a replay that fails is reported, not shown as an empty conversation", async () => {
  const { ui, toasts, loading } = fakeUi()
  let loaded = 0
  followLoading(ui, { caughtUp: false, ready: Promise.reject(new Error("log unreadable")) }, () => loaded++)
  await Bun.sleep(1)
  expect(toasts).toEqual([["couldn't load the conversation: log unreadable", "error"]])
  expect(loading).toEqual([0, undefined])
  expect(loaded).toBe(1)
})

test("a replay that works says nothing", async () => {
  const { ui, toasts, loading } = fakeUi()
  followLoading(ui, { caughtUp: false, ready: Promise.resolve() }, () => {})
  await Bun.sleep(1)
  expect(toasts).toEqual([])
  expect(loading).toEqual([0, undefined])
})

test("while the past comes in, only what happened after attaching is news", () => {
  const { ui } = fakeUi()
  const live = new LiveRun(undefined as never)
  live.replayTo = 10
  const news = (e: BatonEvent) => isNews(ui, live, e)
  expect(news(ev(4))).toBe(false)
  expect(news(ev(10))).toBe(false)
  // an approval asked for meanwhile
  expect(news(ev(11))).toBe(true)
  // every viewer would be announced
  expect(news(ev(12, "run.presence"))).toBe(false)
  live.caughtUp = true
  expect(news(ev(13, "run.presence"))).toBe(true)
})

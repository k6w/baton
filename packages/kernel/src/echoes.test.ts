import { expect, test } from "bun:test"
import { collapseEchoes, relayBodies } from "./echoes.ts"
import type { FeedItem } from "./projection.ts"

const notice =
  "reviewer-1 is blocked waiting for approval — it asks to: Bash(git diff --stat). Only the user can answer it (approvals inbox): tell them, or interrupt / reassign the task."
const card = (body: string, from = "baton", ts = 1000): FeedItem => ({ kind: "bus", id: `b${ts}`, from, to: "lead", body, direction: "in", ts })
const relay = (text: string, ts = 1001): FeedItem => ({ kind: "user", id: `u${ts}`, text, ts })
const say = (text: string, ts = 1002): FeedItem => ({ kind: "message", id: `m${ts}`, role: "assistant", text, done: true, ts })
const reply = "\n\n(Reply with the baton send_message tool, to: \"baton\" — only if there's something to say: don't answer thanks or acknowledgments.)"

test("a notice shows once: its relay prompt and the lead's 'x reports:' echo are dropped", () => {
  const items = [card(notice), relay(`[baton] Message from baton:\n${notice}${reply}`), say(`baton reports: ${notice}`)]
  expect(collapseEchoes(items).map((i) => i.kind)).toEqual(["bus"])
})

test("a result card isn't repeated by 'x reports: result ok', but a real answer stays", () => {
  const body = "result ok (+2 −2)\nDone."
  const items = [card(body, "w1"), relay(`[baton] Result from opencode-1:\n${body}${reply}`), say("opencode-1 reports: result ok (+2 −2)")]
  expect(collapseEchoes(items).map((i) => i.kind)).toEqual(["bus"])
  const answered = [card(body, "w1"), say("opencode-1 is done; merging its change now.")]
  expect(collapseEchoes(answered)).toHaveLength(2)
})

test("batched relays drop only when every message in them is shown; anything else stays", () => {
  const batch = `[baton] 2 messages:\n\n— from a (result):\nfirst\n\n— from b (chat):\nsecond line\nmore${reply}`
  expect(relayBodies(batch)).toEqual(["first", "second line\nmore"])
  expect(collapseEchoes([card("first"), card("second line\nmore", "b", 1001), relay(batch, 1002)])).toHaveLength(2)
  expect(collapseEchoes([card("first"), relay(batch, 1002)])).toHaveLength(2)
  // the user's own prompts and relays without a card (e.g. trimmed away) are kept
  expect(collapseEchoes([relay("fix the typo"), relay(`[baton] Message from x:\nhi${reply}`, 1003)])).toHaveLength(2)
  // a card from long ago doesn't swallow a new, identical notice
  expect(collapseEchoes([card(notice, "baton", 0), relay(`[baton] Message from baton:\n${notice}`, 11 * 60_000)])).toHaveLength(2)
})

/**
 * Questions to the user (question.requested → question.answered): always the user's to answer,
 * whatever the autonomy level; answered over the control API and the web view; rebuilt from the log.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { attentionItems, RunState } from "@batonsh/kernel"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { ensureRemote, type RemoteServer, remoteSecrets, stopRemote } from "./remote.ts"

let d: Daemon
let web: RemoteServer
let token: string
let client: BatonClient

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-q-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "q.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  web = ensureRemote(d.runtime)
  token = remoteSecrets(d.runtime.projectRoot).token
  client = await BatonClient.open(d.socketPath, "test")
})

afterAll(async () => {
  client?.close()
  stopRemote(d.runtime)
  await d?.stop()
})

const api = (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${web.port}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", "x-baton-user": "ana" },
    body: JSON.stringify(body),
  })

async function until<T>(f: () => T | undefined | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = f()
    if (v) return v
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(5)
  }
}

const openQuestion = (agentId: string, not?: string) =>
  until(() => [...d.runtime.state.questions.values()].find((q) => q.agentId === agentId && q.requestId !== not))
const answered = (requestId: string) =>
  d.runtime.store.query({ runId: d.runtime.runId, types: ["question.answered"] }).find((e) => e.type === "question.answered" && e.data.requestId === requestId)
const said = (agentId: string, text: string) => d.runtime.state.feed(agentId).items.find((i) => i.kind === "message" && i.text.includes(text))

describe("questions", () => {
  test("asked even in yolo; answered over the control API; the agent gets the answers", async () => {
    await d.runtime.setAutonomy("yolo")
    const w = await d.runtime.spawn({ adapter: "mock", name: "asker", options: { speed: 0, steps: ["ask"] } })
    await d.runtime.promptAgent(w.agentId, "pick a theme approach")
    const q = await openQuestion(w.agentId)
    expect(q.questions.map((x) => x.header)).toEqual(["Approach", "Screens"])
    // nobody but the user decides it: no policy answer arrives
    await Bun.sleep(30)
    expect(d.runtime.state.questions.has(q.requestId)).toBe(true)
    expect(d.runtime.state.agents.get(w.agentId)?.status).toBe("awaiting_approval")
    expect(attentionItems(d.runtime.state)[0]).toMatchObject({ kind: "question", requestId: q.requestId })

    // a client that connects now rebuilds the open question by replaying the log
    const replay = new RunState()
    for (const e of d.runtime.store.query({ runId: d.runtime.runId })) replay.apply(e)
    expect(replay.questions.get(q.requestId)?.questions).toHaveLength(2)

    const q1 = q.questions[0]!.question
    const q2 = q.questions[1]!.question
    await client.answerQuestion(w.agentId, q.requestId, { [q1]: "CSS variables", [q2]: "Login, Settings", "not asked": "x" })
    expect(d.runtime.state.questions.has(q.requestId)).toBe(false)
    const done = answered(q.requestId)
    expect(done?.type === "question.answered" && done.data).toMatchObject({ by: "user", answers: { [q1]: "CSS variables", [q2]: "Login, Settings" } })
    // the agent used them
    await until(() => said(w.agentId, "going with: CSS variables · Login, Settings"))
    const card = d.runtime.state.feed(w.agentId).index.get(q.requestId)
    expect(card?.kind === "question" && card.answers?.[q1]).toBe("CSS variables")
    // answering twice fails clearly
    // (not `expect().rejects`: Bun can stop serving the named pipe the reply comes back on)
    const err = await client.answerQuestion(w.agentId, q.requestId, { [q1]: "x" }).then(
      () => new Error("expected the call to fail"),
      (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
    )
    expect(err.message).toContain("no pending question")
    await d.runtime.setAutonomy("normal")
  })

  test("web view: the question is in the inbox and the feed; /api/answer answers it, decline sends cancelled", async () => {
    const w = await d.runtime.spawn({ adapter: "mock", name: "asker2", options: { speed: 0, steps: ["ask", "ask"] } })
    await d.runtime.promptAgent(w.agentId, "go")
    const q = await openQuestion(w.agentId)
    const view = (await (await fetch(`http://127.0.0.1:${web.port}/api/view`, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
      attention: { kind: string; requestId?: string; agentId?: string; questions?: unknown[] }[]
      feeds: Record<string, { k: string; id: string; open?: boolean }[]>
    }
    const item = view.attention.find((a) => a.requestId === q.requestId)
    expect(item).toMatchObject({ kind: "question", agentId: w.agentId })
    expect(item?.questions).toHaveLength(2)
    expect(view.feeds[w.agentId]?.find((i) => i.id === q.requestId)).toMatchObject({ k: "question", open: true })

    expect((await api("/api/answer", { agentId: w.agentId, requestId: q.requestId })).status).toBe(400)
    const first = q.questions[0]!.question
    const r = await api("/api/answer", { agentId: w.agentId, requestId: q.requestId, answers: { [first]: "Keep it inline" } })
    expect(((await r.json()) as { ok: boolean }).ok).toBe(true)
    const card = d.runtime.state.feed(w.agentId).index.get(q.requestId)
    expect(card?.kind === "question" && card.resolved).toBe("answered by ana")

    // the second question: declined
    const q2 = await openQuestion(w.agentId, q.requestId)
    expect(((await (await api("/api/answer", { agentId: w.agentId, requestId: q2.requestId, decline: true })).json()) as { ok: boolean }).ok).toBe(true)
    const ev = answered(q2.requestId)
    expect(ev?.type === "question.answered" && ev.data.by).toBe("cancelled")
    await until(() => said(w.agentId, "best judgment"))
  })

  test("interrupting the agent cancels its open question", async () => {
    const w = await d.runtime.spawn({ adapter: "mock", name: "asker3", options: { speed: 0, steps: ["ask"] } })
    await d.runtime.promptAgent(w.agentId, "go")
    const q = await openQuestion(w.agentId)
    await d.runtime.interrupt(w.agentId)
    await until(() => !d.runtime.state.questions.has(q.requestId))
    const card = d.runtime.state.feed(w.agentId).index.get(q.requestId)
    expect(card?.kind === "question" && card.resolved).toBe("declined")
  })

  test("the lead hears that a worker waits on the user", async () => {
    if (!d.runtime.orchestrator()) await d.runtime.spawn({ adapter: "mock", isOrchestrator: true, options: { speed: 0 } })
    const leadId = d.runtime.orchestrator()!.info.agentId
    const w = await d.runtime.spawn({ adapter: "mock", name: "asker4", options: { speed: 0, steps: ["ask"] } })
    await d.runtime.promptAgent(w.agentId, "go")
    await openQuestion(w.agentId)
    await until(() => d.runtime.state.bus.find((m) => m.to === leadId && m.body.includes("asker4") && m.body.includes("answer a question")))
  })
})

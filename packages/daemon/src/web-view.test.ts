import { describe, expect, test } from "bun:test"
import { EventStore, RunState } from "@batonsh/kernel"
import { formatReviewBlock, reviewAddressed, reviewDiffLines, reviewHash, reviewLocation, reviewSelect } from "@batonsh/protocol"
import { REMOTE_PAGE } from "./remote-page.ts"
import { buildView, contextOf, describeTool, memoryPanel, parseRelay, planEntriesOf, shortenPaths, stripAnsi, webItem } from "./web-view.ts"

// shapes taken from a real project's event log
const WT = "C:\\Users\\me\\.local\\state\\baton\\worktrees\\trading-bot-b285159c\\codex-6"

describe("tool calls in words", () => {
  const d = (name: string, title: string, input?: unknown) => describeTool({ name, title, input }, "C:\\Users\\me\\Desktop\\trading-bot")

  test("Claude's tools", () => {
    expect(d("Bash", "Bash(cd /c/x; uv run pytest -q)")).toEqual({ verb: "Run", target: "cd /c/x; uv run pytest -q" })
    expect(d("Read", "Read(C:/Users/me/Desktop/trading-bot/src/tradebot/data/events.py)")).toEqual({ verb: "Read", target: "src/tradebot/data/events.py" })
    expect(d("Write", "Write(tests/unit/engine/test_demo_mode.py)")).toEqual({ verb: "Write", target: "tests/unit/engine/test_demo_mode.py" })
    expect(d("Edit", "Update(docs/research/SMART_MONEY.md)")).toEqual({ verb: "Edit", target: "docs/research/SMART_MONEY.md" })
    expect(d("WebSearch", "WebSearch(ccxt python async websocket)")).toEqual({ verb: "Search the web", target: "ccxt python async websocket" })
    expect(d("WebFetch", "Fetch(https://arxiv.org/abs/1904.09950)")).toEqual({ verb: "Fetch", target: "https://arxiv.org/abs/1904.09950" })
    expect(d("Grep", "Grep(OrderUpdate\\( in src/tradebot)")).toEqual({ verb: "Search", target: "OrderUpdate\\( in src/tradebot" })
  })

  test("Codex: worktree paths, wrapped PowerShell, file counts", () => {
    expect(d("apply_patch", `Edit ${WT}\\scripts\\fetch_sources.py`)).toEqual({ verb: "Edit", target: "scripts\\fetch_sources.py" })
    expect(d("shell_edit", "Edit 2 files")).toEqual({ verb: "Edit", target: "2 files" })
    expect(d("shell", `"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'Get-ChildItem src'`)).toEqual({
      verb: "Run",
      target: "Get-ChildItem src",
    })
    expect(d("PowerShell", "PowerShell", { command: "git status --short" })).toEqual({ verb: "Run", target: "git status --short" })
  })

  test("Baton's own calls are coordination; other MCP tools say their server", () => {
    expect(d("mcp__baton__wait_for_results", "baton - wait_for_results (MCP)")).toEqual({ verb: "Wait for results", coord: true })
    expect(d("mcp__baton__submit_review", "baton.submit_review")).toEqual({ verb: "Review", coord: true })
    expect(d("mcp__github__create_issue", "github - create_issue (MCP)")).toEqual({ verb: "create issue", target: "github" })
    expect(d("acceptance", "Acceptance: uv run pytest -q")).toEqual({ verb: "Check", target: "uv run pytest -q" })
  })
})

describe("messages relayed between agents", () => {
  test("a result: outcome, lines changed, acceptance, unmerged work — without the instructions for the agent", () => {
    const r = parseRelay(
      '[message from claude-4]\n[baton] Result from claude-4:\nresult ok (+12 −5)\nNow the tests.\nacceptance ✓ `uv run pytest -q` passed\n[changes are in claude-4\'s own worktree — call merge("claude-4") to bring them into the project]\n\n(Reply with the baton send_message tool, to: "claude-4" — only if there\'s something to say: don\'t answer thanks or acknowledgments.)',
    )
    expect(r.handoffs).toEqual([
      {
        from: "claude-4",
        kind: "result",
        outcome: "ok",
        diff: { added: 12, removed: 5 },
        text: "Now the tests.",
        checks: [{ command: "uv run pytest -q", ok: true }],
        unmerged: true,
      },
    ])
  })

  test("several messages at once, and a failed check with its output", () => {
    const r = parseRelay(
      "[baton] 2 messages:\n\n— from claude-39 (chat):\nheads-up: adding AuthConfig\n\n— from codex-2 (result):\nresult failed\ntests broke\nacceptance ✗ `npm test` still failing (exit 1):\nFAIL a.test.ts\n\n(Reply with the baton send_message tool where needed — don't answer thanks or acknowledgments.)",
    )
    expect(r.handoffs?.map((h) => [h.from, h.kind, h.outcome ?? "", h.text])).toEqual([
      ["claude-39", "chat", "", "heads-up: adding AuthConfig"],
      ["codex-2", "result", "failed", "tests broke"],
    ])
    expect(r.handoffs?.[1]?.checks).toEqual([{ command: "npm test", ok: false, detail: "still failing (exit 1)\nFAIL a.test.ts" }])
  })

  test("a prompt from you stays text", () => {
    expect(parseRelay("add tests for the parser")).toEqual({ from: undefined, text: "add tests for the parser" })
  })
})

test("paths and escape codes", () => {
  expect(shortenPaths(`kept in ${WT} (branch x)`, undefined)).toBe("kept in  (branch x)")
  // only Baton's own worktrees, and only the whole project root
  expect(shortenPaths("see src/worktrees/foo/bar/baz.ts", undefined)).toBe("see src/worktrees/foo/bar/baz.ts")
  expect(shortenPaths("https://github.com/acme/worktrees/blob/main/README.md", undefined)).toBe("https://github.com/acme/worktrees/blob/main/README.md")
  expect(shortenPaths("/home/me/app/src/a.ts /home/me/app-old/b.ts", "/home/me/app")).toBe("src/a.ts /home/me/app-old/b.ts")
  const t = Date.now()
  shortenPaths(`${"/a".repeat(20000)} ${WT}\\x`, "/home/me/app")
  expect(Date.now() - t).toBeLessThan(300)
  expect(shortenPaths("C:\\Users\\me\\proj\\src\\a.ts and C:/Users/me/proj/b.ts", "C:\\Users\\me\\proj")).toBe("src\\a.ts and b.ts")
  expect(stripAnsi("\u001b[32m✓ ok\u001b[0m\rprogress")).toBe("✓ ok\nprogress")
})

describe("the view", () => {
  function run() {
    const store = new EventStore()
    const st = new RunState()
    store.subscribe((e) => st.apply(e))
    const id = store.createRun("/p")
    store.append(id, { type: "run.started", data: { cwd: "/p", mode: "orchestrator" } })
    store.append(
      id,
      { type: "agent.spawned", data: { agentId: "o", name: "orchestrator", adapter: "claude", cwd: "/p", isOrchestrator: true } },
      { agentId: "o" },
    )
    store.append(id, { type: "agent.spawned", data: { agentId: "w", name: "codex-1", adapter: "codex", cwd: "/p" } }, { agentId: "w" })
    return { store, st, id }
  }

  test("feeds go out once per change, per connection", () => {
    const { store, st, id } = run()
    store.append(id, { type: "turn.started", data: { turnId: "t", prompt: "build it" } }, { agentId: "o" })
    const sent = new Map<string, number>()
    const push = () => {
      const versions = new Map<string, number>()
      const v = buildView(st, { sent, versions })
      for (const [k, n] of versions) sent.set(k, n)
      return v
    }
    const first = push()
    expect(Object.keys(first.feeds).sort()).toEqual(["o", "w"])
    expect(first.feeds.o?.[0]).toMatchObject({ k: "prompt", text: "build it" })
    expect(Object.keys(push().feeds)).toEqual([])
    store.append(id, { type: "message.completed", data: { messageId: "m", role: "assistant", text: "on it" } }, { agentId: "w" })
    expect(Object.keys(push().feeds)).toEqual(["w"])
    // a view that was built but never delivered doesn't count
    store.append(id, { type: "message.completed", data: { messageId: "m2", role: "assistant", text: "again" } }, { agentId: "w" })
    buildView(st, { sent, versions: new Map() })
    expect(Object.keys(push().feeds)).toEqual(["w"])
    // another connection gets everything
    expect(Object.keys(buildView(st, { sent: new Map() }).feeds).sort()).toEqual(["o", "w"])
  })

  test("pending messages: in the view until delivered, then a prompt in that agent's feed", () => {
    const { store, st, id } = run()
    const pend = (agentId: string, inputId: string, text: string, mode: "steer" | "queue") =>
      store.append(id, { type: "input.pending", data: { inputId, text, mode, author: "sam" } }, { agentId })
    pend("o", "i1", "steer it", "steer")
    pend("o", "i2", "then this", "queue")
    pend("o", "i3", "and this", "queue")
    pend("w", "i4", "use tabs", "queue")
    let v = buildView(st)
    expect(v.pending.map((p) => [p.id, p.mode, p.order, p.held, p.to, p.from])).toEqual([
      ["i1", "steer", undefined, false, undefined, "sam"],
      ["i2", "queue", 1, true, undefined, "sam"],
      ["i3", "queue", 2, true, undefined, "sam"],
      ["i4", "queue", 1, true, "codex-1", "sam"],
    ])
    store.append(id, { type: "input.cancelled", data: { inputId: "i3" } }, { agentId: "o" })
    store.append(id, { type: "input.delivered", data: { inputId: "i4", via: "prompt" } }, { agentId: "w" })
    v = buildView(st)
    expect(v.pending.map((p) => p.id)).toEqual(["i1", "i2"])
    expect(v.feeds.w?.at(-1)).toMatchObject({ k: "prompt", text: "use tabs", from: "sam" })
  })

  test("agents, the lead and heartbeat-free bus", () => {
    const { store, st, id } = run()
    store.append(id, { type: "bus.message", data: { messageId: "b1", from: "o", to: "w", kind: "heartbeat", body: "♥", delivery: "queue" } })
    store.append(id, { type: "bus.message", data: { messageId: "b2", from: "w", to: "o", kind: "result", body: "result ok (+1 −0)\ndone", delivery: "queue" } })
    const v = buildView(st)
    expect(v.lead?.name).toBe("orchestrator")
    expect(v.agents.map((a) => a.name)).toEqual(["codex-1"])
    expect(v.bus.map((m) => [m.from, m.to, m.h.outcome])).toEqual([["codex-1", "lead", "ok"]])
  })

  test("a feed item for each kind", () => {
    const ctx = { name: (x: string) => x }
    expect(webItem({ kind: "user", id: "u", text: '[baton] Team "x" is ready', ts: 1 }, ctx)[0]).toMatchObject({ k: "handoff", h: { kind: "system" } })
    expect(
      webItem(
        { kind: "tool", id: "t", toolKind: "execute", name: "Bash", title: "Bash(ls)", status: "completed", diffs: [], output: "\u001b[1ma\u001b[0m", ts: 1 },
        ctx,
      )[0],
    ).toMatchObject({ k: "tool", verb: "Run", target: "ls", output: "a" })
  })
})

describe("agent cards: to-dos and context, read defensively", () => {
  test("planEntries become a checklist; junk and missing fields are tolerated", () => {
    expect(planEntriesOf({})).toBeUndefined()
    expect(planEntriesOf({ planEntries: "nope" })).toBeUndefined()
    expect(planEntriesOf({ planEntries: [] })).toBeUndefined()
    expect(
      planEntriesOf({
        planEntries: [
          { content: "Read the styles", status: "completed" },
          { content: "Ask the user", status: "in_progress" },
          { content: "Write tests" },
          { status: "completed" },
          null,
          "Plain string entry",
        ],
      }),
    ).toEqual([
      { content: "Read the styles", status: "completed" },
      { content: "Ask the user", status: "in_progress" },
      { content: "Write tests", status: "pending" },
      { content: "Plain string entry", status: "pending" },
    ])
  })

  test("context: from contextPct (0–1 or 0–100) or tokens / limit, clamped; nothing when unknown", () => {
    expect(contextOf(undefined)).toBeUndefined()
    expect(contextOf({ input: 5 })).toBeUndefined()
    expect(contextOf({ contextPct: 0.4 })).toBe(0.4)
    expect(contextOf({ contextPct: 64 })).toBe(0.64)
    expect(contextOf({ contextTokens: 50_000, contextLimit: 200_000 })).toBe(0.25)
    expect(contextOf({ contextTokens: 300_000, contextLimit: 200_000 })).toBe(1)
    expect(contextOf({ contextTokens: 10, contextLimit: 0 })).toBeUndefined()
    expect(contextOf({ contextPct: Number.NaN })).toBeUndefined()
  })

  test("the view carries them on each agent", () => {
    const store = new EventStore()
    const s = new RunState()
    store.subscribe((e) => s.apply(e))
    const id = store.createRun("/p")
    store.append(id, { type: "agent.spawned", data: { agentId: "a", name: "claude-1", adapter: "claude", cwd: "/p" } }, { agentId: "a" })
    const a = s.agents.get("a") as unknown as { planEntries?: unknown; usage: Record<string, number> }
    a.planEntries = [{ content: "Ship it", status: "in_progress" }]
    a.usage.contextTokens = 100
    a.usage.contextLimit = 400
    const v = buildView(s)
    const card = v.agents.find((x) => x.id === "a")
    expect(card?.todos).toEqual([{ content: "Ship it", status: "in_progress" }])
    expect(card?.context).toBe(0.25)
    expect(card?.startedAt).toBeDefined()
  })
})

test("memoryPanel: pressure, helpers without the agent's CLI, sleepable only for idle workers with a process", () => {
  const MB = 1024 ** 2
  const GIB = 1024 ** 3
  const p = memoryPanel(
    {
      at: 1,
      free: 2 * GIB,
      total: 14 * GIB,
      minFreeGib: 1.5,
      daemon: 100 * MB,
      baton: 900 * MB,
      agents: [
        {
          agentId: "w",
          name: "w",
          status: "ready",
          rss: 800 * MB,
          count: 3,
          top: [
            { pid: 1, name: "claude", rss: 400 * MB, root: true },
            { pid: 2, name: "node", rss: 300 * MB },
            { pid: 3, name: "uv", rss: 100 * MB },
          ],
          history: [800 * MB],
        },
        { agentId: "lead", name: "lead", status: "ready", rss: 0, count: 1, top: [], history: [] },
        { agentId: "s", name: "s", status: "sleeping", rss: 0, count: 0, top: [], history: [], noProcess: true },
      ],
    },
    "lead",
  )
  expect(p.pressure).toBe("low")
  expect(p.agents[0]?.top).toEqual([
    { name: "node", rss: 300 * MB },
    { name: "uv", rss: 100 * MB },
  ])
  expect(p.agents.map((a) => a.sleepable)).toEqual([true, false, false])
  expect(memoryPanel({ at: 1, free: 1 * GIB, total: 14 * GIB, minFreeGib: 1.5, daemon: 0, baton: 0, agents: [] }).pressure).toBe("critical")
  expect(memoryPanel({ at: 1, free: 0, total: 14 * GIB, minFreeGib: 0, daemon: 0, baton: 0, agents: [] }).pressure).toBe("ok")
})

describe("diff review in the web view", () => {
  const embed = <T>(fn: T): T => new Function(`return (${String(fn)})`)() as T
  const PATCH =
    "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+more\ndiff --git a/b.ts b/b.ts\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+b\n"

  test("the review helpers run on their own in the page (no outside references)", () => {
    const lines = embed(reviewDiffLines)(PATCH)
    expect(lines).toEqual(reviewDiffLines(PATCH))
    expect(lines.map((l) => `${l.path}:${l.kind}:${l.n}`)).toEqual(["a.ts:ctx:1", "a.ts:del:2", "a.ts:add:2", "a.ts:add:3", "b.ts:add:1"])
    const c = { path: "a.ts", lines: lines.slice(2, 4), text: "one constant" }
    expect(embed(formatReviewBlock)([c], "and a test")).toBe(formatReviewBlock([c], "and a test"))
    expect(embed(reviewLocation)(c)).toBe("a.ts:2-3")
    expect(embed(reviewAddressed)(c, lines)).toBe(false)
    expect(embed(reviewHash)(PATCH)).toBe(reviewHash(PATCH))
    expect(reviewHash(PATCH)).not.toBe(reviewHash(`${PATCH} `))
    expect(embed(reviewSelect)(lines, null, 1)).toEqual({ a: 1, b: 1 })
  })

  test("tapping lines: select, extend within the file, start over in another, tap again to clear", () => {
    const lines = reviewDiffLines(PATCH)
    let sel = reviewSelect(lines, null, 3)
    expect(sel).toEqual({ a: 3, b: 3 })
    sel = reviewSelect(lines, sel, 1)
    expect(sel).toEqual({ a: 1, b: 3 })
    expect(reviewSelect(lines, sel, 4)).toEqual({ a: 4, b: 4 })
    expect(reviewSelect(lines, { a: 2, b: 2 }, 2)).toBeNull()
    expect(reviewSelect(lines, { a: 2, b: 2 }, 99)).toEqual({ a: 2, b: 2 })
  })

  test("the page wires it: the diff API, the review route, one steered message", () => {
    expect(REMOTE_PAGE).toContain("/api/diff?agentId=")
    expect(REMOTE_PAGE).toContain("data-rvopen")
    expect(REMOTE_PAGE).toContain("data-rvsend")
    expect(REMOTE_PAGE).toMatch(/delivery: "steer"/)
    expect(REMOTE_PAGE).toContain(".rv-l.sel")
    // fits a 360px phone: lines wrap instead of scrolling sideways
    expect(REMOTE_PAGE).toMatch(/\.rv-l \.t \{[^}]*overflow-wrap: anywhere/)
  })
})

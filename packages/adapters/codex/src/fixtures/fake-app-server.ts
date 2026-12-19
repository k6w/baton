/**
 * Minimal scripted stand-in for `codex app-server`, used by session.test.ts.
 * FAKE_MODE: "normal" | "crash-on-turn" | "crash-mid-turn" | "slow-start" | "hang-interrupt" | "child-thread" | "echo-turn"
 *   | "startup-elicitation" (an MCP server asks for approval right after thread/start, outside any turn)
 * Every mode: a second thread/start opens "thr_2" (/clear); thread/compact/start runs a compaction
 * turn; account/rateLimits/read answers with a response recorded from codex-cli 0.162.1 (free plan,
 * out of quota); a turn reports token usage (thread/tokenUsage/updated) before it completes.
 */
const mode = process.env.FAKE_MODE ?? "normal"
const out = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`)
const turn = (id: string, status: string) => ({ id, status, items: [], error: null })
let turnSeq = 0
let current = ""
let threads = 0
let thread = "thr_main"
// recorded from `codex app-server` (codex-cli 0.162.1) on 2026-12-19: account/rateLimits/read
const RATE_LIMITS = {
  ordinaryUsageAllowed: false,
  rateLimits: {
    limitId: "codex",
    limitName: null,
    normalModelSlug: null,
    primary: { usedPercent: 100, windowDurationMins: 43200, resetsAt: 1798561672 },
    secondary: null,
    credits: { hasCredits: false, unlimited: false, balance: null },
    individualLimit: null,
    spendControlReached: false,
    planType: "free",
    rateLimitReachedType: "rate_limit_reached",
  },
  rateLimitsByLimitId: null,
  rateLimitResetCredits: null,
  accountId: null,
  rateLimitUpsell: null,
}
const usage = (n: number) => ({
  totalTokens: n,
  inputTokens: n - 100,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 100,
  reasoningOutputTokens: 0,
})
const dec = new TextDecoder()
let buf = ""
for await (const chunk of Bun.stdin.stream()) {
  buf += dec.decode(chunk)
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    const msg = JSON.parse(line)
    if (msg.method === "initialize") out({ id: msg.id, result: {} })
    else if (msg.method === "account/rateLimits/read") out({ id: msg.id, result: RATE_LIMITS })
    else if (msg.method === "thread/compact/start") {
      current = `t${++turnSeq}`
      out({ id: msg.id, result: {} })
      out({ method: "turn/started", params: { threadId: thread, turn: turn(current, "inProgress") } })
      out({ method: "item/started", params: { threadId: thread, turnId: current, item: { type: "contextCompaction", id: "cc1" } } })
      out({ method: "item/completed", params: { threadId: thread, turnId: current, item: { type: "contextCompaction", id: "cc1" } } })
      out({
        method: "thread/tokenUsage/updated",
        params: { threadId: thread, turnId: current, tokenUsage: { total: usage(30_000), last: usage(8_000), modelContextWindow: 200_000 } },
      })
      out({ method: "turn/completed", params: { threadId: thread, turn: turn(current, "completed") } })
    } else if (msg.method === "thread/start" || msg.method === "thread/resume") {
      thread = threads++ === 0 ? "thr_main" : `thr_${threads}`
      out({ method: "thread/started", params: { thread: { id: thread } } })
      out({ id: msg.id, result: { thread: { id: thread }, model: "m", approvalPolicy: "never" } })
      if (mode === "startup-elicitation")
        out({
          id: 0,
          method: "mcpServer/elicitation/request",
          params: {
            threadId: "thr_main",
            turnId: null,
            serverName: "docs",
            mode: "form",
            message: 'Allow the docs MCP server to run tool "search"?',
            requestedSchema: { type: "object", properties: {} },
            _meta: { codex_approval_kind: "mcp_tool_call", tool_params: { q: "x" } },
          },
        })
    } else if (msg.method === undefined && msg.id === 0 && mode === "startup-elicitation") {
      // the client's answer: echo it back so the test can see it arrived, then resolve the request
      out({ method: "warning", params: { threadId: "thr_main", message: `reply:${JSON.stringify(msg.result)}` } })
      out({ method: "serverRequest/resolved", params: { threadId: "thr_main", requestId: 0 } })
    } else if (msg.method === "turn/start") {
      if (mode === "crash-on-turn") process.exit(3)
      if (mode === "slow-start") await Bun.sleep(300)
      current = `t${++turnSeq}`
      if (mode === "echo-turn") out({ method: "warning", params: { threadId: thread, message: `turn-params:${JSON.stringify(msg.params)}` } })
      out({ method: "turn/started", params: { threadId: thread, turn: turn(current, "inProgress") } })
      out({ id: msg.id, result: { turn: turn(current, "inProgress") } })
      if (mode === "crash-mid-turn") {
        out({ method: "item/agentMessage/delta", params: { threadId: thread, turnId: current, itemId: "m1", delta: "partial" } })
        await Bun.sleep(50)
        process.exit(5)
      }
      if (mode === "child-thread") {
        out({ method: "thread/started", params: { thread: { id: "thr_child" } } })
        out({ method: "turn/started", params: { threadId: "thr_child", turn: turn("c1", "inProgress") } })
        out({ method: "turn/completed", params: { threadId: "thr_child", turn: turn("c1", "completed") } })
        out({ method: "turn/completed", params: { threadId: thread, turn: turn(current, "completed") } })
      }
      if (mode === "normal" || mode === "echo-turn") {
        out({
          method: "thread/tokenUsage/updated",
          params: { threadId: thread, turnId: current, tokenUsage: { total: usage(20_000 * turnSeq), last: usage(50_000), modelContextWindow: 200_000 } },
        })
        out({ method: "turn/completed", params: { threadId: thread, turn: turn(current, "completed") } })
      }
    } else if (msg.method === "turn/interrupt") {
      if (mode === "hang-interrupt") continue
      out({ id: msg.id, result: {} })
      out({ method: "turn/completed", params: { threadId: thread, turn: turn(current, "interrupted") } })
    }
  }
}

export {}

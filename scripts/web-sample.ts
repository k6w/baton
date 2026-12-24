/** A made-up run for scripts/web-preview.ts: every kind of row and card, with text long enough to break a layout. */

const now = Date.now()
const ago = (min: number) => now - min * 60_000
const LONG_PATH = `packages/daemon/src/${"features/session-restore/internal/".repeat(5)}reconnect-with-backoff.test.ts`
const LONG_CMD = `bun test ${Array.from({ length: 24 }, (_, i) => `packages/daemon/src/part-${i}/a.test.ts`).join(" ")} --timeout 60000 && echo ${"x".repeat(80)}`
const JSON_LINE = `{"token":"${"eyJhbGciOiJIUzI1NiJ9".repeat(12)}","ok":true}`

type Row = Record<string, unknown>
let n = 0
const tool = (verb: string, target: string, ts: number, more: Row = {}): Row => ({
  k: "tool",
  id: `t${n++}`,
  tk: verb === "Run" ? "execute" : "other",
  verb,
  target,
  status: "completed",
  diffs: [],
  ts,
  ...more,
})
const said = (text: string, ts: number, role = "assistant"): Row => ({ k: "text", id: `m${n++}`, role, text, done: true, ts })
const relay = (from: string, to: string, kind: string, text: string, ts: number, more: Row = {}): Row => ({
  k: "handoff",
  id: `h${n++}`,
  to,
  ts,
  h: { from, kind, text, ...more },
})

const DIFF = {
  path: "src/auth/redirect.ts",
  added: 5,
  removed: 1,
  more: 0,
  lines: [
    ["c", "export function afterLogin(url: URL) {"],
    ["d", "  return '/dashboard'"],
    ["a", "  const next = url.searchParams.get('next')"],
    ["a", "  // same-site paths only"],
    ["a", `  if (next?.startsWith('/') && !next.startsWith('//')) return next // ${"long comment ".repeat(16)}`],
    ["a", "  return '/dashboard'"],
    ["c", "}"],
  ],
}

const leadFeed: Row[] = [
  { k: "prompt", id: "p1", text: "The login redirect drops ?next=. Fix it, add a test, and check nothing else calls redirectTo.", ts: ago(14) },
  said("I'll split this three ways: Claude fixes the redirect, Codex writes the test, Gemini looks for other callers.", ago(13.8)),
  tool("Start agent", "claude-1", ago(13.7), { coord: true }),
  tool("Start agent", "codex-1", ago(13.6), { coord: true }),
  tool("Read", "src/auth/redirect.ts", ago(13.4), { summary: "38 lines" }),
  tool("Search", "redirectTo(", ago(13.3), { summary: "7 matches", output: "src/auth/redirect.ts:12\nsrc/auth/login.ts:44\nsrc/server/routes.ts:9" }),
  tool("Run", LONG_CMD, ago(13), { output: `bun test v1.3.0\n${JSON_LINE}\n 24 pass\n 0 fail`, exit: 0 }),
  relay("claude-1", "lead", "result", "The redirect keeps `?next=` now, for same-site paths only: `//evil.com` goes to the dashboard.", ago(6), {
    outcome: "ok",
    diff: { added: 5, removed: 1 },
    checks: [{ command: "bun test src/auth", ok: true }],
    rules: { ok: true, detail: "format, types" },
    unmerged: true,
  }),
  relay("codex-1", "gemini-1", "message", "I'm on tests/login.spec.ts, please leave it to me.", ago(5)),
  said(
    [
      "Claude's fix is in. Two things are left:",
      "",
      "| Agent | Work | State |",
      "|---|---|---|",
      `| codex-1 | \`${LONG_PATH}\` | writing |`,
      "| gemini-1 | other callers of redirectTo | reading |",
      "",
      "```ts",
      `const next = url.searchParams.get("next") // ${"keep only same-site paths ".repeat(8)}`,
      "```",
      "",
      `Baton read it from \`${LONG_PATH}\`.`,
    ].join("\n"),
    ago(4),
  ),
  { k: "error", id: "e1", text: `ENOENT: no such file or directory, open '${LONG_PATH}'`, ts: ago(3) },
  said(JSON_LINE, ago(2)),
]

const claudeFeed: Row[] = [
  relay("lead", "claude-1", "request", "Fix afterLogin so it keeps ?next=. Same-site paths only.", ago(13)),
  said("Checking who builds the URL first.", ago(12.5), "thought"),
  tool("Read", LONG_PATH, ago(12), { summary: "210 lines" }),
  tool("Edit", "src/auth/redirect.ts", ago(9), { tk: "edit", diffs: [DIFF] }),
  tool("Run", "bun test src/auth", ago(8), { output: "12 pass\n0 fail", exit: 0 }),
  tool("Run", LONG_CMD, ago(7), { status: "failed", output: `error: ${"unbroken".repeat(60)}`, exit: 1 }),
  said("Done. `afterLogin` keeps the path the person came from, and refuses protocol-relative URLs.", ago(6)),
]
const longFeed: Row[] = Array.from({ length: 260 }, (_, i) =>
  i % 5 === 0
    ? said(`Step ${i}: looking at caller ${i} of redirectTo.`, ago(12 - i / 40))
    : tool("Read", `src/pages/page-${i}.tsx`, ago(12 - i / 40), { summary: `${i + 20} lines` }),
)

const QUESTIONS = [
  {
    question: "Which approach should I take for the theme tokens?",
    header: "Approach",
    multiSelect: false,
    options: [
      { label: "CSS variables", description: "One set of custom properties, themes swap the values" },
      { label: "Design tokens file", description: "A tokens.json compiled to CSS and TS at build time" },
      { label: "Keep it inline", description: "Leave the colors where they are; smallest change" },
    ],
  },
  {
    question: "Which screens should switch first?",
    header: "Screens",
    multiSelect: true,
    options: [
      { label: "Login", description: "The sign-in page and its button" },
      { label: "Settings", description: "Account and preferences" },
      { label: "Dashboard", description: "Every chart and table" },
    ],
  },
]

const agent = (name: string, adapter: string, model: string, more: Row): Row => ({
  id: `a_${name}`,
  name,
  adapter,
  model,
  role: "implementer",
  lead: false,
  status: "busy",
  question: false,
  approval: "auto",
  access: "workspace-write",
  cost: 0.12,
  tokens: 48_200,
  toolCalls: 14,
  startedAt: ago(13),
  lastEventAt: now,
  ...more,
})
const work = (branch: string, files: Row[], more: Row = {}): Row => ({
  mode: "worktree",
  branch,
  files,
  added: files.reduce((s, f) => s + (f.added as number), 0),
  removed: files.reduce((s, f) => s + (f.removed as number), 0),
  conflicts: [],
  ...more,
})
const todos = [
  { content: "Find every caller of redirectTo", status: "completed" },
  { content: "Write the failing test", status: "in_progress" },
  { content: "Cover protocol-relative URLs", status: "pending" },
]

export const sampleView = () => ({
  v: 2,
  project: "my-app",
  title: "Fix the login redirect",
  branch: "main",
  autonomy: "auto",
  viewers: ["you", "Sam"],
  watchers: [{ name: "you" }, { name: "Sam", readOnly: true }],
  totals: { costUsd: 1.84, input: 412_000, output: 38_000, toolCalls: 61, added: 214, removed: 37 },
  forecast: { spendPerHour: 3.2, projectedUsd: 2.6, remainingMs: 700_000, budgetUsd: 5, budgetUsed: 0.368, budgetProjected: 0.52 },
  lead: agent("lead", "claude", "claude-opus-5-6", {
    id: "a_lead",
    lead: true,
    role: "lead",
    activity: "Wait for results",
    turnStartedAt: ago(1.4),
    context: 0.34,
    cost: 0.71,
  }),
  agents: [
    agent("claude-1", "claude", "claude-sonnet-5-6", {
      status: "ready",
      label: "Fix the redirect",
      progress: 1,
      context: 0.22,
      cost: 0.31,
      detail: "finished",
      workspace: work(
        "baton/k2/claude-1",
        [
          { path: "src/auth/redirect.ts", added: 5, removed: 1 },
          { path: LONG_PATH, added: 88, removed: 4 },
        ],
        {
          review: { status: "approve" },
        },
      ),
    }),
    agent("codex-1", "codex", "gpt-5.5-codex", {
      label: "Write the test",
      activity: `Run ${LONG_CMD.slice(0, 150)}`,
      progress: 0.45,
      context: 0.41,
      turnStartedAt: ago(2),
      todos,
      workspace: work("baton/k2/codex-1", [{ path: "tests/login.spec.ts", added: 41, removed: 0 }]),
    }),
    agent("gemini-1", "gemini", "gemini-3.5-pro", {
      label: "Check every caller",
      status: "awaiting_approval",
      question: true,
      progress: 0.6,
      context: 0.78,
      cost: 0.2,
    }),
    agent("opencode-1", "opencode", "glm-5.2", {
      label: "Update the docs",
      status: "error",
      detail: "The model provider answered 529 three times",
      cost: 0.02,
      context: 0.05,
    }),
    agent("cursor-1", "cursor", "composer-2.5", { label: "Long read", activity: "Read src/pages/page-259.tsx", progress: 0.2, turnStartedAt: ago(0.3) }),
  ],
  attention: [
    { kind: "question", requestId: "q1", agentId: "a_gemini-1", agent: "gemini-1", title: "gemini-1 asks", questions: QUESTIONS, ts: ago(1) },
    {
      kind: "approval",
      requestId: "ap1",
      agentId: "a_codex-1",
      agent: "codex-1",
      title: `codex-1: Bash(${LONG_CMD})`,
      detail: LONG_CMD,
      toolKind: "execute",
      options: [{ optionId: "allow_always", kind: "allow_always" }],
      ts: ago(0.6),
    },
    {
      kind: "failed",
      agentId: "a_opencode-1",
      agent: "opencode-1",
      title: "opencode-1 failed",
      detail: "The model provider answered 529 three times",
      ts: ago(3),
    },
    { kind: "ready", agentId: "a_claude-1", agent: "claude-1", title: "2 files, +93 −5", ts: ago(6) },
  ],
  plan: { status: "approved" },
  planDoc: { version: 3, by: "lead", at: ago(4), section: "Approach" },
  tasks: [
    { id: "1", title: "Keep ?next= after login", state: "completed", owner: "claude-1" },
    {
      id: "2",
      title: "Test the redirect, protocol-relative URLs included",
      state: "working",
      owner: "codex-1",
      doneWhen: ["bun test tests/login.spec.ts passes"],
    },
    { id: "3", title: "Find other callers", state: "working", owner: "gemini-1" },
    { id: "4", title: "Update the docs", state: "failed", owner: "opencode-1" },
  ],
  bus: [
    {
      id: "b1",
      from: "claude-1",
      to: "lead",
      kind: "result",
      ts: ago(6),
      h: { from: "claude-1", kind: "result", text: "The redirect keeps ?next= now.", outcome: "ok", diff: { added: 5, removed: 1 } },
    },
    {
      id: "b2",
      from: "codex-1",
      to: "gemini-1",
      kind: "message",
      ts: ago(5),
      h: { from: "codex-1", kind: "message", text: "I'm on tests/login.spec.ts, please leave it to me." },
    },
  ],
  feeds: {
    a_lead: leadFeed,
    "a_claude-1": claudeFeed,
    "a_codex-1": claudeFeed.slice(1, 3),
    "a_gemini-1": [{ k: "question", id: "q1", questions: QUESTIONS, open: true, ts: ago(1) }],
    "a_opencode-1": [{ k: "error", id: "e2", text: "The model provider answered 529 three times", ts: ago(3) }],
    "a_cursor-1": longFeed,
  },
  pending: [{ id: "i1", agentId: "a_lead", text: "Also mention it in the changelog.", mode: "queue", order: 1, held: true, from: "you", ts: ago(0.2) }],
  now: Date.now(),
})

/** The same run with `n` agents at work, for the live view: `--agents 12`. */
export function crowd(count: number): ReturnType<typeof sampleView> {
  const v = sampleView() as Record<string, any>
  const kinds = [
    ["claude", "claude-sonnet-5-6"],
    ["codex", "gpt-5.5-codex"],
    ["gemini", "gemini-3.5-pro"],
    ["opencode", "zai/glm-5.2"],
    ["cursor", "composer-2.5"],
  ] as const
  const base = [v.agents[1], v.agents[2], v.agents[4]]
  v.agents = Array.from({ length: Math.max(0, count - 1) }, (_, i) => {
    if (base[i]) return base[i]
    const [adapter, model] = kinds[i % kinds.length] as (typeof kinds)[number]
    const name = `${adapter}-${i + 2}`
    v.feeds[`a_${name}`] = [
      relay("lead", name, "request", "Go through the pages and move each one to the new table. Keep the tests green.", ago(5)),
      said("Reading how the old table sorts first.", ago(4), "thought"),
      tool("Edit", "src/auth/redirect.ts", ago(3), { tk: "edit", diffs: [DIFF] }),
      tool("Run", LONG_CMD, ago(1), {
        status: "in_progress",
        output: Array.from({ length: 14 }, (_x, k) => `src/table/part-${k}.test.ts: ${k + 3} pass`).join("\n"),
      }),
    ]
    return agent(name, adapter, model, {
      label: i % 2 ? "Move the settings pages to the new table, one at a time" : "Tables",
      progress: (i % 9) / 9,
      turnStartedAt: ago(i * 7.3),
    })
  })
  const ids = new Set([v.lead.id, ...v.agents.map((a: Row) => a.id)])
  v.attention = v.attention.filter((a: Row) => !a.agentId || ids.has(a.agentId))
  return v as ReturnType<typeof sampleView>
}

const PATCH = [
  "diff --git a/src/auth/redirect.ts b/src/auth/redirect.ts",
  "--- a/src/auth/redirect.ts",
  "+++ b/src/auth/redirect.ts",
  "@@ -1,3 +1,7 @@",
  ...DIFF.lines.map(([k, t]) => `${k === "a" ? "+" : k === "d" ? "-" : " "}${t}`),
  "",
].join("\n")

const cmd = (name: string, group: string, description: string, more: Row = {}): Row => ({ name, usage: name, description, group, allowed: true, ...more })
const AGENT = { name: "agent", kind: "agent" }
const COMMANDS = [
  cmd("/spawn", "Agents", "Start agents", {
    args: [
      { name: "agent", kind: "adapter" },
      { name: "how many", kind: "text", optional: true },
    ],
  }),
  cmd("/kill", "Agents", "Stop an agent; its unmerged work stays", { args: [AGENT], confirm: "Stop this agent?" }),
  cmd("/effort", "Agents", "Set how hard an agent thinks", { args: [AGENT, { name: "level", kind: "choice", choices: ["low", "medium", "high", "xhigh"] }] }),
  cmd("/rename", "Agents", "Give an agent another name", { args: [AGENT, { name: "new name", kind: "text" }] }),
  cmd("/diff", "Work", "Show what an agent changed", { args: [AGENT] }),
  cmd("/review", "Work", "Ask another agent to review", { args: [AGENT] }),
  cmd("/undo", "Work", "Undo the last merge", { confirm: "Undo the last merge?" }),
  cmd("/budget", "Run", "Show or set the spending limit", { args: [{ name: "dollars", kind: "text", optional: true }] }),
  cmd("/cost", "Run", "What each agent has cost"),
  cmd("/notes", "Run", "Facts agents recorded about this project"),
  cmd("/doctor", "Run", "Check that every agent CLI is ready"),
  cmd("/quit", "Run", "Stop Baton", { allowed: false, why: "Only from the terminal" }),
]
const model = (id: string, name: string) => ({ id, name })
const ADAPTERS = [
  {
    id: "claude",
    name: "Claude Code",
    logo: "claude-color",
    installed: true,
    models: [
      model("claude-opus-5-6", "Opus 5.6"),
      model("claude-sonnet-5-6", "Sonnet 5.6"),
      model("claude-haiku-5-5", "Haiku 5.5"),
      model("claude-fable-5-2", "Fable 5.2"),
    ],
    efforts: ["low", "medium", "high", "max"],
  },
  {
    id: "codex",
    name: "Codex",
    logo: "openai",
    installed: true,
    models: [model("gpt-5.5-codex", "GPT-5.5 Codex"), model("gpt-5.5", "GPT-5.5"), model("gpt-5.5-mini", "GPT-5.5 mini")],
    efforts: ["low", "medium", "high"],
  },
  { id: "gemini", name: "Gemini", logo: "gemini-color", installed: true, models: [model("gemini-3.5-pro", "Gemini 3.5 Pro")] },
  {
    id: "opencode",
    name: "OpenCode",
    logo: "opencode",
    installed: true,
    models: [model("openrouter/moonshotai/kimi-k3-instruct-with-a-very-long-id", "Kimi K3"), model("zai/glm-5.2", "GLM 5.2")],
  },
  { id: "cursor", name: "Cursor", logo: "cursor", installed: true, models: [] },
  { id: "copilot", name: "Copilot", logo: "githubcopilot", installed: false, models: [] },
  { id: "goose", name: "Goose", logo: "goose", installed: false, models: [] },
  { id: "kimi", name: "Kimi", logo: "kimi-color", installed: false, models: [] },
]
const RUNS = [
  { runId: "r1", title: "Fix the login redirect", startedAt: ago(14), agents: 6, added: 214, removed: 37, current: true },
  {
    runId: "r2",
    title: "Move the billing page to the new table",
    name: "Billing table",
    startedAt: ago(300),
    agents: 3,
    added: 612,
    removed: 208,
    current: false,
    pinned: true,
  },
  { runId: "r3", title: `Why does ${LONG_PATH} fail on Windows?`, startedAt: ago(1600), agents: 2, added: 18, removed: 6, current: false, unfinished: true },
  { runId: "r4", title: "Explain how sessions are stored", startedAt: ago(4400), agents: 1, added: 0, removed: 0, current: false },
]

const M = 60_000
function usage(days: number): unknown {
  const agents = [
    { name: "lead", adapter: "claude", lead: true, models: ["claude-opus-5-6"], cost: 0.71, tokens: 212_000, ms: 9 * M },
    { name: "claude-1", adapter: "claude", models: ["claude-sonnet-5-6", "claude-opus-5-6"], cost: 0.62, tokens: 148_000, ms: 71 * M },
    { name: "a-very-long-agent-name-for-the-billing-service", adapter: "codex", models: ["gpt-5.5-codex"], cost: 0.31, tokens: 1_248_200, ms: 11 * M },
    { name: "gemini-1", adapter: "gemini", models: ["gemini-3.5-pro"], cost: 0.18, tokens: 48_200, ms: 4 * M },
    { name: "opencode-1", adapter: "opencode", models: ["openrouter/moonshotai/kimi-k3-instruct-with-a-very-long-id"], cost: 0.02, tokens: 3200, ms: 40_000 },
    { name: "cursor-1", adapter: "cursor", models: [], cost: 0, tokens: 0, ms: 2 * M },
  ].map((a) => ({ id: `a_${a.name}`, lead: false, ...a }))
  const models = [
    { adapter: "claude", model: "claude-opus-5-6", cost: 0.93, tokens: 260_000, ms: 20 * M },
    { adapter: "claude", model: "claude-sonnet-5-6", cost: 0.4, tokens: 100_000, ms: 60 * M },
    { adapter: "codex", model: "gpt-5.5-codex", cost: 0.31, tokens: 1_248_200, ms: 11 * M },
    { adapter: "gemini", model: "gemini-3.5-pro", cost: 0.18, tokens: 48_200, ms: 4 * M },
    { adapter: "cursor", model: "", cost: 0, tokens: 0, ms: 2 * M },
  ]
  return {
    agents,
    models,
    days: Array.from({ length: days }, (_, i) => {
      const at = new Date(now - (days - 1 - i) * 86_400_000)
      const busy = at.getDay() % 6 !== 0 && i % 5 !== 1
      const cost = i === days - 1 ? 1.84 : busy ? ((i * 7919) % 97) / 9 : 0
      const p = (x: number) => String(x).padStart(2, "0")
      return {
        day: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`,
        cost,
        tokens: Math.round(cost * 310_000),
        ms: Math.round(cost * 11 * M),
        chats: cost ? 1 + (i % 4) : 0,
      }
    }),
  }
}
function found(q: string): Row[] {
  const chats: Row[] = [
    {
      runId: "r1",
      title: "Fix the login redirect",
      startedAt: ago(14),
      current: true,
      matches: [
        {
          agentId: "a_lead",
          agent: "lead",
          lead: true,
          to: true,
          ts: ago(14),
          text: "The login redirect drops ?next=. Fix it, add a test, and check nothing else calls redirectTo.",
        },
        { agentId: "a_claude-1", agent: "claude-1", ts: ago(6), text: `…The redirect keeps the path. See ${LONG_PATH} and ${"unbroken".repeat(20)}…` },
      ],
      more: true,
    },
    {
      runId: "r3",
      title: `Why does ${LONG_PATH} fail on Windows?`,
      startedAt: ago(1600),
      matches: [
        {
          agentId: "x",
          agent: "codex-1",
          ts: ago(1600),
          text: "…the redirect there uses a backslash, so the check for a leading slash fails and people land on the dashboard…",
        },
      ],
    },
  ]
  return chats.filter((c) => JSON.stringify(c).toLowerCase().includes(q))
}

export function sampleApi(path: string, q: URLSearchParams, body?: Row): unknown {
  if (path === "/api/commands") return { full: true, commands: COMMANDS }
  if (path === "/api/projects")
    return {
      projects: [
        { id: "p1", root: "C:/code/my-app", name: "my-app", openedAt: ago(1), running: true, current: true },
        { id: "p2", root: "C:/code/clients/acme/billing-service", name: "billing-service", openedAt: ago(900), running: true, current: false },
        { id: "p3", root: "C:/code/notes", name: "notes", openedAt: ago(4000), running: false, current: false },
      ],
    }
  if (path === "/api/catalog")
    return {
      adapters: ADAPTERS,
      roles: [
        { id: "implementer", name: "Implementer", description: "Writes the change and its tests" },
        { id: "reviewer", name: "Reviewer", description: "Reads the diff and says what is wrong" },
        { id: "frontend", name: "Frontend", description: "Interface work, checked with screenshots" },
        { id: "researcher", name: "Researcher", description: "Reads and reports, changes nothing" },
      ],
    }
  if (path === "/api/runs") {
    const s = (q.get("q") ?? "").toLowerCase()
    return { runs: RUNS.filter((r) => `${r.title} ${r.name ?? ""}`.toLowerCase().includes(s)) }
  }
  if (path === "/api/command") {
    const text = String(body?.text ?? "")
    if (/^\/(model|effort) \S+ /.test(text)) return { ok: true, title: text, output: "" }
    if (text === "/fail") return { ok: false, title: text, error: "Unknown command /fail" }
    return {
      ok: true,
      title: text,
      output: `| Agent | Model | Cost |\n|---|---|---|\n| claude-1 | sonnet | $0.31 |\n| codex-1 | gpt-5.5-codex | $0.12 |\n\nRan \`${text}\` against \`${LONG_PATH}\`.`,
    }
  }
  if (path === "/api/pending") return { text: "Also mention it in the changelog." }
  if (path === "/api/deliver") return { ok: true }
  if (path === "/api/usage") return usage(Number(q.get("days")) || 30)
  if (path === "/api/search") return { results: found((q.get("q") ?? "").toLowerCase()) }
  if (path === "/api/spawn") return { ok: true, agents: [{ agentId: "a_claude-2", name: "claude-2" }] }
  if (path === "/api/diff") return { patch: PATCH }
  if (path === "/api/files") return { files: ["src/auth/redirect.ts", "src/auth/login.ts", LONG_PATH].map((p) => ({ path: p, hits: [] })) }
  if (path === "/api/plan-doc")
    return {
      version: 3,
      text: "### Goal\nLogin returns people to the page they came from.\n### Approach\n1. Keep `?next=` in `afterLogin`\n2. Refuse protocol-relative URLs\n### Log\n- Claude's fix passed review",
      edits: [{ by: "lead", op: "replaced", section: "Approach", version: 3, at: ago(4) }],
    }
  if (path === "/api/memory")
    return {
      free: 4.2e9,
      total: 16e9,
      baton: 1.1e9,
      pressure: "ok",
      agents: [
        { id: "a_codex-1", name: "codex-1", status: "busy", rss: 4.1e8, top: [{ name: "bun", rss: 2e8 }], history: [1, 2, 3, 2, 4], sleepable: false },
        { id: "a_claude-1", name: "claude-1", status: "ready", rss: 3.2e8, top: [], history: [3, 3, 2, 2, 2], sleepable: true },
      ],
      leftovers: [],
    }
  if (path === "/api/learned") return { learned: [] }
  if (path === "/api/devices") return { devices: [{ id: "d1", name: "This laptop", createdAt: ago(9000), lastSeen: now }], current: "d1" }
  return undefined
}

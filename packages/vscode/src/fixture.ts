/** Test fixtures: a run with a lead, workers, an approval, a question, a plan and a finished worktree. */
import type { AgentView, ControlMethod, ControlParams, ControlResult, Snapshot } from "@batonsh/protocol"
import { RunState } from "../../kernel/src/projection.ts"
import type { PickItem, Ui } from "./actions.ts"
import type { Control } from "./client.ts"

export function agent(over: Partial<AgentView> & { agentId: string; name: string }): AgentView {
  return {
    adapter: "claude",
    cwd: "/p",
    status: "ready",
    startedAt: 1,
    usage: { input: 0, cachedInput: 0, output: 0, reasoning: 0, costUsd: 0 },
    toolCalls: 0,
    diff: { added: 0, removed: 0 },
    ...over,
  }
}

export function fixtureRun(): RunState {
  const snap: Snapshot = {
    runId: "r1",
    projectRoot: "/p",
    projectName: "demo",
    mode: "orchestrator",
    orchestratorId: "lead",
    agents: [
      agent({ agentId: "lead", name: "lead", status: "busy", usage: { input: 0, cachedInput: 0, output: 0, reasoning: 0, costUsd: 0.5 } }),
      agent({
        agentId: "w1",
        name: "claude-1",
        status: "awaiting_approval",
        label: "fix tests",
        startedAt: 2,
        progress: 0.5,
        usage: { input: 0, cachedInput: 0, output: 0, reasoning: 0, costUsd: 1.25, contextPct: 42 },
        planEntries: [
          { content: "read code", status: "completed" },
          { content: "write fix", status: "in_progress" },
          { content: "run tests", status: "pending" },
        ],
      }),
      agent({ agentId: "w2", name: "codex-1", adapter: "codex", status: "ready", startedAt: 3, sessionId: "s-9" }),
      agent({ agentId: "w3", name: "old", status: "exited", startedAt: 0 }),
    ],
    tasks: [{ taskId: "t1", title: "Fix the parser", state: "submitted", deps: [], owner: "claude-1" }],
    approvals: [
      {
        agentId: "w1",
        requestId: "p1",
        title: "Bash: rm -rf build && …",
        kind: "execute",
        command: "rm -rf build && bun run build --minify --target=node --outdir dist",
        cwd: "/p/.baton/worktrees/claude-1",
        options: [
          { optionId: "yes", name: "Allow once", kind: "allow_once" },
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
        ts: 10,
      },
    ],
    questions: [
      {
        agentId: "lead",
        requestId: "q1",
        questions: [
          {
            question: "Which database?",
            header: "DB",
            multiSelect: false,
            options: [
              { label: "Postgres", description: "server" },
              { label: "SQLite", description: "file" },
            ],
          },
          {
            question: "Which extras?",
            header: "",
            multiSelect: true,
            options: [
              { label: "Auth", description: "" },
              { label: "Cache", description: "" },
            ],
          },
        ],
        ts: 5,
      },
    ],
    bus: [],
    totals: { toolCalls: 0, messages: 0, added: 0, removed: 0, costUsd: 1.75, input: 0, output: 0 },
    lastSeq: 0,
  }
  const run = RunState.fromSnapshot(snap)
  run.plan = { planId: "pl1", status: "proposed" }
  run.workspaces.set("w2", {
    mode: "worktree",
    path: "/p/.baton/worktrees/codex-1",
    branch: "baton/codex-1",
    files: [
      { path: "src/a.ts", added: 2, removed: 1 },
      { path: "README.md", added: 1, removed: 0 },
    ],
    added: 3,
    removed: 1,
    conflicts: [],
    leases: [],
  })
  return run
}

export type Call = { method: string; params: unknown }

/** A Control that records calls and answers from `results`. */
export function fakeControl(results: Partial<Record<ControlMethod, unknown>> = {}): Control & { calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    call<M extends ControlMethod>(method: M, params?: ControlParams<M>): Promise<ControlResult<M>> {
      calls.push({ method, params })
      const r = results[method]
      if (r instanceof Error) return Promise.reject(r)
      return Promise.resolve((typeof r === "function" ? r(params) : (r ?? { ok: true })) as ControlResult<M>)
    },
  }
}

/** A Ui answering from scripted queues; records what was shown. */
export function fakeUi(script: { choose?: (string | undefined)[]; pick?: unknown[]; pickMany?: unknown[][]; input?: (string | undefined)[] } = {}) {
  const shown: { kind: string; text: string; items?: PickItem<unknown>[]; buttons?: string[] }[] = []
  const terminals: { name: string; argv: string[]; cwd: string; onExit: () => void }[] = []
  const opened: string[] = []
  const ui: Ui = {
    choose: async (message, detail, buttons) => {
      shown.push({ kind: "choose", text: `${message}\n${detail}`, buttons })
      return script.choose?.shift()
    },
    pick: async <T>(items: PickItem<T>[], o: { title: string }) => {
      shown.push({ kind: "pick", text: o.title, items: items as PickItem<unknown>[] })
      return script.pick?.shift() as T | undefined
    },
    pickMany: async <T>(items: PickItem<T>[], o: { title: string }) => {
      shown.push({ kind: "pickMany", text: o.title, items: items as PickItem<unknown>[] })
      return script.pickMany?.shift() as T[] | undefined
    },
    input: async (o) => {
      shown.push({ kind: "input", text: o.title })
      return script.input?.shift()
    },
    info: (m) => void shown.push({ kind: "info", text: m }),
    error: (m) => void shown.push({ kind: "error", text: m }),
    openExternal: async (url) => void opened.push(url),
    terminal: (name, argv, cwd, onExit) => void terminals.push({ name, argv, cwd, onExit }),
  }
  return { ui, shown, terminals, opened }
}

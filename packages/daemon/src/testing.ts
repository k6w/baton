/**
 * Test helpers: a scriptable fake adapter (the test drives every event) and a Runtime around it.
 * Used by the orchestration tests; not part of the daemon's runtime code paths.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentEvent, AgentSession, PromptInput, SessionConfig } from "@batonsh/protocol"
import { Runtime } from "./runtime.ts"

export interface FakeSession {
  cfg: SessionConfig
  emit: (ev: AgentEvent) => void
  prompts: PromptInput[]
  closed: boolean
  /** Called for every prompt (after turn.started): script the turn here. */
  onPrompt?: (input: PromptInput, s: FakeSession) => void
}

export function fakeAdapter(id: string, sessions: Map<string, FakeSession>, onPrompt?: (input: PromptInput, s: FakeSession) => void): AgentAdapter {
  return {
    id,
    displayName: id,
    family: "exec",
    binaries: [],
    detect: async () => ({ installed: true, auth: "ok", protocols: ["exec"] }),
    capabilities: () => ({
      steer: false,
      interrupt: true,
      resume: false,
      fork: false,
      diff: false,
      usage: true,
      cost: true,
      permissions: true,
      mcp: true,
      models: [],
    }),
    async start(cfg, ctx: AdapterContext): Promise<AgentSession> {
      const f: FakeSession = { cfg, emit: ctx.emit, prompts: [], closed: false, onPrompt }
      sessions.set(cfg.name, f)
      let n = 0
      return {
        async prompt(input) {
          f.prompts.push(input)
          n++
          ctx.emit({ type: "turn.started", data: { turnId: `t${n}`, prompt: input.text } })
          const script = f.onPrompt
          if (script) queueMicrotask(() => script(input, f))
        },
        async interrupt() {
          ctx.emit({ type: "turn.interrupted", data: { turnId: `t${n}` } })
        },
        async respondPermission() {},
        async setApproval() {},
        resumeId: () => undefined,
        async close() {
          f.closed = true
        },
      }
    },
  }
}

/** End the fake's current turn with an assistant message. */
export function endTurn(f: FakeSession, text = "done", extra: { background?: number } = {}) {
  f.emit({ type: "message.completed", data: { messageId: `m${Math.random()}`, role: "assistant", text } })
  f.emit({ type: "turn.completed", data: { turnId: "t", stopReason: "end_turn", ...extra } })
}

/** Everything the lead has been told (delivered prompts + what still waits in its inbox). */
export function leadSaw(rt: Runtime, sessions: Map<string, FakeSession>): string {
  const lead = rt.orchestrator()
  const prompts = sessions.get("orchestrator")?.prompts.map((p) => p.text) ?? []
  return [...prompts, ...(lead?.inbox ?? []).map((m) => m.body)].join("\n")
}

export interface Harness {
  rt: Runtime
  sessions: Map<string, FakeSession>
  fake: (name: string) => FakeSession
  root: string
}

/** A runtime with fake adapters "fake" and "fake2" (a second vendor). `toml`: written as .baton/config.toml. */
export function harness(over: Record<string, unknown> = {}, opts: { toml?: string; onPrompt?: (input: PromptInput, s: FakeSession) => void } = {}): Harness {
  const sessions = new Map<string, FakeSession>()
  const root = mkdtempSync(join(tmpdir(), "baton-orch-"))
  if (opts.toml) {
    mkdirSync(join(root, ".baton"), { recursive: true })
    writeFileSync(join(root, ".baton", "config.toml"), opts.toml)
  }
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" }, ...over })
  const rt = new Runtime({ projectRoot: root, config })
  rt.registry.register(fakeAdapter("fake", sessions, opts.onPrompt))
  rt.registry.register(fakeAdapter("fake2", sessions, opts.onPrompt))
  return { rt, sessions, fake: (name) => sessions.get(name) as FakeSession, root }
}

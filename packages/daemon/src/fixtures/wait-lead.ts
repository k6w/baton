/**
 * Test rig for the lead's blocking waits: an in-process daemon whose lead is a fake "claude" agent
 * (steerable, held to the short MCP hold like Claude Code), one busy worker it waits for, an MCP
 * client on the lead's token (as the CLI would hold), and a socket client that types like the TUI.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AdapterContext, AgentAdapter, AgentSession, BatonEvent, PromptInput } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { type Daemon, startDaemon } from "../daemon.ts"

export interface WaitRig {
  daemon: Daemon
  client: BatonClient
  mcp: Client
  leadId: string
  steers: PromptInput[]
  events: BatonEvent[]
  /** wait_for_results on the worker, as the lead's CLI calls it (`progress`: with a progressToken, like Claude Code). */
  wait(opts?: { signal?: AbortSignal; progress?: boolean }): Promise<string>
  waiters(): number
  stop(): Promise<void>
}

function fakeClaude(steers: PromptInput[]): AgentAdapter {
  return {
    id: "claude",
    displayName: "claude",
    family: "exec",
    binaries: [],
    detect: async () => ({ installed: true, auth: "ok", protocols: ["exec"] }),
    capabilities: () => ({
      steer: true,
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
    async start(_cfg, ctx: AdapterContext): Promise<AgentSession> {
      return {
        async prompt(input) {
          ctx.emit({ type: "turn.started", data: { turnId: "t1", prompt: input.text } })
        },
        async steer(input) {
          steers.push(input)
        },
        async interrupt() {},
        async respondPermission() {},
        resumeId: () => undefined,
        async close() {},
      }
    },
  }
}

export async function waitRig(): Promise<WaitRig> {
  process.env.BATON_CONFIG_DIR ??= mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const root = mkdtempSync(join(tmpdir(), "baton-wait-"))
  const daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { agent: "claude" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  const rt = daemon.runtime
  const steers: PromptInput[] = []
  rt.registry.register(fakeClaude(steers))
  const events: BatonEvent[] = []
  rt.store.subscribe((e) => {
    if (e.type.startsWith("input.")) events.push(e)
  })
  const lead = await rt.spawn({ adapter: "claude", isOrchestrator: true, prompt: "plan it" })
  await rt.spawn({ adapter: "claude", name: "w", parentId: lead.agentId, prompt: "work" })
  const token = rt.agents.get(lead.agentId)?.token as string
  const mcp = new Client({ name: "lead", version: "1" })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  const client = await BatonClient.open(daemon.socketPath, "test")
  return {
    daemon,
    client,
    mcp,
    leadId: lead.agentId,
    steers,
    events,
    async wait(opts = {}) {
      const r = await mcp.callTool({ name: "wait_for_results", arguments: { agents: ["w"], timeout_s: 30 } }, undefined, {
        timeout: 60_000,
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.progress ? { onprogress: () => {} } : {}),
      })
      return (r.content as { text: string }[]).map((c) => c.text).join("\n")
    },
    waiters: () => rt.agents.get(lead.agentId)?.waiters.size ?? 0,
    async stop() {
      client.close()
      await mcp.close().catch(() => {})
      await daemon.stop()
    },
  }
}

export async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(10)
  }
}

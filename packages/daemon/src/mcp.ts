/**
 * Baton MCP server — injected into every agent session so heterogeneous agents can talk
 * to each other and the orchestrator can spawn/steer workers. Stateless Streamable HTTP;
 * the per-agent token in the URL path is the caller's identity.
 */

import { addNote, formatAgentLoad, formatCost, type PlanDocView, readSkill, readSkillFile, roleFor, searchNotes, suggestSkills } from "@batonsh/kernel"
import { BATON_VERSION } from "@batonsh/protocol"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import { formatCheckpoint } from "./checkpoints.ts"
import { textPart } from "./full-text.ts"
import { hostAllowed, misdirected } from "./host-guard.ts"
import { planDelivery } from "./planmode.ts"
import { formatPoll, getPoll, startPoll } from "./poll.ts"
import { listReports, readReport, saveReport } from "./reports.ts"
import { adapterOf, budgetGate, budgetStatus, routeSpawn, taskText } from "./routing.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { pickForTask } from "./scores.ts"
import { registerScreenTools } from "./screen/tools.ts"
import { ciStatus, formatCi, formatUpdate, prMerge, prUpdate, ship, shipCtx, startTrain, trainFor } from "./train.ts"

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] })
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true })

async function guard(fn: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  try {
    return await fn()
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

/**
 * How long a blocking tool call (wait_for_results, read_inbox wait_s) may be held open. Many MCP clients give up
 * on a request after ~60 s (the MCP SDK default) unless the server sends progress notifications;
 * the call then reports "timed out" to the model while the server keeps waiting and consumes the
 * results into a response nobody reads. So: clients that asked for progress (a progressToken)
 * get keep-alive notifications and the full timeout; adapters known to allow long tool calls
 * (codex: tool_timeout_sec=1900 in adapters/codex/src/config.ts; mock: plain fetch, no timeout)
 * are held for the full timeout; everyone else (Claude Code included: its tool calls time out
 * after ~60 s without progress) gets an honest "still waiting" reply before their client would
 * time out. Mutable for tests.
 */
export const waitTuning = {
  progressMs: 15_000,
  shortHoldMs: 50_000,
  longHoldAdapters: new Set(["codex", "mock"]),
}

const secs = (ms: number) => Math.round(ms / 1000)

/** How long this caller's request may be held: the full `wantMs`, or a slice its client survives. */
function holdFor(adapter: string, progressToken: unknown, wantMs: number): number {
  const long = progressToken !== undefined || waitTuning.longHoldAdapters.has(adapter)
  return long ? wantMs : Math.min(wantMs, waitTuning.shortHoldMs)
}

/**
 * The user's messages that ended a wait (wait_for_results / read_inbox), put first in the tool
 * result: the agent answers the user before it goes back to waiting. `following`: steered ones the
 * agent reads right after this result. Empty string when the user sent nothing.
 */
export function userLines(u: { messages: { text: string; author?: string }[]; following: number }, again: string): string {
  if (!u.messages.length && !u.following) return ""
  const who = (a?: string) => (a ? `the user (${a})` : "the user")
  const parts = u.messages.map((m) => `from ${who(m.author)}:\n${m.text}`)
  const n = u.messages.length + u.following
  const head = `[baton] The user sent you ${n === 1 ? "a message" : `${n} messages`} while you waited${u.following && !u.messages.length ? " (it arrives right after this result)" : ""}. Answer the user now, then call ${again} again if you still need to wait.`
  return [head, ...parts].join("\n\n")
}

/** Send `notifications/progress` every waitTuning.progressMs while a long call is held (keeps the client's request alive). */
function keepAlive(
  extra: { _meta?: { progressToken?: string | number }; sendNotification: (n: never) => Promise<void> } | undefined,
  total: number,
  message: (elapsedMs: number) => string,
): () => void {
  const progressToken = extra?._meta?.progressToken
  if (!extra || progressToken === undefined) return () => {}
  const started = performance.now()
  const t = setInterval(() => {
    const el = performance.now() - started
    void extra
      .sendNotification({ method: "notifications/progress", params: { progressToken, progress: secs(el), total: secs(total), message: message(el) } } as never)
      .catch(() => {})
  }, waitTuning.progressMs)
  return () => clearInterval(t)
}
const ago = (ts: number) => {
  const s = Math.max(0, secs(Date.now() - ts))
  return s < 120 ? `${s}s` : `${Math.round(s / 60)}m`
}

/** Per-file `+added −removed` summary of a unified diff (git format). */
export function diffStat(diff: string): { path: string; added: number; removed: number; binary: boolean }[] {
  const files: { path: string; added: number; removed: number; binary: boolean }[] = []
  let cur: (typeof files)[number] | undefined
  let inHunk = false
  for (const line of diff.split("\n")) {
    const head = /^diff --git a\/(.*?) b\/(.*)$/.exec(line)
    if (head) {
      cur = { path: head[2] ?? head[1] ?? "?", added: 0, removed: 0, binary: false }
      files.push(cur)
      inHunk = false
      continue
    }
    if (!cur) continue
    if (line.startsWith("@@")) {
      inHunk = true
      continue
    }
    // `--- a/x` / `+++ b/x` are file headers only before the first hunk; inside one they're content
    if (!inHunk && (line.startsWith("+++ ") || line.startsWith("--- "))) continue
    if (line.startsWith("Binary files ")) cur.binary = true
    else if (line.startsWith("+")) cur.added++
    else if (line.startsWith("-")) cur.removed++
  }
  return files
}

/**
 * One page of `text`: at most `maxBytes` UTF-8 bytes from byte `offset`, ending on a line
 * boundary when possible (never inside a character). `next` is the offset of the following page.
 */
export function pageText(text: string, offset: number, maxBytes: number): { page: string; next: number | undefined; total: number } {
  const buf = Buffer.from(text, "utf8")
  const total = buf.length
  const start = Math.min(Math.max(0, offset), total)
  let end = Math.min(total, start + maxBytes)
  if (end < total) {
    const nl = buf.lastIndexOf(0x0a, end - 1)
    if (nl >= start) end = nl + 1
    // no newline in the window: cut, but not inside a multi-byte character
    else while (end > start && ((buf[end] ?? 0) & 0xc0) === 0x80) end--
  }
  return { page: buf.subarray(start, end).toString("utf8"), next: end < total ? end : undefined, total }
}

/**
 * Inbox messages as a tool result. A clipped one names what was cut and how to read the rest
 * (read_result for a worker's result, read_message for any other message).
 */
export function formatMessages(msgs: { messageId: string; fromName: string; kind: string; body: string; resultId?: string; omitted?: number }[]): string {
  return msgs
    .map((m) => {
      const ref = m.resultId ? `read_result("${m.fromName}") (result_id "${m.resultId}")` : `read_message("${m.messageId}")`
      const note = m.omitted ? `\n[clipped: ${m.omitted.toLocaleString("en-US")} chars omitted — ${ref} for the full text]` : ""
      return `from ${m.fromName} [${m.kind}]${m.omitted && m.resultId ? ` · result_id ${m.resultId}` : ""}:\n${m.body}${note}`
    })
    .join("\n\n---\n\n")
}

/** plan_read's answer: the version, who changed what last, then the doc. */
export function formatPlanDoc(doc: PlanDocView): string {
  const last = doc.edits.at(-1)
  const recent = doc.edits
    .slice(-5)
    .reverse()
    .map((e) => `v${e.version} ${e.by} ${e.op} ${e.section === "*" ? "(whole doc)" : e.section} · ${new Date(e.at).toISOString().slice(11, 16)}`)
  return `PLAN v${doc.version}${last ? ` (last change by ${last.by})` : ""}
recent changes: ${recent.join("; ") || "none"}

${doc.text}`
}

export function buildMcpServer(rt: Runtime, caller: AgentRuntime, signal?: AbortSignal): McpServer {
  const server = new McpServer({ name: "baton", version: BATON_VERSION }, { instructions: "Baton multi-agent coordination tools." })
  const me = caller.info.agentId
  const isLead = !!caller.info.isOrchestrator

  server.registerTool(
    "send_message",
    {
      description:
        "Send a message to another agent in this Baton session. `to` is an agent name (e.g. codex-2), 'orchestrator', '*' for everyone, or 'role:<role>'.",
      inputSchema: {
        to: z.string().describe("Recipient agent name, 'orchestrator', '*', or 'role:<name>'"),
        body: z.string().describe("Message text"),
        delivery: z
          .enum(["queue", "steer", "interrupt"])
          .optional()
          .describe("queue (default): delivered when the recipient is idle; steer: injected into its current turn; interrupt: stop it first"),
        kind: z.enum(["chat", "request", "reply"]).optional(),
      },
    },
    (a) => guard(() => ok(`sent (${rt.send({ from: me, to: a.to, body: a.body, delivery: planDelivery(rt, me, a.delivery), kind: a.kind })})`)),
  )

  server.registerTool(
    "read_inbox",
    {
      description: "Read (and consume) messages addressed to you. Optionally wait up to `wait_s` seconds for one to arrive.",
      inputSchema: { wait_s: z.number().min(0).max(600).optional() },
    },
    (a, extra) =>
      guard(async () => {
        if (!a.wait_s) {
          const msgs = rt.drainInbox(me)
          return ok(msgs.length ? formatMessages(msgs) : "(inbox empty)")
        }
        const started = performance.now()
        const wantMs = a.wait_s * 1000
        const holdMs = holdFor(caller.info.adapter, extra?._meta?.progressToken, wantMs)
        const stop = keepAlive(extra, wantMs, (el) => `waiting ${secs(el)}s for a message`)
        let msgs: Awaited<ReturnType<typeof rt.waitInbox>>
        try {
          msgs = await rt.waitInbox(me, holdMs, undefined, signal)
        } finally {
          stop()
        }
        // cancelled: the client reads no reply, so the user's input stays for the live session
        if (signal?.aborted) return ok("(cancelled)")
        const user = userLines(rt.takeInputsForWait(me), "read_inbox")
        if (user) return ok([user, formatMessages(msgs)].filter(Boolean).join("\n\n---\n\n"))
        if (msgs.length === 0) {
          const el = performance.now() - started
          return ok(
            el + 50 < wantMs
              ? `(inbox empty after ${secs(el)}s of wait_s ${a.wait_s}: returned early so your MCP client doesn't time out (~${secs(holdMs)}s per call) — call read_inbox again to keep waiting)`
              : `(inbox empty after ${secs(el)}s)`,
          )
        }
        return ok(formatMessages(msgs))
      }),
  )

  server.registerTool(
    "list_agents",
    { description: "List agents in this session with adapter, model, status, task label, progress and cost.", inputSchema: {} },
    () =>
      guard(() => {
        const rows = [...rt.state.agents.values()]
          .filter((a) => a.status !== "exited")
          .map((a) => {
            const pct = a.progress !== undefined ? ` ${Math.round(a.progress * 100)}%` : ""
            const you = a.agentId === me ? " (you)" : ""
            const row = `- ${a.name}${you}: ${a.adapter}${a.model ? `/${a.model}` : ""} · ${a.status}${pct}${a.label ? ` · "${a.label}"` : ""} · ${formatAgentLoad(a)} · ${formatCost(a.usage.costUsd)}`
            const asks = [...rt.state.approvals.values()].filter((p) => p.agentId === a.agentId)
            return asks.length
              ? `${row}\n${asks.map((p) => `    awaiting approval [${p.requestId}] ${p.title}${p.kind ? ` (${p.kind})` : ""} · ${ago(p.ts)} ago`).join("\n")}`
              : row
          })
        return ok(rows.join("\n") || "(no agents)")
      }),
  )

  server.registerTool(
    "report_progress",
    {
      description: "Report your progress to whoever assigned your task (shown live in the Baton UI).",
      inputSchema: { percent: z.number().min(0).max(100), note: z.string().optional() },
    },
    (a) =>
      guard(() => {
        const target = caller.info.parentId ?? rt.orchestrator()?.info.agentId
        if (!target || target === me) return ok("noted")
        rt.send({ from: me, to: target, body: `${Math.round(a.percent)}% done${a.note ? ` — ${a.note}` : ""}`, kind: "progress" })
        return ok("reported")
      }),
  )

  server.registerTool(
    "claim_files",
    {
      description:
        "Claim files or globs you are about to change so other agents keep off them (e.g. ['src/auth/**', 'README.md']). Fails if someone else holds an exclusive claim.",
      inputSchema: {
        paths: z.array(z.string()).min(1),
        exclusive: z.boolean().optional(),
        ttl_s: z.number().int().min(60).max(86400).optional(),
      },
    },
    (a) =>
      guard(() => {
        const r = rt.collab.claim(me, a.paths, a.exclusive ?? true, a.ttl_s ?? 1800)
        if (!r.ok)
          return fail(`already claimed: ${r.conflicts.map((c) => `${c.globs.join(", ")} by ${c.agent}`).join("; ")} — coordinate with them via send_message`)
        return ok(`claimed ${a.paths.join(", ")}${r.conflicts.length ? ` (shared with ${r.conflicts.map((c) => c.agent).join(", ")})` : ""}`)
      }),
  )

  server.registerTool(
    "release_files",
    { description: "Release your file claims (all of them, or the given paths).", inputSchema: { paths: z.array(z.string()).optional() } },
    (a) => guard(() => ok(`released ${rt.collab.release(me, a.paths)} claim(s)`)),
  )

  server.registerTool(
    "my_changes",
    { description: "Summary of the files you changed in your workspace (not yet merged into the project).", inputSchema: {} },
    () =>
      guard(async () => {
        const ws = await rt.collab.refresh(me)
        if (!ws) return ok("no workspace")
        if (ws.mode === "shared") return ok(`you work directly in ${ws.path} (shared workspace)`)
        return ok(ws.files.length ? ws.files.map((f) => `${f.path} +${f.added} −${f.removed}`).join("\n") : "no changes yet")
      }),
  )

  server.registerTool(
    "submit_review",
    {
      description: "Submit your verdict for the review you were asked to do.",
      inputSchema: {
        verdict: z.enum(["approve", "changes_requested"]),
        notes: z.string().describe("Specific, actionable findings (or why it is good to merge)"),
      },
    },
    (a) => guard(() => ok(`review submitted for ${rt.collab.submitReview(me, a.verdict, a.notes).author}`)),
  )

  server.registerTool(
    "submit_report",
    {
      description:
        "Hand back a long report (findings, audit, research, review notes) as markdown. Baton stores it and links it in your result, so nothing is cut off — use it instead of writing a file (read-only agents can't) or pasting pages into your final answer.",
      inputSchema: {
        title: z.string().describe("Short title, e.g. 'Auth security audit'"),
        markdown: z.string().describe("The full report in markdown"),
      },
    },
    (a) =>
      guard(() => {
        const r = saveReport(rt.projectRoot, rt.runId, caller.info.name, a.title, a.markdown)
        if (caller.resultTo.size) caller.reports = [...(caller.reports ?? []), r]
        else {
          // nobody is waiting for a result from this agent: tell whoever it works for now
          const target = caller.info.parentId ?? rt.orchestrator()?.info.agentId
          if (target && target !== me)
            rt.send({
              from: me,
              to: target,
              kind: "chat",
              body: `${caller.info.name} submitted a report "${r.title}" (${r.bytes} bytes): read_report("${r.id}")`,
            })
        }
        return ok(`report stored as "${r.id}" (${r.bytes} bytes) — it is linked in your result; finish with a short summary`)
      }),
  )

  server.registerTool(
    "read_result",
    {
      description:
        "Read a worker's FULL result. Results on the bus are clipped (head and tail kept, the middle omitted); Baton stores every result whole. `agent`: the worker's name (its latest result) or a result_id from wait_for_results / read_inbox. Comes in parts of ~20k chars (\"part N of M\"): pass `part` for the next.",
      inputSchema: {
        agent: z.string().describe("worker name, or a result_id like 'claude-5-2'"),
        part: z.number().int().min(1).optional().describe("1-based part (default 1)"),
      },
    },
    (a) =>
      guard(() => {
        const r = rt.storedResult(a.agent)
        if (!r) return fail(`no stored result for "${a.agent}" yet`)
        const older =
          r.all.length > 1 && (a.part ?? 1) <= 1
            ? `\n[${r.all.length} results stored for this agent: ${r.all.join(", ")} — pass one as agent for an older one]`
            : ""
        return ok(`${textPart(r.text, a.part ?? 1, (n) => `read_result("${r.id}", part: ${n})`)}${older}`)
      }),
  )

  server.registerTool(
    "read_message",
    {
      description:
        'Read the FULL text of a bus message that was clipped (its id is in the "chars omitted" note). Comes in parts of ~20k chars ("part N of M"): pass `part` for the next.',
      inputSchema: { id: z.string().describe("message id, e.g. msg_…"), part: z.number().int().min(1).optional() },
    },
    (a) =>
      guard(() => {
        const r = rt.fullText({ messageId: a.id })
        if (!r) return fail(`no message "${a.id}" in this run`)
        return ok(textPart(r.text, a.part ?? 1, (n) => `read_message("${a.id}", part: ${n})`))
      }),
  )

  server.registerTool(
    "checkpoint",
    {
      description:
        "Save where you are, so a crash or a fresh session continues instead of starting over: goal, done so far, files touched, next steps, open questions (a few lines each). Call it when Baton asks, and before anything risky.",
      inputSchema: { note: z.string().describe("Goal / done so far / files touched / next steps / open questions") },
    },
    (a) =>
      guard(() => {
        rt.checkpoints.save(caller, a.note)
        return ok("checkpoint saved — carry on")
      }),
  )

  // ───────────── skills and team notes (every agent; each can be switched off in [features]) ─────────────
  const f = rt.config.features
  if (f.skills) {
    server.registerTool(
      "list_skills",
      { description: "List the skills available in this project (name and what each is for). Load one with load_skill.", inputSchema: {} },
      () =>
        guard(() => {
          const skills = [...rt.skills().values()]
          if (!skills.length) return ok("(no skills: add folders with a SKILL.md to .baton/skills/)")
          return ok(skills.map((x) => `- ${x.name}: ${x.description}`).join("\n"))
        }),
    )

    server.registerTool(
      "load_skill",
      {
        description:
          "Load a skill's full instructions (and the list of files it comes with). Use it before the part of the work the skill covers. Pass `file` to read one of those files.",
        inputSchema: {
          name: z.string(),
          file: z.string().optional().describe("One of the skill's files, e.g. references/mocking.md (omit for SKILL.md)"),
        },
      },
      (a) =>
        guard(() => {
          // "<skill>/<file>" in name is an alias for (name, file)
          const slash = a.file ? -1 : a.name.indexOf("/")
          const name = slash > 0 ? a.name.slice(0, slash) : a.name
          const file = slash > 0 ? a.name.slice(slash + 1) : a.file
          const skill = rt.skills().get(name.toLowerCase())
          if (!skill) return fail(`no skill "${name}" (list_skills shows them)`)
          if (file) {
            const text = readSkillFile(skill, file)
            return text === undefined ? fail(`skill "${skill.name}" has no file "${file}" (load_skill("${skill.name}") lists them)`) : ok(text)
          }
          rt.emit({ type: "log", data: { level: "info", message: `[${caller.info.name}] loaded skill ${skill.name}` } }, me)
          return ok(readSkill(skill))
        }),
    )
  }

  if (rt.config.features.notes) {
    server.registerTool(
      "note",
      {
        description:
          "Save a short fact about this project for the whole team (and future agents): conventions, gotchas, commands, decisions. One sentence; not progress updates.",
        inputSchema: { text: z.string().describe("e.g. 'integration tests need DB_URL=postgres://localhost/test'") },
      },
      (a) => guard(() => ok(addNote(rt.projectRoot, caller.info.name, a.text) ? "noted" : "already noted")),
    )
    server.registerTool(
      "recall",
      {
        description: "Search the team notes (facts earlier agents recorded about this project). Without a query: all of them.",
        inputSchema: { query: z.string().optional() },
      },
      (a) =>
        guard(() => {
          const found = searchNotes(rt.projectRoot, a.query)
          return ok(found.length ? found.map((n) => `- ${n.text}${n.author ? ` (${n.author})` : ""}`).join("\n") : "(no matching notes)")
        }),
    )
  }

  // ───────────── the team's PLAN (every agent) ─────────────
  server.registerTool(
    "plan_read",
    {
      description:
        "Read the team's PLAN: the living doc every agent shares for this run (goal, approach, decisions, open questions, who does what, a log). Returns the doc and its version; pass that version as base_version to plan_edit.",
      inputSchema: {},
    },
    () => guard(() => ok(formatPlanDoc(rt.planDoc.read()))),
  )
  server.registerTool(
    "plan_edit",
    {
      description:
        "Update one section of the team's PLAN (e.g. Decisions, Open questions, Approach): replace it, or append lines to it. A section that doesn't exist is created. base_version is the version you read: if someone changed that section since, nothing is written and you get the current doc — merge your change into it and retry with the new version.",
      inputSchema: {
        section: z.string().describe('Section heading, e.g. "Decisions" or "Open questions"'),
        text: z.string().describe("Markdown for the section body (no heading)"),
        base_version: z.number().int().min(0).describe("The version plan_read returned"),
        mode: z.enum(["replace", "append"]).optional().describe("replace (default): the section becomes `text`; append: add `text` at its end"),
      },
    },
    (a) =>
      guard(() => {
        const r = rt.planDoc.edit({ section: a.section, text: a.text, mode: a.mode, base: a.base_version, by: caller.info.name })
        if (!r.ok)
          return fail(`${r.error} — nothing was written. Merge your change into the current doc below and call plan_edit again with base_version ${r.doc.version}.

${formatPlanDoc(r.doc)}`)
        return ok(`PLAN updated: v${r.doc.version} (${a.section})`)
      }),
  )
  server.registerTool(
    "plan_note",
    {
      description: "Add a quick line to the Log of the team's PLAN (no version needed): progress that matters to others, a heads-up, a finding.",
      inputSchema: { text: z.string() },
    },
    (a) => guard(() => ok(`logged in the PLAN (v${rt.planDoc.note(a.text, caller.info.name).version})`)),
  )

  registerScreenTools(server, rt, caller)
  // learning from corrections: the lead may reword what Baton offers the user to save
  if (isLead && rt.config.learn.offer) {
    server.registerTool(
      "propose_rule",
      {
        description:
          "When the user corrects the team, Baton offers to save it as a rule. Reword the newest offer (or open one) so it holds next time: general (a class of cases, not this instance), with the project's real names, 'always'/'never' when the user said so. The user confirms in the inbox. target: note (team note), skill (house-style skill), rule (a house rule: commit-message pattern or a path not to touch).",
        inputSchema: {
          text: z.string().describe("The rule, one or two sentences, e.g. 'Raised surfaces use --shadow-raised, never a solid border.'"),
          target: z.enum(["note", "skill", "rule"]).optional(),
        },
      },
      (a) =>
        guard(() => {
          const r = rt.learning.propose(a.text, a.target, caller.info.name)
          return ok(`proposed to the user (${r.offerId}) — they confirm it in the inbox`)
        }),
    )
  }

  if (isLead || rt.config.budget.max_depth > 0) {
    server.registerTool(
      "spawn_agent",
      {
        description: (() => {
          const roles = [...rt.roles().values()]
          const skills = [...rt.skills().values()]
          return `Start a new coding agent. adapter: one of ${rt.registry
            .list()
            .map((x) => x.id)
            .join(
              ", ",
            )} or a configured profile (${Object.keys(rt.config.agents).join(", ") || "none"}); omitted → the role's adapter or ${rt.config.defaults.worker}. With \`task\` it starts at once and its result comes back to you.
${
  roles.length ? `\nRoles (role:): ${roles.map((r) => `${r.name}${r.access === "read-only" ? " [read-only]" : ""} — ${r.description}`).join("; ")}.` : ""
}${skills.length ? `\nSkills (skills:): ${skills.map((x) => `${x.name} — ${x.description}`).join("; ")}.` : ""}
Give each worker what it needs to succeed: ${[f.roles && "a role", "the files it owns", f.acceptance && "an acceptance command that proves it is done", "and instructions only it needs"].filter(Boolean).join(", ")}.`
        })(),
        inputSchema: {
          adapter: z.string().optional().describe("Which agent CLI (omit to use the role's or the default worker)"),
          task: z.string().optional(),
          name: z.string().optional(),
          label: z.string().optional().describe("2-3 word task label shown on the agent's card"),
          model: z.string().optional(),
          effort: z
            .string()
            .optional()
            .describe(
              "Reasoning effort: low, medium, high, xhigh or max, for agents that support it (claude, codex). Higher thinks longer and costs more; omit for the default (a role or setting may supply one)",
            ),
          ...(f.roles
            ? {
                role: z
                  .string()
                  .optional()
                  .describe("A role from the list (tester, reviewer, debugger, …): instructions, access and defaults for this kind of work"),
              }
            : {}),
          instructions: z.string().optional().describe("Extra instructions for this agent only (conventions, constraints, context it needs)"),
          ...(f.skills ? { skills: z.array(z.string()).optional().describe("Skills it starts with (it loads them with load_skill)") } : {}),
          files: z.array(z.string()).optional().describe("Files / globs it owns: claimed for it so others are warned off"),
          ...(f.acceptance
            ? { acceptance: z.string().optional().describe("A command that must pass before its result counts (e.g. 'bun test src/auth'). Baton runs it.") }
            : {}),
          access: z.enum(["read-only", "write"]).optional().describe("read-only: may not edit files (reviews, research, audits)"),
          mode: z.enum(["normal", "plan"]).optional().describe("plan: it only reads and plans until the user approves its plan, then carries it out"),
          count: z.number().int().min(1).max(10).optional().describe("Spawn several identical agents"),
          task_id: z.string().optional().describe("Plan task this agent works on (from plan_tasks)"),
          tier: z
            .enum(["small", "medium", "large"])
            .optional()
            .describe(
              "Task difficulty → model via [routing]: small for mechanical edits, large for hard reasoning. Omit (with model) and Baton routes by track record: the cheapest model that reliably passes this kind of task here",
            ),
          reason: z.string().optional().describe("Required when count > 1: why parallel agents help here (e.g. '3 independent modules, no shared files')"),
          isolation: z
            .enum(["worktree", "shared"])
            .optional()
            .describe("worktree (default): own git worktree, merge later · shared: edit the project directly"),
          review: z
            .boolean()
            .optional()
            .describe(
              "Auto-review loop: a reviewer (another vendor/model) checks its result, changes go back to it until approved; you get one result with the verdict history",
            ),
        },
      },
      (a) =>
        guard(async () => {
          const n = a.count ?? 1
          if (n > 1 && !a.reason?.trim())
            return fail("count > 1 needs a reason: say why parallel agents help (independent pieces, no shared files). Prefer one agent for coupled work.")
          // above the soft limit, the user decides (never the policy)
          const live = [...rt.agents.values()].filter((x) => !x.closing && !x.info.isOrchestrator).length
          const soft = rt.config.budget.soft_max_agents
          if (soft > 0 && live + n > soft) {
            const ok = await rt.askUser(
              me,
              `start ${n} more ${a.adapter} agent${n === 1 ? "" : "s"} (${live + n} total)?`,
              `${a.reason ?? "no reason given"}${a.task ? `\ntask: ${a.task.slice(0, 300)}` : ""}`,
              undefined,
              signal,
            )
            if (!ok) return fail(`the user declined starting more agents (${live} running). Reuse existing agents (send_message) or do it with fewer.`)
          }
          // no model / tier asked for: Baton picks by track record (explicit always wins)
          const route = await routeSpawn(rt, a)
          const adapterRef = a.adapter || route?.adapter
          const roleAdapter = a.role ? rt.roles().get(a.role.toLowerCase())?.adapter : undefined
          const adapterId = adapterOf(rt, adapterRef || roleAdapter)
          const tier = a.tier ?? route?.tier
          const model = a.model ?? route?.model ?? (tier ? rt.config.routing[adapterId]?.[tier] : undefined)
          // the run budget: a worker that would (by its track record) overrun it needs the user's OK
          const refusal = await budgetGate(rt, {
            from: me,
            adapter: adapterId,
            model,
            kind: route?.kind,
            task: taskText(a),
            n,
            costPerTask: route?.costPerTask,
            signal,
          })
          if (refusal) return fail(refusal)
          // the spawn as asked, minus model / tier: an escalated retry repeats it one tier up
          const base = {
            adapter: adapterRef ?? "",
            ...(a.effort ? { effort: a.effort } : {}),
            instructions: a.instructions,
            skills: a.skills,
            files: a.files,
            acceptance: a.acceptance,
            access: a.access,
            ...(a.mode ? { mode: a.mode } : {}),
            label: a.label,
            role: a.role,
            parentId: me,
            prompt: a.task,
            taskId: a.task_id,
            isolation: a.isolation,
            ...(a.review !== undefined ? { review: a.review } : {}),
          }
          const routed = route ? { kind: route.kind, basis: route.basis, ...(route.tier ? { tier: route.tier } : {}), why: route.why, retry: base } : undefined
          const names: string[] = []
          let effortNote = ""
          for (let i = 0; i < n; i++) {
            const info = await rt.spawn({
              ...base,
              name: a.name && n > 1 ? `${a.name}-${i + 1}` : a.name,
              model: a.model ?? route?.model,
              tier,
              ...(routed ? { routed } : {}),
            })
            names.push(info.name)
            if (a.effort && !info.effort) effortNote = ` (note: effort "${a.effort}" was not applied: ${info.adapter} doesn't support it)`
          }
          const roleNote =
            effortNote + (a.role && !rt.roles().has(a.role.toLowerCase()) ? ` (note: no role "${a.role}" is defined; list_roles shows them)` : "")
          // no skills given (directly or through the role): point the lead at the ones that fit the task
          const roleSkills = a.role ? rt.roles().get(a.role.toLowerCase())?.skills : undefined
          const fit =
            f.skills && !a.skills?.length && !roleSkills?.length
              ? suggestSkills([a.label, a.task, a.instructions].filter(Boolean).join("\n"), rt.skills().values())
              : []
          const skillNote = fit.length
            ? `\nskills that may fit (pass skills: next time, or tell the worker to load_skill them): ${fit.map((x) => x.name).join(", ")}`
            : ""
          const routeNote = route ? `\nrouting: ${route.why}` : ""
          return ok(`spawned: ${names.join(", ")}${a.task ? " (task dispatched)" : ""}${roleNote}${skillNote}${routeNote}\nbudget: ${budgetStatus(rt)}`)
        }),
    )
  }

  if (isLead) {
    server.registerTool(
      "read_checkpoint",
      {
        description: "Read a worker's latest checkpoint (where it is: goal, done, files, next steps), and Baton's automatic one when newer.",
        inputSchema: { agent: z.string().describe("Agent name") },
      },
      (a) =>
        guard(() => {
          const t = rt.findAgent(a.agent)
          if (!t) return fail(`no agent "${a.agent}"`)
          const cps = rt.checkpoints.latestFor(t)
          if (!cps.length) return ok(`${t.info.name} has no checkpoint yet`)
          return ok(cps.map((cp) => formatCheckpoint(cp).replace(/^Your checkpoint/, `${t.info.name}'s checkpoint`)).join("\n\n---\n\n"))
        }),
    )

    if (f.roles)
      server.registerTool(
        "list_roles",
        {
          description: "The roles you can give workers (spawn_agent role:), with what each is for, its access, model size, acceptance check and skills.",
          inputSchema: {},
        },
        () =>
          guard(() =>
            ok(
              [...rt.roles().values()]
                .map(
                  (r) =>
                    `- ${r.name}: ${r.description}${r.access === "read-only" ? " · read-only" : ""}${r.tier ? ` · ${r.tier}` : ""}${r.adapter ? ` · ${r.adapter}` : ""}${r.acceptance ? ` · done when \`${r.acceptance}\` passes` : ""}${r.skills?.length ? ` · skills: ${r.skills.join(", ")}` : ""}${r.source !== "builtin" ? ` (${r.source})` : ""}`,
                )
                .join("\n"),
            ),
          ),
      )

    server.registerTool(
      "poll_team",
      {
        description:
          "Ask several agents the same read-only question and get their answers side by side — for decisions (which approach, is it safe to ship, what's the root cause), not code. Default: every live worker; fresh: n starts n read-only agents just for the poll (adapters: which ones, round-robin) and stops them after. They answer in their next turn with edits refused. If it returns before everyone answered, call it again with poll_id.",
        inputSchema: {
          question: z.string().optional(),
          agents: z.array(z.string()).optional().describe("who to ask (default: every live worker)"),
          fresh: z.number().int().min(1).max(8).optional().describe("start this many fresh read-only agents for the poll instead"),
          adapters: z.array(z.string()).optional().describe('adapters for fresh agents (e.g. ["claude", "codex"])'),
          timeout_s: z.number().min(10).max(1800).optional(),
          poll_id: z.string().optional().describe("pick up a poll started earlier"),
        },
      },
      (a, extra) =>
        guard(async () => {
          const timeoutMs = (a.timeout_s ?? 300) * 1000
          let poll = a.poll_id ? getPoll(rt, a.poll_id) : undefined
          if (a.poll_id && !poll) return fail(`no poll ${a.poll_id} (polls are kept 30 minutes after they finish)`)
          if (!poll) {
            if (!a.question?.trim()) return fail("question is required")
            poll = await startPoll(rt, { question: a.question, agents: a.agents, fresh: a.fresh, adapters: a.adapters, from: me, timeoutMs })
          }
          const holdMs = holdFor(caller.info.adapter, extra?._meta?.progressToken, timeoutMs)
          const stop = keepAlive(extra, timeoutMs, (el) => `poll: waiting ${secs(el)}s for answers`)
          let timer: ReturnType<typeof setTimeout> | undefined
          const res = await Promise.race([
            poll.done,
            new Promise<undefined>((r) => {
              timer = setTimeout(() => r(undefined), holdMs)
            }),
          ]).finally(() => {
            clearTimeout(timer)
            stop()
          })
          if (res) return ok(formatPoll(res))
          const snap = poll.snapshot()
          const waiting = snap.answers.filter((x) => x.text === "still thinking").map((x) => x.agent)
          return ok(`${formatPoll(snap)}\n\n(still waiting for ${waiting.join(", ")} — call poll_team with poll_id "${poll.pollId}" to keep waiting)`)
        }),
    )

    server.registerTool(
      "pick_agent",
      {
        description:
          "Who should do this task? Ranks the installed agents by their track record in THIS project on this kind of task (merged work, review verdicts, failures) and cost per success, and suggests a model tier. Use it before spawning for anything non-trivial.",
        inputSchema: { task: z.string(), candidates: z.array(z.string()).optional().describe("adapters to compare (default: every installed one)") },
      },
      (a) =>
        guard(async () => {
          const { kind, picks } = await pickForTask(rt, a.task, a.candidates)
          const lines = picks.map((p, i) => `${i + 1}. ${p.adapter}${p.model ? ` (${p.model})` : ""} — ${p.why}`)
          const role = roleFor(a.task)
          const roleLine = role && rt.roles().has(role) ? ` · suggested role: ${role}` : ""
          // skills that fit the task (marked when the suggested role already brings them)
          const roleSkills = new Set(role ? (rt.roles().get(role)?.skills ?? []) : [])
          const fit = f.skills ? suggestSkills(a.task, rt.skills().values()) : []
          const skillLine = fit.length
            ? `\nsuggested skills (spawn_agent skills:): ${fit.map((x) => `${x.name}${roleSkills.has(x.name) ? ` (comes with role ${role})` : ""} — ${x.description}`).join("; ")}`
            : ""
          return ok(
            `task kind: ${kind} · suggested tier: ${picks[0]?.tier ?? "medium"}${roleLine}${skillLine}\n${lines.join("\n")}\nPrefer a different vendor than the author for reviews.`,
          )
        }),
    )

    const agentRef = (name: string) => {
      const t = rt.findAgent(name)
      if (!t) throw new Error(`no agent "${name}"`)
      return t
    }

    server.registerTool(
      "merge",
      {
        description:
          "Merge an agent's worktree changes into the project (three-way, runs workspace.verify first if configured). Returns merged files, or the conflicting files. Refuses while a review you asked for is unresolved, unless force is true. Refuses a worktree that breaks the house rules (commit messages, forbidden paths, diff size); force then asks the user to approve it in the inbox.",
        inputSchema: {
          agent: z.string(),
          force: z
            .boolean()
            .optional()
            .describe(
              "merge even though the latest review is pending, failed or asked for changes; for house-rule violations it asks the user (only their yes lands it)",
            ),
        },
      },
      (a) =>
        guard(async () => {
          const t = agentRef(a.agent)
          const rv = await rt.collab.reviewState(t.info.agentId)
          if (!a.force && rv.state !== "none" && rv.state !== "approved") {
            const why = {
              pending: `${rv.reviewer} hasn't submitted its review of ${t.info.name} yet — wait_for_results first`,
              unfinished: `${rv.reviewer} stopped without reviewing ${t.info.name} (no verdict) — request_review with a different reviewer`,
              changes_requested: `${rv.reviewer} requested changes from ${t.info.name} — have them addressed and reviewed again`,
              stale: `${t.info.name} changed its work after ${rv.reviewer}'s review — request_review again`,
            }[rv.state]
            return fail(`not merged: ${why}. (Merge anyway with force: true and tell the user it was unreviewed.)`)
          }
          const r = await rt.collab.merge(t.info.agentId, me, { force: a.force })
          if (r.status === "merged") return ok(`merged ${t.info.name}: ${r.files.map((f) => `${f.path} +${f.added} −${f.removed}`).join(", ")}`)
          if (r.status === "empty") return ok(`${t.info.name} has no changes to merge`)
          return fail(
            `${r.status}: ${r.detail ?? ""}${r.status === "conflict" ? ` — call sync("${t.info.name}") so the agent resolves them in its worktree, then merge again` : ""}`,
          )
        }),
    )

    server.registerTool(
      "sync",
      {
        description: "Bring the project's latest state into an agent's worktree; conflicts are left as markers and the agent is asked to resolve them.",
        inputSchema: { agent: z.string() },
      },
      (a) =>
        guard(async () => {
          const t = agentRef(a.agent)
          const r = await rt.collab.sync(t.info.agentId)
          return ok(
            r.clean
              ? `${t.info.name} is up to date with the project`
              : `${t.info.name} has conflicts in ${r.conflicts.join(", ")}; it was asked to resolve them`,
          )
        }),
    )

    server.registerTool(
      "get_diff",
      {
        description:
          "Unified diff of an agent's unmerged changes (optionally limited to paths). stat: true gives only the per-file +/− summary (start there for big changes). Long diffs come in pages: pass the returned next offset to read on.",
        inputSchema: {
          agent: z.string(),
          paths: z.array(z.string()).optional(),
          stat: z.boolean().optional().describe("only the per-file +added −removed summary"),
          offset: z.number().int().min(0).optional().describe("byte offset to start the page at (from the previous page's 'next offset')"),
          max_bytes: z.number().int().min(1000).max(100_000).optional().describe("page size (default 30000)"),
        },
      },
      (a) =>
        guard(async () => {
          const t = agentRef(a.agent)
          const d = await rt.collab.diff(t.info.agentId, a.paths ?? [])
          if (!d.trim()) return ok("(no changes)")
          if (a.stat) {
            const files = diffStat(d)
            const added = files.reduce((n, x) => n + x.added, 0)
            const removed = files.reduce((n, x) => n + x.removed, 0)
            const rows = files.map((x) => `${x.path} ${x.binary ? "(binary)" : `+${x.added} −${x.removed}`}`)
            return ok(`${rows.join("\n")}\n${files.length} file(s), +${added} −${removed}, ${Buffer.byteLength(d, "utf8")} bytes of diff`)
          }
          const { page, next, total } = pageText(d, a.offset ?? 0, a.max_bytes ?? 30_000)
          const start = Math.min(a.offset ?? 0, total)
          if (next === undefined && start === 0) return ok(page)
          const tail =
            next !== undefined
              ? `[bytes ${start}–${next} of ${total}; next offset ${next} of total ${total} — call get_diff again with offset: ${next}]`
              : `[bytes ${start}–${total} of ${total}; end of diff]`
          return ok(`${page}${page.endsWith("\n") || !page ? "" : "\n"}${tail}`)
        }),
    )

    server.registerTool(
      "request_review",
      {
        description:
          "Have another agent review an agent's changes (default reviewer: a different vendor, e.g. Codex reviews Claude). The verdict comes back to you as a result message.",
        inputSchema: { agent: z.string(), reviewer: z.string().optional().describe("adapter id, profile, or an existing agent's name") },
      },
      (a) =>
        guard(async () => {
          const t = agentRef(a.agent)
          const r = await rt.collab.requestReview(t.info.agentId, { reviewer: a.reviewer, requester: me })
          return ok(`${r.reviewer} is reviewing ${t.info.name}`)
        }),
    )

    server.registerTool(
      "plan_tasks",
      {
        description:
          "Record the task plan (a DAG) before dispatching. Shown to the user; if plan approval is enabled this waits for their decision. Then pass task_id to spawn_agent.",
        inputSchema: {
          tasks: z
            .array(
              z.object({
                id: z.string().optional(),
                title: z.string(),
                description: z.string().optional(),
                deps: z.array(z.string()).optional(),
                files: z.array(z.string()).optional(),
                acceptance: z.string().optional(),
                boundaries: z.array(z.string()).optional().describe('What the worker must not touch, e.g. "don\'t change src/api"'),
                done_when: z.array(z.string()).optional().describe("Plain-language conditions that make the task done"),
                evidence: z
                  .enum(["screenshots", "none"])
                  .optional()
                  .describe("screenshots: the worker's result must list screenshot paths proving the UI works"),
              }),
            )
            .min(1),
        },
      },
      (a) =>
        guard(async () => {
          const r = await rt.whileBlocked(me, () => rt.collab.plan(a.tasks, undefined, signal))
          if (!r.approved) return fail(`plan rejected by the user${r.notes ? `: ${r.notes}` : ""} — revise it`)
          rt.planDoc.syncTasks(caller.info.name)
          return ok(`plan recorded (${r.ids.join(", ")})${r.notes ? `; user notes: ${r.notes}` : ""}\nbudget: ${budgetStatus(rt)} — plan the work to fit it`)
        }),
    )

    server.registerTool(
      "propose_spec",
      {
        description:
          "Spec-first: propose SPEC.md and the acceptance tests (failing for now) before any code. Baton runs the tests once in a scratch worktree (they should fail: red), shows the user spec, tests and red run in one card, and waits for the verdict. Approved: the files are committed, become every worker's acceptance check and workers may not edit them.",
        inputSchema: {
          spec_markdown: z.string().describe("SPEC.md: goal, non-goals, assumptions, interfaces, acceptance criteria as concrete checks"),
          tests: z
            .array(z.object({ path: z.string().describe("relative to the project"), content: z.string() }))
            .min(1)
            .describe("The acceptance test files themselves"),
          acceptance_command: z.string().describe("The command that runs them, e.g. `bun test test/spec`"),
        },
      },
      (a) =>
        guard(async () => {
          const r = await rt.whileBlocked(me, () =>
            rt.spec.propose(me, { markdown: a.spec_markdown, tests: a.tests, command: a.acceptance_command }, { signal }),
          )
          const red = `red run: ${r.red.note}`
          if (!r.approved)
            return fail(
              `the user requested changes to the spec${r.notes ? `: ${r.notes}` : ""} (${red}). Revise the spec and/or tests and call propose_spec again — don't start work yet.`,
            )
          return ok(
            [
              `spec approved (${red})${r.notes ? `; user notes: ${r.notes}` : ""}.`,
              r.commit
                ? `Committed as ${r.commit.slice(0, 10)}: ${r.protected?.join(", ")}.`
                : `Files written to the project (${r.commitNote ?? "not committed"}).`,
              `Every worker you spawn now gets \`${a.acceptance_command.trim()}\` as its acceptance check, and may not change ${r.protected?.join(", ")}.`,
              "Plan and spawn the work; after merging, call check_spec() and report when it is green.",
            ].join("\n"),
          )
        }),
    )

    server.registerTool(
      "check_spec",
      {
        description: "Spec-first: run the approved acceptance command in the project (after merging). Green = the spec is met.",
        inputSchema: {},
      },
      () =>
        guard(async () => {
          const r = await rt.spec.check(me)
          return r.ok ? ok(`spec green ✓\n${r.output}`) : fail(`spec still red (exit ${r.code ?? "timeout"}):\n${r.output}`)
        }),
    )

    server.registerTool(
      "read_report",
      {
        description:
          "Read a report a worker handed back with submit_report (its result names the id). Without an id: the reports of this run. Long reports come in pages: pass the returned next offset.",
        inputSchema: {
          id: z.string().optional(),
          offset: z.number().int().min(0).optional(),
          max_bytes: z.number().int().min(1000).max(100_000).optional().describe("page size (default 30000)"),
        },
      },
      (a) =>
        guard(() => {
          if (!a.id) {
            const ids = listReports(rt.projectRoot, rt.runId)
            return ok(ids.length ? ids.map((x) => `- ${x}`).join("\n") : "(no reports in this run)")
          }
          const text = readReport(rt.projectRoot, rt.runId, a.id)
          if (text === undefined) return fail(`no report "${a.id}" (read_report() lists them)`)
          const { page, next, total } = pageText(text, a.offset ?? 0, a.max_bytes ?? 30_000)
          return ok(next === undefined ? page : `${page}\n[bytes ${a.offset ?? 0}–${next} of ${total} — call read_report again with offset: ${next}]`)
        }),
    )

    server.registerTool(
      "update_task",
      {
        description: "Update a plan task's state.",
        inputSchema: {
          task_id: z.string(),
          state: z.enum(["submitted", "working", "input_required", "completed", "failed", "canceled", "rejected"]),
          note: z.string().optional(),
        },
      },
      (a) =>
        guard(() => {
          rt.collab.updateTask(a.task_id, a.state, a.note)
          return ok("ok")
        }),
    )

    server.registerTool(
      "wait_for_results",
      {
        description:
          "Wait until the given agents (default: every agent you dispatched work to) report results, or until timeout_s (default 120). Returns their results plus anything already queued in your inbox. Returns at once when the user sends you a message: answer them, then call it again if needed. If it returns 'still waiting', tell the user where things stand and call it again.",
        inputSchema: { agents: z.array(z.string()).optional(), timeout_s: z.number().min(1).max(1800).optional() },
      },
      (a, extra) =>
        guard(async () => {
          const started = performance.now()
          const timeoutMs = (a.timeout_s ?? 120) * 1000
          for (const n of a.agents ?? []) agentRef(n)
          const wanted = new Set(
            (
              a.agents ??
              [...rt.agents.values()]
                .filter(
                  (x) => x.resultTo.has(me) || (x.busy && x.info.parentId === me) || caller.inbox.some((m) => m.kind === "result" && m.from === x.info.agentId),
                )
                .map((x) => x.info.name)
            ).map((n) => n.toLowerCase()),
          )
          const fmt = formatMessages
          if (wanted.size === 0) {
            const user = userLines(rt.takeInputsForWait(me), "wait_for_results")
            return ok([user, fmt(rt.drainInbox(me))].filter(Boolean).join("\n\n---\n\n") || "(nothing pending: no agent is working for you)")
          }

          // The readiness check runs synchronously against the inbox before the waiter is
          // registered, so results queued earlier and results arriving during the wait are both seen.
          const holdMs = holdFor(caller.info.adapter, extra?._meta?.progressToken, timeoutMs)
          const busyNames = () => [...wanted].filter((w) => !caller.inbox.some((m) => m.kind === "result" && m.fromName.toLowerCase() === w))
          const stop = keepAlive(extra, timeoutMs, (el) => `waiting ${secs(el)}s for ${busyNames().join(", ") || "results"}`)
          let msgs: Awaited<ReturnType<typeof rt.waitInbox>>
          try {
            msgs = await rt.waitInbox(
              me,
              holdMs,
              (inbox) => [...wanted].every((w) => inbox.some((m) => m.kind === "result" && m.fromName.toLowerCase() === w)),
              signal,
            )
          } finally {
            stop()
          }
          if (signal?.aborted) return ok("(cancelled)")
          const elapsed = performance.now() - started
          const pending = [...wanted].filter((w) => !msgs.some((m) => m.kind === "result" && m.fromName.toLowerCase() === w))
          // the user wrote while this waited: their message comes first, and this returns now
          const user = userLines(rt.takeInputsForWait(me), "wait_for_results")
          const text = [user, fmt(msgs) || (user ? "" : "(no results yet)")].filter(Boolean).join("\n\n---\n\n")
          if (!pending.length) return ok(text)
          const describe = (name: string) => {
            const t = rt.findAgent(name)
            const view = t && rt.state.agents.get(t.info.agentId)
            if (!t || !view) return name
            const asks = [...rt.state.approvals.values()].filter((p) => p.agentId === t.info.agentId)
            const ask = asks.length ? `, ${asks.length} approval(s) pending — list_approvals / answer_approval` : ""
            return `${t.info.name} (${view.status}${ask})`
          }
          const why = user
            ? " — returned early because the user sent you a message"
            : elapsed + 50 < timeoutMs
              ? ` — returned early so your MCP client doesn't time out (~${secs(holdMs)}s per call); call wait_for_results again to keep waiting`
              : " — timeout reached; call wait_for_results again to keep waiting"
          return ok(
            `${text}\n\nstill waiting after ${secs(elapsed)}s (of timeout_s ${secs(timeoutMs)}): ${pending.length} agent(s) not done: ${pending.map(describe).join(", ")}${why}`,
          )
        }),
    )

    server.registerTool(
      "list_approvals",
      {
        description:
          "Pending approval requests from your workers (an agent in awaiting_approval is blocked until one is answered): agent, request id, what it wants to run, age. Answer with answer_approval.",
        inputSchema: {},
      },
      () =>
        guard(() => {
          const pending = [...rt.state.approvals.values()].filter((p) => p.agentId !== me).sort((x, y) => x.ts - y.ts)
          if (!pending.length) return ok("(no pending approvals)")
          return ok(
            pending
              .map((p) => {
                const who = rt.state.agents.get(p.agentId)?.name ?? p.agentId
                const detail = p.detail ? `\n    ${p.detail.slice(0, 500).replace(/\n/g, "\n    ")}` : ""
                const opts = p.options.map((o) => o.kind).join(", ")
                return `- [${p.requestId}] ${who}: ${p.title}${p.kind ? ` (${p.kind})` : ""} · ${ago(p.ts)} ago · options: ${opts}${detail}`
              })
              .join("\n"),
          )
        }),
    )

    server.registerTool(
      "answer_approval",
      {
        description:
          "Allow or deny a worker's pending approval request (ids from list_approvals). always: true also remembers the decision for matching requests from now on.",
        inputSchema: {
          request_id: z.string(),
          allow: z.boolean(),
          always: z.boolean().optional().describe("remember this decision (allow_always / reject_always) when the agent offers it"),
        },
      },
      (a) =>
        guard(async () => {
          const p = rt.state.approvals.get(a.request_id)
          if (!p) return fail(`no pending approval "${a.request_id}" (already answered or timed out? list_approvals shows the current ones)`)
          if (p.agentId === me) return fail("that request is addressed to the user, not to you")
          if (p.kind === "delegate") return fail("that is a question for the user (not a tool approval); only they can answer it")
          const want = a.allow
            ? a.always
              ? ["allow_always", "allow_once"]
              : ["allow_once", "allow_always"]
            : a.always
              ? ["reject_always", "reject_once"]
              : ["reject_once", "reject_always"]
          const opt = want.map((k) => p.options.find((o) => o.kind === k)).find(Boolean)
          if (!opt) return fail(`request offers no ${a.allow ? "allow" : "deny"} option (options: ${p.options.map((o) => o.kind).join(", ")})`)
          await rt.resolvePermission(p.agentId, p.requestId, opt.optionId, "user", caller.info.name)
          const who = rt.state.agents.get(p.agentId)?.name ?? p.agentId
          return ok(`${opt.kind} → ${who}: ${p.title}`)
        }),
    )

    server.registerTool("interrupt_agent", { description: "Interrupt an agent's current turn.", inputSchema: { name: z.string() } }, (a) =>
      guard(async () => {
        const t = rt.findAgent(a.name)
        if (!t) return fail(`no agent "${a.name}"`)
        await rt.interrupt(t.info.agentId)
        return ok(`interrupted ${t.info.name}`)
      }),
    )

    server.registerTool("kill_agent", { description: "Stop and remove an agent.", inputSchema: { name: z.string() } }, (a) =>
      guard(async () => {
        const t = rt.findAgent(a.name)
        if (!t) return fail(`no agent "${a.name}"`)
        if (t.info.isOrchestrator) return fail("cannot kill the orchestrator")
        await rt.kill(t.info.agentId)
        return ok(`killed ${t.info.name}`)
      }),
    )

    server.registerTool(
      "set_label",
      { description: "Set the short task label shown on an agent's card.", inputSchema: { name: z.string(), label: z.string() } },
      (a) =>
        guard(() => {
          const t = rt.findAgent(a.name)
          if (!t) return fail(`no agent "${a.name}"`)
          rt.rename(t.info.agentId, undefined, a.label)
          return ok("ok")
        }),
    )

    server.registerTool(
      "set_title",
      {
        description:
          'Name this conversation once you understand the task: a short title (≤ 60 chars, e.g. "Fix the login redirect loop") shown in the history list, the header and the terminal tab. A name the user gave stays.',
        inputSchema: { text: z.string() },
      },
      (a) =>
        guard(() => {
          const title = rt.setTitle(a.text, "lead")
          return ok(rt.state.titleBy === "user" ? `the user named this run "${title}"; it stays` : `title: ${title}`)
        }),
    )

    // ───────────── shipping: PRs and the merge train (gh) ─────────────
    server.registerTool(
      "ship",
      {
        description:
          "Open a pull request from a worker's work (merged into the project or still in its worktree) or a branch: one commit on a fresh baton/ship-… branch off origin/<default>, pushed, PR body = the worker's result + a Verification section. Returns the PR number.",
        inputSchema: {
          agent: z.string().optional().describe("the worker whose work to ship"),
          branch: z.string().optional().describe("or: a branch (local or on the remote) to ship as one commit"),
          title: z.string().optional(),
          body: z.string().optional().describe("PR description (default: the worker's result)"),
          draft: z.boolean().optional(),
        },
      },
      (a) =>
        guard(async () => {
          const ref = a.agent ?? a.branch
          if (!ref) return fail("pass agent or branch")
          const r = await ship(shipCtx(rt), ref, { title: a.title, body: a.body, draft: a.draft })
          return ok(`opened #${r.number}: ${r.url} (${r.branch} → ${r.base}, ${r.files.length} file(s)). Next: ci_status(${r.number}) or train([${r.number}]).`)
        }),
    )

    server.registerTool(
      "ci_status",
      {
        description:
          "Per-check CI status of a pull request; for failed jobs, the log lines that matter (bun (fail) lines, test:ci FLAKY/FAILING verdicts, tsc/biome errors) and whether the failure looks flaky, infrastructural or real.",
        inputSchema: { pr: z.number().int().positive() },
      },
      (a) => guard(async () => ok(formatCi(await ciStatus(shipCtx(rt), a.pr)))),
    )

    server.registerTool(
      "pr_update",
      {
        description:
          "Merge origin/<default> into a PR's branch and push (never forced). On conflicts it reports the files and hands them to the worker that wrote the PR (the merge waits in a worktree); call pr_update again once they're resolved to commit and push.",
        inputSchema: { pr: z.number().int().positive() },
      },
      (a) => guard(async () => ok(formatUpdate(await prUpdate(shipCtx(rt), a.pr)))),
    )

    server.registerTool(
      "pr_merge",
      {
        description:
          "Squash-merge a PR when all its checks passed; refuses otherwise. force: true asks the user to approve merging anyway in the inbox (only their yes merges). Never bypasses repository rules.",
        inputSchema: { pr: z.number().int().positive(), force: z.boolean().optional() },
      },
      (a) =>
        guard(async () => {
          const r = await prMerge(shipCtx(rt), a.pr, { force: a.force })
          return r.merged ? ok(r.detail) : fail(r.detail)
        }),
    )

    server.registerTool(
      "train",
      {
        description:
          "Merge train: queue PRs and land them one at a time in the background — update each from the default branch, wait for its checks, retry a flaky or infrastructural failure once, squash-merge when green, then the next. Stops and messages you with the log excerpt on anything else. No prs: show the train. stop: true halts it after the current step.",
        inputSchema: { prs: z.array(z.number().int().positive()).optional(), stop: z.boolean().optional() },
      },
      (a) =>
        guard(() => {
          const t = trainFor(rt)
          if (a.stop) {
            t.stop()
            return ok(`stopping: ${t.line()}`)
          }
          if (!a.prs?.length) return ok(`${t.line()}${t.running ? "" : " (idle)"}`)
          return ok(`${startTrain(rt, a.prs)}\nYou get a message when it finishes or stops.`)
        }),
    )
  }

  return server
}

type RpcMsg = { method?: unknown; id?: unknown; params?: { requestId?: unknown; _meta?: { progressToken?: unknown } } } | null | undefined
const rpcMsgs = (body: unknown): RpcMsg[] => (Array.isArray(body) ? body : [body]) as RpcMsg[]

/**
 * Tool calls still being answered, per agent token and JSON-RPC id. The server is stateless (one
 * McpServer per POST), so a client's `notifications/cancelled` (the MCP SDK client sends it when a
 * call is aborted or times out) arrives on a different POST than the call it cancels, and the client
 * keeps the call's HTTP stream open. Without this the cancelled wait_for_results stayed
 * registered and swallowed the user's next message (see mcp.test.ts).
 */
const inflight = new Map<string, AbortController>()
const callKey = (token: string, id: unknown) => `${token}\0${typeof id}:${String(id)}`

function wantsProgress(body: unknown): boolean {
  const msgs = rpcMsgs(body)
  return msgs.some((m) => m?.method === "tools/call" && m.params?._meta?.progressToken !== undefined)
}

export interface McpHttpServer {
  url: string
  port: number
  stop(): void
}

export function startMcpServer(rt: Runtime, port = 0): McpHttpServer {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    async fetch(req) {
      if (!hostAllowed(req.headers.get("host"))) return misdirected()
      const url = new URL(req.url)
      // identity: the per-agent token, as a bearer header (preferred — never visible in `ps`) or in the path
      const m = /^\/mcp(?:\/([\w-]+))?\/?$/.exec(url.pathname)
      if (!m) return new Response("not found", { status: 404 })
      const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
      const token = bearer ?? m[1]
      const caller = token ? [...rt.agents.values()].find((a) => a.token === token) : undefined
      if (!caller || caller.closing) return new Response("unknown agent token", { status: 401 })
      if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } })
      // A request carrying a progressToken gets an SSE response so progress notifications (the
      // keep-alive for long waits) reach the client; everything else stays a plain JSON reply.
      const body: unknown = await req
        .clone()
        .json()
        .catch(() => undefined)
      const stream = wantsProgress(body)
      const msgs = rpcMsgs(body)
      for (const m of msgs)
        if (m?.method === "notifications/cancelled" && m.params?.requestId !== undefined) inflight.get(callKey(caller.token, m.params.requestId))?.abort()
      // aborted when the client goes away or cancels the call (whichever comes first)
      const ac = new AbortController()
      const abort = () => ac.abort()
      if (req.signal.aborted) abort()
      else req.signal.addEventListener("abort", abort, { once: true })
      const calls = msgs.filter((m) => m?.method === "tools/call" && m.id !== undefined).map((m) => callKey(caller.token, m?.id))
      for (const k of calls) inflight.set(k, ac)
      const done = () => {
        req.signal.removeEventListener("abort", abort)
        for (const k of calls) if (inflight.get(k) === ac) inflight.delete(k)
      }
      const mcp = buildMcpServer(rt, caller, ac.signal)
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !stream })
      const close = () => {
        done()
        queueMicrotask(() => void mcp.close().catch(() => {}))
      }
      if (stream) {
        // the response streams after handleRequest returns: tear down once the final reply is sent
        const send = transport.send.bind(transport)
        transport.send = async (msg, opts) => {
          await send(msg, opts)
          if ("id" in msg && ("result" in msg || "error" in msg)) close()
        }
        req.signal.addEventListener("abort", close, { once: true })
      }
      await mcp.connect(transport)
      try {
        return await transport.handleRequest(req)
      } finally {
        // stateless: tear down after the response is produced
        if (!stream) close()
      }
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, port: server.port as number, stop: () => server.stop(true) }
}

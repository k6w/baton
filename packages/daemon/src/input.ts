import { addNote, FEATURES, type FeatureKey, isFeature, readNotes, setFeature } from "@batonsh/kernel"
/**
 * Main-input router. One line from the user can be:
 *   /command args          → daemon command (spawn, kill, mode, …)
 *   @name [@name2] text    → straight to those agents (bypassing the orchestrator)
 *   @all text / @role:x    → broadcast
 *   !name                  → interrupt that agent (!all for everyone)
 *   anything else          → the orchestrator
 */
import { fetchIssue, issueTask, openPr, planPr } from "./github.ts"
import { listRecipes, renderRecipe } from "./recipes.ts"
import type { Runtime } from "./runtime.ts"

export interface InputResult {
  routedTo: string[]
  /** The pending inputs it created (see `input.pending`): cancel / edit them by id until delivered. */
  inputIds?: string[]
  command?: string
  output?: string
}

export const DAEMON_COMMANDS: Record<string, string> = {
  spawn: "/spawn <adapter|profile> [count] [label…] — start agents (e.g. /spawn codex 5 typo hunt)",
  kill: "/kill <name|all> — stop agents",
  interrupt: "/interrupt <name|all> — interrupt current turns",
  mode: "/mode <orchestrator|solo|…> — switch orchestrator playbook",
  autonomy: "/autonomy <normal|ask|auto|yolo> — how freely every agent acts (shift+tab cycles)",
  yolo: "/yolo — toggle YOLO for every agent: no prompts, no sandbox",
  model: "/model <name> <model> — switch an agent's model",
  label: "/label <name> <text> — set an agent's card label",
  rename: "/rename <name> <new-name>",
  agents: "/agents — list agents and installed adapters",
  merge: "/merge <agent|all> — merge worktree changes into the project",
  undo: "/undo [agent] — undo the last merge (three-way: later edits are kept)",
  sync: "/sync <agent> — bring the project's latest state into an agent's worktree",
  review: "/review <agent> [reviewer] — cross-vendor review of an agent's changes",
  diff: "/diff <agent> — show what an agent changed",
  plan: "/plan approve|reject [notes] — decide on the orchestrator's proposed plan",
  recipe: "/recipe <name> <task> — run a proven multi-agent workflow (best-of-3, plan-execute, …)",
  issue: "/issue <n|url> — hand a GitHub issue to the orchestrator",
  pr: "/pr [title] — preview a pull request from what this run merged · /pr confirm [title] — push + open it",
  approve: "/approve [all] — approve the oldest (or all) pending requests",
  deny: "/deny [all] — deny the oldest (or all) pending requests",
}

/** `who`: the person who typed it (shared runs) — the receiving agent's next turn is attributed to them. */
export async function handleInput(rt: Runtime, raw: string, opts: { who?: string } = {}): Promise<InputResult> {
  const text = raw.trim()
  if (!text) return { routedTo: [] }

  if (text.startsWith("/")) return await handleCommand(rt, text, opts)

  if (text.startsWith("!")) {
    const target = text.slice(1).trim() || "all"
    const targets = target === "all" ? [...rt.agents.values()].filter((a) => a.busy) : [rt.findAgent(target)].filter(Boolean)
    for (const t of targets) await rt.interrupt(t!.info.agentId)
    return { routedTo: targets.map((t) => t!.info.name), command: "interrupt" }
  }

  // leading @mentions
  const mentions: string[] = []
  let rest = text
  while (true) {
    const m = /^@([\w.:*-]+)[,\s]*/.exec(rest)
    if (!m) break
    mentions.push(m[1] as string)
    rest = rest.slice(m[0].length)
  }
  if (mentions.length) {
    if (!rest.trim()) throw new Error("message is empty")
    const targets = new Map<string, { agentId: string; name: string }>()
    for (const mention of mentions) {
      const recipients = rt.resolveRecipients(mention === "all" ? "*" : mention)
      if (recipients.length === 0) throw new Error(`no agent matches @${mention}`)
      for (const r of recipients) targets.set(r.info.agentId, { agentId: r.info.agentId, name: r.info.name })
    }
    // each agent gets it as the user's own input: pending until it reads it (input.* events)
    const inputIds: string[] = []
    for (const t of targets.values()) inputIds.push(await rt.userInput(t.agentId, rest, { who: opts.who }))
    return { routedTo: [...targets.values()].map((t) => t.name), inputIds }
  }

  const orch = await rt.ensureOrchestrator()
  const inputId = await rt.userInput(orch.info.agentId, text, { who: opts.who })
  return { routedTo: [orch.info.name], inputIds: [inputId] }
}

async function handleCommand(rt: Runtime, text: string, opts: { who?: string } = {}): Promise<InputResult> {
  const [cmdRaw, ...args] = text.slice(1).split(/\s+/)
  const cmd = (cmdRaw ?? "").toLowerCase()
  const byName = (n: string | undefined) => {
    if (!n) throw new Error("agent name required")
    const a = rt.findAgent(n)
    if (!a) throw new Error(`no agent "${n}"`)
    return a
  }
  // a switched-off feature explains how to turn it on instead of acting as if it were empty
  const off = (key: FeatureKey) => {
    const f = FEATURES.find((x) => x.key === key)
    return { routedTo: [], command: cmd, output: `${f?.label ?? key} are off. /features ${key} on turns them on (or /settings → Team features).` }
  }
  switch (cmd) {
    case "features": {
      // /features · /features notes on · /features roles off
      const [key, val] = [args[0]?.toLowerCase(), args[1]?.toLowerCase()]
      if (key && isFeature(key)) {
        const on = val ? ["on", "true", "yes", "1"].includes(val) : !rt.config.features[key]
        setFeature(rt.projectRoot, key, on)
        rt.config.features[key] = on
        return {
          routedTo: [],
          command: cmd,
          output: `${FEATURES.find((f) => f.key === key)?.label}: ${on ? "on" : "off"} (.baton/config.toml) · applies to agents started from now on`,
        }
      }
      if (key) throw new Error(`no feature "${key}" (${FEATURES.map((f) => f.key).join(", ")})`)
      return {
        routedTo: [],
        command: cmd,
        output: `${FEATURES.map((f) => `${rt.config.features[f.key] ? "✓" : "✗"} ${f.key.padEnd(11)} ${f.what}`).join("\n")}\n/features <name> on|off`,
      }
    }
    case "spawn": {
      // /spawn [role] [adapter] [count] [label…] — any part optional: `/spawn tester`, `/spawn codex 3 hunt`,
      // `/spawn tester codex 2 auth tests`; no adapter → the role's, else the default worker
      const roles = rt.roles()
      const known = (x?: string) => !!x && (!!rt.registry.get(x) || !!rt.config.agents[x])
      let role: string | undefined
      if (args[0] && roles.has(args[0].toLowerCase()) && !known(args[0])) role = args.shift()?.toLowerCase()
      const adapter = known(args[0]) ? (args.shift() as string) : ""
      let count = 1
      if (args[0] && /^\d+$/.test(args[0])) count = Math.min(16, Number(args.shift()))
      const label = args.join(" ") || role || undefined
      const names: string[] = []
      for (let i = 0; i < count; i++) names.push((await rt.spawn({ adapter, label, ...(role ? { role } : {}) })).name)
      return { routedTo: names, command: cmd, output: `spawned ${names.join(", ")}${role ? ` as ${role}` : ""}` }
    }
    case "roles": {
      if (!rt.config.features.roles) return off("roles")
      const lines = [...rt.roles().values()].map(
        (r) => `${r.name.padEnd(12)} ${r.description}${r.access === "read-only" ? " · read-only" : ""}${r.source !== "builtin" ? ` · ${r.source}` : ""}`,
      )
      return { routedTo: [], command: cmd, output: `${lines.join("\n")}\n/spawn <role> starts one · add your own in .baton/roles/<name>.md` }
    }
    case "skills": {
      if (!rt.config.features.skills) return off("skills")
      const list = [...rt.skills().values()]
      return {
        routedTo: [],
        command: cmd,
        output: list.length
          ? `${list.map((x) => `${x.name.padEnd(16)} ${x.description}`).join("\n")}\nworkers load them with load_skill · the lead gives them with spawn_agent(skills)`
          : "no skills yet: add folders with a SKILL.md to .baton/skills/ (baton skill new <name>)",
      }
    }
    case "notes": {
      if (!rt.config.features.notes) return off("notes")
      if (args[0] === "add" && args.length > 1) {
        const added = addNote(rt.projectRoot, opts.who ?? "you", args.slice(1).join(" "))
        return { routedTo: [], command: cmd, output: added ? "noted: every new worker will start with it" : "already noted" }
      }
      const notes = readNotes(rt.projectRoot)
      return {
        routedTo: [],
        command: cmd,
        output: notes.length
          ? `${notes.map((n) => `• ${n.text}`).join("\n")}\n(.baton/notes.md · /notes add <text>)`
          : "no team notes yet (/notes add <text>, or agents add them with the note tool)",
      }
    }
    case "team": {
      const teams = rt.config.teams
      const team = args[0] ? teams[args[0]] : undefined
      if (!team) {
        const names = Object.keys(teams)
        return {
          routedTo: [],
          command: cmd,
          output: names.length
            ? `teams: ${names.join(", ")} · /team <name> [task]`
            : 'no teams yet: [teams] frontend = [{ role = "frontend" }, { role = "tester", adapter = "codex" }] in .baton/config.toml',
        }
      }
      const lead = rt.orchestrator()
      const names: string[] = []
      for (const m of team)
        for (let i = 0; i < (m.count ?? 1); i++)
          names.push(
            (
              await rt.spawn({
                adapter: m.adapter ?? "",
                ...(m.role ? { role: m.role } : {}),
                label: m.label ?? m.role,
                ...(lead ? { parentId: lead.info.agentId } : {}),
              })
            ).name,
          )
      const task = args.slice(1).join(" ").trim()
      // the lead coordinates the team it was given (and gets the task, if there is one)
      if (lead)
        await rt.promptAgent(
          lead.info.agentId,
          `[baton] Team "${args[0]}" is ready: ${names.join(", ")}. Give them work with send_message (they are idle).${task ? `\n\nTask: ${task}` : ""}`,
          { from: "user" },
        )
      return { routedTo: names, command: cmd, output: `team ${args[0]}: ${names.join(", ")}` }
    }
    case "kill": {
      const targets = args[0] === "all" ? [...rt.agents.values()].filter((a) => !a.info.isOrchestrator && !a.closing) : [byName(args[0])]
      for (const t of targets) await rt.kill(t.info.agentId)
      return { routedTo: targets.map((t) => t.info.name), command: cmd, output: `killed ${targets.length}` }
    }
    case "interrupt": {
      const targets = !args[0] || args[0] === "all" ? [...rt.agents.values()].filter((a) => a.busy) : [byName(args[0])]
      for (const t of targets) await rt.interrupt(t.info.agentId)
      return { routedTo: targets.map((t) => t.info.name), command: cmd }
    }
    case "issue": {
      if (!args[0]) throw new Error("usage: /issue <number|#n|owner/repo#n|url>")
      const issue = await fetchIssue(rt, args[0])
      const lead = await rt.ensureOrchestrator()
      await rt.promptAgent(lead.info.agentId, issueTask(issue), { from: "user" })
      return { routedTo: [lead.info.name], command: cmd, output: `issue #${issue.number}: ${issue.title} → orchestrator` }
    }
    case "pr": {
      if (args[0] === "confirm") {
        const r = await openPr(rt, args.slice(1).join(" ") || undefined)
        return { routedTo: [], command: cmd, output: `opened ${r.url} (${r.files.length} files on ${r.branch})${r.warning ? `\nwarning: ${r.warning}` : ""}` }
      }
      const p = await planPr(rt, args.join(" ") || undefined)
      return {
        routedTo: [],
        command: cmd,
        output: `PR preview: "${p.title}" · ${p.files.length} file${p.files.length === 1 ? "" : "s"} (${p.files.slice(0, 6).join(", ")}${p.files.length > 6 ? ", …" : ""}) · ${p.repo.owner}/${p.repo.repo} ${p.branch} → ${p.base}${rt.config.github.draft ? " (draft)" : ""}. Your working tree and branch stay as they are. Run /pr confirm to push and open it.`,
      }
    }
    case "autonomy":
    case "yolo": {
      const levels = ["normal", "ask", "auto", "yolo"] as const
      const want = cmd === "yolo" ? (rt.autonomy === "yolo" ? "normal" : "yolo") : args[0]
      if (!want) return { routedTo: [], command: cmd, output: `autonomy: ${rt.autonomy}` }
      if (!levels.includes(want as (typeof levels)[number])) throw new Error(`autonomy levels: ${levels.join(", ")}`)
      const r = await rt.setAutonomy(want as (typeof levels)[number])
      return { routedTo: [], command: cmd, output: autonomySummary(r) }
    }
    case "mode": {
      if (!args[0]) return { routedTo: [], command: cmd, output: `mode: ${rt.state.mode}` }
      rt.setMode(args[0])
      return { routedTo: [], command: cmd, output: `mode: ${args[0]}` }
    }
    case "model": {
      const a = byName(args[0])
      if (!args[1]) throw new Error("usage: /model <name> <model>")
      if (!a.session?.setModel) throw new Error(`${a.info.name} can't switch models at runtime`)
      await a.session.setModel(args[1])
      rt.emit({ type: "agent.updated", data: { model: args[1] } }, a.info.agentId)
      return { routedTo: [a.info.name], command: cmd }
    }
    case "label": {
      const a = byName(args[0])
      rt.rename(a.info.agentId, undefined, args.slice(1).join(" "))
      return { routedTo: [a.info.name], command: cmd }
    }
    case "rename": {
      const a = byName(args[0])
      rt.rename(a.info.agentId, args[1])
      return { routedTo: [a.info.name], command: cmd }
    }
    case "agents": {
      const detected = await rt.registry.detectAll()
      const lines = detected
        .sort((a, b) => Number(b.installed) - Number(a.installed))
        .map(
          (d) =>
            `${d.installed ? "●" : "○"} ${d.id.padEnd(14)} ${d.installed ? `v${d.version ?? "?"}` : "not installed"}${d.installed ? ` · auth ${d.auth}` : ""}`,
        )
      return { routedTo: [], command: cmd, output: lines.join("\n") }
    }
    case "merge": {
      const targets =
        args[0] === "all"
          ? [...rt.collab.workspaces.byAgent.values()]
              .filter((w) => w.mode === "worktree")
              .map((w) => rt.agents.get(w.agentId)!)
              .filter(Boolean)
          : [byName(args[0])]
      const lines: string[] = []
      for (const t of targets) {
        const r = await rt.collab.merge(t.info.agentId)
        lines.push(
          r.status === "merged"
            ? `✓ ${t.info.name}: ${r.files.length} file(s) merged`
            : r.status === "empty"
              ? `· ${t.info.name}: nothing to merge`
              : `✗ ${t.info.name}: ${r.status} — ${r.detail ?? ""}`,
        )
      }
      return { routedTo: targets.map((t) => t.info.name), command: cmd, output: lines.join("\n") || "no worktrees" }
    }
    case "undo": {
      const t = args[0] ? byName(args[0]) : undefined
      const r = await rt.collab.undoMerge(t?.info.agentId)
      if (!r.ok) throw new Error(`undo failed: ${r.detail ?? ""}`)
      return {
        routedTo: r.agentName ? [r.agentName] : [],
        command: cmd,
        output: `undid ${r.agentName}'s merge (${r.files.join(", ")}) — its changes are unmerged again`,
      }
    }
    case "sync": {
      const t = byName(args[0])
      const r = await rt.collab.sync(t.info.agentId)
      return {
        routedTo: [t.info.name],
        command: cmd,
        output: r.clean ? `${t.info.name} is up to date` : `${t.info.name}: conflicts in ${r.conflicts.join(", ")} — asked to resolve`,
      }
    }
    case "review": {
      const t = byName(args[0])
      const r = await rt.collab.requestReview(t.info.agentId, { reviewer: args[1] })
      return { routedTo: [t.info.name], command: cmd, output: `${r.reviewer} is reviewing ${t.info.name}` }
    }
    case "diff": {
      const t = byName(args[0])
      const ws = await rt.collab.refresh(t.info.agentId)
      const files = ws?.files ?? []
      return {
        routedTo: [t.info.name],
        command: cmd,
        output: files.length ? files.map((f) => `${f.path}  +${f.added} −${f.removed}`).join("\n") : `${t.info.name}: no unmerged changes`,
      }
    }
    case "recipe": {
      const recipes = listRecipes(rt.projectRoot)
      const name = args[0]
      const r = recipes.find((x) => x.name === name)
      if (!r) return { routedTo: [], command: cmd, output: recipes.map((x) => `${x.name.padEnd(20)} ${x.description}`).join("\n") }
      const task = args.slice(1).join(" ").trim()
      if (!task) throw new Error(`usage: /recipe ${r.name} <task>`)
      const orch = await rt.ensureOrchestrator()
      await rt.promptAgent(orch.info.agentId, renderRecipe(r, task), { from: "user" })
      return { routedTo: [orch.info.name], command: cmd, output: `${r.title}: started` }
    }
    case "plan": {
      const verdict = args[0]
      if (verdict !== "approve" && verdict !== "reject") throw new Error(DAEMON_COMMANDS.plan)
      const ok = rt.collab.decidePlan(verdict === "approve", args.slice(1).join(" ") || undefined)
      return { routedTo: [], command: cmd, output: ok ? `plan ${verdict === "approve" ? "approved" : "rejected"}` : "no plan is waiting for approval" }
    }
    case "approve":
    case "deny": {
      const pending = [...rt.state.approvals.values()].sort((a, b) => a.ts - b.ts)
      const targets = args[0] === "all" ? pending : pending.slice(0, 1)
      for (const p of targets) {
        const want = cmd === "approve" ? "allow_once" : "reject_once"
        const opt = p.options.find((o) => o.kind === want) ?? p.options.find((o) => o.kind.startsWith(cmd === "approve" ? "allow" : "reject"))
        await rt.resolvePermission(p.agentId, p.requestId, opt?.optionId ?? null)
      }
      return { routedTo: [], command: cmd, output: `${cmd === "approve" ? "approved" : "denied"} ${targets.length}` }
    }
    default:
      throw new Error(`unknown command /${cmd}`)
  }
}

/** "autonomy: yolo — 3 agents switched; codex-2 keeps its sandbox until restarted" */
export function autonomySummary(r: { mode: string; live: string[]; pending: string[] }): string {
  const parts = [`autonomy: ${r.mode}`]
  if (r.live.length) parts.push(`${r.live.length} agent${r.live.length === 1 ? "" : "s"} switched`)
  if (r.pending.length) parts.push(`${r.pending.join(", ")} keep${r.pending.length === 1 ? "s" : ""} its start-up mode until restarted (asks are auto-decided)`)
  return parts.join(" — ")
}

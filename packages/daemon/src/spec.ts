/**
 * Spec-first: before any code, the lead writes SPEC.md (goal, non-goals, assumptions,
 * interfaces, acceptance criteria) and the acceptance tests themselves, with propose_spec.
 * Baton writes the tests into a staging worktree (never your tree), runs them once and checks
 * they FAIL (red) — tests that already pass test nothing new and are flagged. You approve spec
 * and tests in one card (or request changes, which go back to the lead). Once approved, the
 * files are written into the project and committed, every worker's acceptance check is the
 * approved command, and the files join the house rules' forbid_paths, so no worker can weaken
 * them (only a new spec the lead proposes and you approve replaces them).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { specGoal } from "@batonsh/kernel"
import { deferred, newId, runCapture, shellCommand } from "@batonsh/protocol"
import { git } from "./git.ts"
import type { Runtime } from "./runtime.ts"

export const SPEC_FILE = "SPEC.md"

export interface SpecTest {
  path: string
  content: string
}

export interface SpecProposal {
  markdown: string
  tests: SpecTest[]
  command: string
}

export type RedStatus = "red" | "passed" | "suspicious" | "skipped"

export interface RedRun {
  status: RedStatus
  exitCode?: number | null
  output?: string
  note: string
}

export interface SpecDecision {
  approved: boolean
  notes?: string
  specId: string
  red: RedRun
  /** Approved: the commit the files landed in (undefined: written but left uncommitted). */
  commit?: string
  /** Approved: why the files weren't committed. */
  commitNote?: string
  protected?: string[]
}

/** Most bytes of spec + tests one proposal may carry. */
const MAX_BYTES = 400_000

/**
 * The test paths, normalised (forward slashes, no "./"). Refuses absolute paths, "..", .git and
 * .baton, duplicates, and SPEC.md (Baton writes that one).
 */
export function checkTestPaths(tests: SpecTest[]): SpecTest[] {
  const seen = new Set<string>()
  return tests.map((t) => {
    const p = t.path
      .trim()
      .replace(/\\/g, "/")
      .replace(/^(\.\/)+/, "")
    if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p)) throw new Error(`test path "${t.path}" must be relative to the project`)
    const parts = p.split("/")
    if (parts.some((s) => s === ".." || s === "")) throw new Error(`test path "${t.path}" must stay inside the project`)
    if (parts[0] === ".git" || parts[0] === ".baton") throw new Error(`test path "${t.path}" is inside ${parts[0]}`)
    if (p.toLowerCase() === SPEC_FILE.toLowerCase()) throw new Error(`${SPEC_FILE} comes from spec_markdown — don't list it as a test`)
    if (seen.has(p)) throw new Error(`test path "${p}" is listed twice`)
    seen.add(p)
    return { path: p, content: t.content }
  })
}

/** Signs that a failing run failed for the wrong reason (the command or the test file itself is broken). */
const WRONG_REASON: [RegExp, string][] = [
  [
    /command not found|is not recognized as an internal or external command|No such file or directory.*(?:bun|npm|npx|node|python|pytest|cargo|go)\b/i,
    "the command itself didn't run",
  ],
  [/error: Script not found|Missing script|unknown (?:command|option)/i, "the command itself didn't run"],
  [/no tests? (?:found|ran|to run)|0 tests?\b(?! failed)|did not match any test files|collected 0 items|testing: warning: no tests/i, "no tests ran"],
  [/Unexpected token|ParseError|Parse error|SyntaxError: (?!.*(?:Export named|not found in module|does not provide an export))/i, "a test file doesn't parse"],
]

/**
 * How the red run went: exit 0 = the tests already pass (they test nothing new); a failure that
 * looks like a broken command, no tests or a test file that doesn't parse is "suspicious";
 * any other failure is the red we want.
 */
export function classifyRed(code: number | null, output: string): RedRun {
  const out = output.trim().split("\n").slice(-60).join("\n")
  if (code === 0) return { status: "passed", exitCode: 0, output: out, note: "the tests PASS before any work — they don't test anything new" }
  if (code === null) return { status: "suspicious", exitCode: null, output: out, note: "the run timed out" }
  for (const [re, why] of WRONG_REASON) if (re.test(output)) return { status: "suspicious", exitCode: code, output: out, note: `failed, but ${why}` }
  return { status: "red", exitCode: code, output: out, note: `failed as expected (exit ${code})` }
}

/** The lead's playbook addition in spec-first mode (also sent with `/spec <task>`). */
export const SPEC_FIRST_BLOCK = `
## Spec-first
Before any code (and before plan_tasks / spawn_agent), write the spec and its acceptance tests:
1. Read enough of the project to know where the work goes and how its tests run.
2. Call \`propose_spec(spec_markdown, tests, acceptance_command)\`:
   - \`spec_markdown\`: SPEC.md — \`# <goal in one line>\`, then sections **Goal**, **Non-goals**, **Assumptions**,
     **Interfaces** (signatures, routes, CLI flags, file formats), **Acceptance criteria** (each one a concrete check
     the tests verify).
   - \`tests\`: the acceptance test files themselves, \`[{path, content}]\` (paths relative to the project, in its own test
     framework). They must FAIL now, for the right reason: the feature is missing — not a typo, a missing tool, or
     zero tests found.
   - \`acceptance_command\`: the one command that runs them (e.g. \`bun test test/spec\`).
   Baton runs the tests once in a scratch worktree and shows the user the spec, the tests and that red run in one
   card. It waits for the verdict: "changes requested" comes with the user's notes — revise and call propose_spec
   again. If the red run says the tests already pass or failed for the wrong reason, fix the tests first.
3. Once approved, the files are committed to the project. Every worker you spawn gets the approved command as its
   acceptance check and may not edit the spec files (Baton refuses it). Plan and spawn as usual; tell workers which
   criteria are theirs. If the spec itself must change, propose a new one — never ask a worker to edit the tests.
4. After merging the work, call \`check_spec()\`: it runs the acceptance command in the project. Report to the user
   when it is green (and say which criteria it covers); if it is red, fix forward.
`

/** What a writing worker is told about the approved spec. */
export function specWorkerBlock(a: { paths: string[]; command: string } | undefined): string | undefined {
  if (!a) return undefined
  const tests = a.paths.filter((p) => p !== SPEC_FILE)
  return `\n## The approved spec
The user approved \`${SPEC_FILE}\` (read it first) and its acceptance tests: ${tests.map((p) => `\`${p}\``).join(", ")}.
They are your acceptance (\`${a.command}\`). Don't edit them — Baton refuses a result that changes them. If a test
looks wrong, tell the orchestrator instead.`
}

export function specFirstTask(task: string): string {
  return `Work spec-first on this task.${SPEC_FIRST_BLOCK}\n## The task\n${task.trim()}`
}

interface Pending {
  specId: string
  lead: string
  proposal: SpecProposal
  red: RedRun
  waiter: ReturnType<typeof deferred<{ approved: boolean; notes?: string }>>
}

export class SpecFlow {
  private pending: Pending | undefined
  /** The approved spec (its files are protected; its command is the workers' acceptance). */
  approved: { specId: string; markdown: string; paths: string[]; command: string } | undefined

  private approvedTests = new Map<string, string>()

  constructor(private rt: Runtime) {}

  /** A new chat (/new): the earlier run's approved spec no longer binds anything. */
  forget() {
    this.approved = undefined
    this.approvedTests = new Map()
  }

  /** Paths workers may not change: the approved spec's tests and SPEC.md. */
  protectedPaths(): string[] {
    return this.approved?.paths ?? []
  }

  /** The approved acceptance command (every writing worker's default acceptance check). */
  acceptance(): string | undefined {
    return this.approved?.command
  }

  isPending(): boolean {
    return !!this.pending
  }

  /**
   * The lead proposes a spec: validate, run the red check, show the card, wait for the user.
   * Approved → the files land in the project (committed) and are protected from then on.
   */
  async propose(leadId: string, input: SpecProposal, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<SpecDecision> {
    const command = input.command.trim()
    if (!command) throw new Error("acceptance_command is required")
    if (!input.markdown.trim()) throw new Error("spec_markdown is required")
    if (!input.tests.length) throw new Error("tests: give at least one acceptance test file")
    const tests = checkTestPaths(input.tests)
    const bytes = input.markdown.length + tests.reduce((n, t) => n + t.content.length, 0)
    if (bytes > MAX_BYTES) throw new Error(`the spec and tests are ${bytes} bytes (max ${MAX_BYTES}): keep the acceptance tests focused`)
    const proposal: SpecProposal = { markdown: input.markdown, tests, command }
    // a newer spec replaces one still waiting for the user
    if (this.pending) this.settle(this.pending.specId, false, "superseded by a newer spec", "superseded")
    const specId = newId("spec")
    const red = await this.redRun(leadId, specId, proposal)
    const waiter = deferred<{ approved: boolean; notes?: string }>()
    const pend: Pending = { specId, lead: leadId, proposal, red, waiter }
    this.pending = pend
    this.rt.emit({ type: "task.spec", data: { specId, status: "proposed", markdown: proposal.markdown, tests, command, red } }, leadId)
    const t = setTimeout(() => this.settle(specId, false, "no answer from the user (timed out)"), opts.timeoutMs ?? 30 * 60_000)
    const onAbort = () => this.settle(specId, false, "the lead disconnected", "superseded")
    opts.signal?.addEventListener("abort", onAbort, { once: true })
    const r = await waiter.promise
    clearTimeout(t)
    opts.signal?.removeEventListener("abort", onAbort)
    if (!r.approved) return { approved: false, notes: r.notes, specId, red }
    // what the user approved: SPEC.md as they may have edited it in the card
    const final = pend.proposal
    const landed = await this.land(final)
    const paths = [SPEC_FILE, ...tests.map((x) => x.path)]
    this.approved = { specId, markdown: final.markdown, paths, command }
    this.remember(tests)
    // plan tasks without their own check get the approved one
    for (const task of this.rt.state.tasks.values())
      if (!task.acceptance && task.state !== "completed" && task.state !== "canceled")
        this.rt.emit({ type: "task.updated", data: { taskId: task.taskId, acceptance: command } })
    this.rt.emit({ type: "task.spec", data: { specId, status: "approved", notes: r.notes, protected: paths, markdown: final.markdown } }, leadId)
    return { approved: true, notes: r.notes, specId, red, commit: landed.commit, commitNote: landed.note, protected: paths }
  }

  /** The user's verdict on the waiting spec. */
  decide(approved: boolean, notes?: string): boolean {
    if (!this.pending) return false
    return this.settle(this.pending.specId, approved, notes?.trim() || undefined)
  }

  /** The user edited SPEC.md in the card (before deciding). */
  edit(markdown: string): boolean {
    const p = this.pending
    if (!p || !markdown.trim() || markdown === p.proposal.markdown) return false
    p.proposal = { ...p.proposal, markdown }
    this.rt.emit(
      { type: "task.spec", data: { specId: p.specId, status: "proposed", markdown, tests: p.proposal.tests, command: p.proposal.command, red: p.red } },
      p.lead,
    )
    return true
  }

  private settle(specId: string, approved: boolean, notes?: string, status: "changes_requested" | "superseded" = "changes_requested"): boolean {
    const p = this.pending
    if (!p || p.specId !== specId) return false
    this.pending = undefined
    // approved: the "approved" event goes out once the files have landed
    if (!approved) this.rt.emit({ type: "task.spec", data: { specId, status, notes } }, p.lead)
    p.waiter.resolve({ approved, notes })
    return true
  }

  /** Run the tests once in a scratch worktree: they should fail. */
  private async redRun(leadId: string, specId: string, p: SpecProposal): Promise<RedRun> {
    const lead = this.rt.agents.get(leadId)
    const ws = this.rt.collab.workspaces
    if (!(await ws.isRepo())) return { status: "skipped", note: "not a git repository: there is no scratch worktree to run the tests in" }
    let d = this.rt.policy.decide({
      agentId: leadId,
      agentName: lead?.info.name ?? "orchestrator",
      adapter: lead?.info.adapter ?? "baton",
      title: `Bash(${p.command})`,
      kind: "execute",
      detail: p.command,
    })
    if (d === "ask") d = (await this.rt.askUser(leadId, "run the proposed spec tests (red run, in a scratch worktree)?", p.command)) ? "allow" : "deny"
    if (d === "deny") return { status: "skipped", note: "the red run was not allowed" }
    const stageId = `stage_${specId}`
    const toolCallId = newId("red")
    this.rt.emit(
      { type: "tool.call", data: { toolCallId, kind: "execute", name: "spec-red-run", title: `Red run: ${p.command}`, status: "in_progress" } },
      leadId,
    )
    let red: RedRun
    try {
      const stage = await ws.create(stageId, `spec-${specId.slice(-6)}`, "worktree")
      for (const t of p.tests) {
        const f = join(stage.path, t.path)
        mkdirSync(dirname(f), { recursive: true })
        writeFileSync(f, t.content)
      }
      writeFileSync(join(stage.path, SPEC_FILE), p.markdown)
      const r = await runCapture(shellCommand(p.command), { cwd: stage.path, timeoutMs: 10 * 60_000, env: ws.env(stageId) }).catch((e: unknown) => ({
        code: 127 as number | null,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
      }))
      red = classifyRed(r.code, `${r.stdout}${r.stderr}`)
    } catch (e) {
      red = { status: "skipped", note: `couldn't set up the scratch worktree: ${e instanceof Error ? e.message : String(e)}` }
    } finally {
      await ws.discard(stageId).catch(() => undefined)
    }
    this.rt.emit(
      {
        type: "tool.update",
        data: {
          toolCallId,
          status: red.status === "red" ? "completed" : "failed",
          content: [{ type: "terminal", terminalId: toolCallId, command: p.command, output: red.output ?? red.note, exitCode: red.exitCode ?? null }],
          summary: red.note,
        },
      },
      leadId,
    )
    return red
  }

  /** Write the approved files into the project and commit just them (the user's other changes stay as they were). */
  private async land(p: SpecProposal): Promise<{ commit?: string; note?: string }> {
    const root = this.rt.projectRoot
    const files = [{ path: SPEC_FILE, content: p.markdown.endsWith("\n") ? p.markdown : `${p.markdown}\n` }, ...p.tests]
    for (const f of files) {
      const abs = join(root, f.path)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, f.content)
    }
    if (!(await this.rt.collab.workspaces.isRepo())) return { note: "not a git repository: written, not committed" }
    const paths = files.map((f) => f.path)
    const add = await git(root, ["add", "--", ...paths], { allowFail: true })
    if (add.code !== 0) return { note: `written, not committed (git add: ${add.stderr.trim().split("\n").at(-1)})` }
    // nothing new (the same files were approved before): nothing to commit
    const staged = await git(root, ["diff", "--cached", "--quiet", "--", ...paths], { allowFail: true })
    if (staged.code === 0) return { note: "already committed (unchanged)" }
    const goal = specGoal(p.markdown)
    const msg = `baton: spec${goal ? ` — ${goal.slice(0, 72)}` : ""}\n\nSpec-first: ${SPEC_FILE} and its acceptance tests, approved by the user.\nAcceptance: ${p.command}`
    const c = await git(root, ["commit", "-q", "--only", "-m", msg, "--", ...paths], { allowFail: true, timeoutMs: 120_000 })
    if (c.code !== 0) return { note: `written, not committed (git commit: ${`${c.stderr}${c.stdout}`.trim().split("\n").at(-1)})` }
    const head = await git(root, ["rev-parse", "HEAD"], { allowFail: true })
    return { commit: head.stdout.trim() || undefined }
  }

  /** Run the approved command in the project: green → the spec is met. */
  async check(leadId: string): Promise<{ ok: boolean; code: number | null; output: string }> {
    const a = this.approved
    if (!a) throw new Error("no approved spec (propose_spec first)")
    const missing = a.paths.filter((p) => !existsSync(join(this.rt.projectRoot, p)))
    const changed = a.paths.filter((p) => p !== SPEC_FILE && existsSync(join(this.rt.projectRoot, p)) && !this.unchanged(p))
    const toolCallId = newId("spec")
    this.rt.emit({ type: "tool.call", data: { toolCallId, kind: "execute", name: "spec-check", title: `Spec: ${a.command}`, status: "in_progress" } }, leadId)
    const r = await runCapture(shellCommand(a.command), { cwd: this.rt.projectRoot, timeoutMs: 10 * 60_000 }).catch((e: unknown) => ({
      code: null as number | null,
      stdout: "",
      stderr: e instanceof Error ? e.message : String(e),
    }))
    const output = `${r.stdout}${r.stderr}`.trim().split("\n").slice(-40).join("\n")
    const warn = [
      missing.length ? `spec files missing: ${missing.join(", ")}` : "",
      changed.length ? `spec tests changed since approval: ${changed.join(", ")}` : "",
    ].filter(Boolean)
    const ok = r.code === 0 && !warn.length
    this.rt.emit(
      {
        type: "tool.update",
        data: {
          toolCallId,
          status: ok ? "completed" : "failed",
          content: [{ type: "terminal", terminalId: toolCallId, command: a.command, output, exitCode: r.code }],
          summary: ok ? "green" : warn.length ? warn.join("; ") : `red (exit ${r.code ?? "timeout"})`,
        },
      },
      leadId,
    )
    if (ok) this.rt.emit({ type: "task.spec", data: { specId: a.specId, status: "green" } }, leadId)
    return { ok, code: r.code, output: warn.length ? `${warn.join("\n")}\n${output}` : output }
  }

  /** Is the project's copy of an approved test still what was approved? */
  private unchanged(path: string): boolean {
    const want = this.approvedTests.get(path)
    if (want === undefined) return true
    try {
      return readFileSync(join(this.rt.projectRoot, path), "utf8") === want
    } catch {
      return false
    }
  }

  /** Remember the approved contents (check() notices a test someone weakened in the project). */
  remember(tests: SpecTest[]) {
    this.approvedTests = new Map(tests.map((t) => [t.path, t.content]))
  }
}

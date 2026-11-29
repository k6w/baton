/** Baton for VS Code (and Cursor / Windsurf): attaches to the project's daemon and shows its run natively. */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as vscode from "vscode"
import * as act from "./actions.ts"
import { connectDaemon, findProjectRoot, LiveState, type NodeBatonClient } from "./client.ts"
import { BASE_SCHEME, baseContent, baseUri, hunkChoices, parseBaseUri, revertHunk, TRANSCRIPT_SCHEME, worktreeFile } from "./diff.ts"
import { agentNodes, approvalCommand, changeNodes, type InboxEntry, inboxEntries, inboxNodes, type Node, statusText } from "./model.ts"
import { renderTranscript } from "./transcript.ts"
import { NodeTree } from "./views.ts"

const cfg = () => vscode.workspace.getConfiguration("baton")
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

class BatonExtension implements vscode.Disposable {
  client?: NodeBatonClient
  live?: LiveState
  private connecting?: Promise<boolean>
  private disposables: vscode.Disposable[] = []
  private notified = new Set<string>()
  private transcriptChanged = new vscode.EventEmitter<vscode.Uri>()
  private status: vscode.StatusBarItem
  private retry?: ReturnType<typeof setTimeout>
  readonly inbox = new NodeTree(() => (this.live ? inboxNodes(this.live.state) : []))
  readonly agents = new NodeTree(() => (this.live ? agentNodes(this.live.state) : []))
  readonly changes = new NodeTree(() => (this.live ? changeNodes(this.live.state) : []))
  private inboxView: vscode.TreeView<Node>

  constructor() {
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50)
    this.status.command = "baton.focusInbox"
    this.status.show()
    this.inboxView = vscode.window.createTreeView("baton.inbox", { treeDataProvider: this.inbox })
    this.disposables.push(
      this.status,
      this.inboxView,
      vscode.window.createTreeView("baton.agents", { treeDataProvider: this.agents, showCollapseAll: true }),
      vscode.window.createTreeView("baton.changes", { treeDataProvider: this.changes, showCollapseAll: true }),
      this.transcriptChanged,
      vscode.workspace.registerTextDocumentContentProvider(TRANSCRIPT_SCHEME, {
        onDidChange: this.transcriptChanged.event,
        provideTextDocumentContent: (uri) => {
          const agentId = new URLSearchParams(uri.query).get("agent") ?? ""
          return this.live ? renderTranscript(this.live.state, agentId) : "# Baton\n\nNot attached to a daemon.\n"
        },
      }),
      vscode.workspace.registerTextDocumentContentProvider(BASE_SCHEME, {
        provideTextDocumentContent: async (uri) => {
          const ref = parseBaseUri(uri.path, uri.query)
          if (!ref || !this.client || !this.live) return ""
          if (new URLSearchParams(uri.query).get("empty")) return ""
          const ws = this.live.state.workspaces.get(ref.agentId)
          const path = ws ? worktreeFile(ws.path, ref.file) : ""
          const current = path && existsSync(path) ? readFileSync(path, "utf8") : ""
          return baseContent(this.client, ref.agentId, ref.file, current).catch((e) => `// Baton: ${errText(e)}\n`)
        },
      }),
    )
    this.render()
  }

  get root(): string | undefined {
    const f = vscode.window.activeTextEditor ? vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri) : undefined
    const folder = f ?? vscode.workspace.workspaceFolders?.[0]
    return folder ? findProjectRoot(folder.uri.fsPath) : undefined
  }

  /** Attach to the daemon (starting it with the CLI when `autostart`). */
  attach(autostart: boolean, quiet = false): Promise<boolean> {
    if (this.client && !this.client.closed) return Promise.resolve(true)
    this.connecting ??= this.doAttach(autostart, quiet).finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  private async doAttach(autostart: boolean, quiet: boolean): Promise<boolean> {
    const root = this.root
    if (!root) {
      if (!quiet) vscode.window.showWarningMessage("Baton: open a folder first.")
      return false
    }
    try {
      const run = async () => {
        const client = await connectDaemon({ cwd: root, batonPath: cfg().get<string>("path") || "baton", autostart })
        const live = new LiveState(client)
        live.onChange(() => this.render())
        await live.start()
        client.onClose(() => this.detached())
        this.client = client
        this.live = live
      }
      if (quiet) await run()
      else await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "Baton: attaching" }, run)
      // what was already waiting when we attached is shown in the inbox, not as a burst of toasts
      for (const e of inboxEntries(this.live!.state)) this.notified.add(e.item.id)
      this.render()
      return true
    } catch (e) {
      if (!quiet) vscode.window.showErrorMessage(`Baton: ${errText(e)}`)
      return false
    }
  }

  private detached() {
    this.live?.dispose()
    this.client = undefined
    this.live = undefined
    this.render()
    // the daemon may be restarting: re-attach quietly (never start one from here)
    clearTimeout(this.retry)
    let tries = 0
    const again = () => {
      this.retry = setTimeout(async () => {
        if (this.client || tries++ > 60) return
        if (!(await this.attach(false, true))) again()
      }, 3000)
    }
    again()
  }

  private render() {
    const run = this.live?.state
    void vscode.commands.executeCommand("setContext", "baton.connected", !!run)
    this.inbox.refresh()
    this.agents.refresh()
    this.changes.refresh()
    const s = statusText(run, !!run)
    this.status.text = s.text
    this.status.tooltip = s.tooltip
    this.status.command = run ? "baton.focusInbox" : "baton.start"
    const n = run ? inboxEntries(run).filter((e) => e.item.kind !== "ready").length : 0
    this.inboxView.badge = n ? { value: n, tooltip: `${n} waiting on you` } : undefined
    for (const doc of vscode.workspace.textDocuments) if (doc.uri.scheme === TRANSCRIPT_SCHEME) this.transcriptChanged.fire(doc.uri)
    if (run) this.notify(inboxEntries(run))
  }

  private notify(entries: InboxEntry[]) {
    const level = cfg().get<act.NotifyLevel>("notifications") ?? "questions"
    for (const e of act.toNotify(entries, level, this.notified)) {
      const ui = this.ui
      const ctl = this.client
      if (!ctl) return
      if (e.type === "approval") {
        // the toast can cut text: approving always goes through the dialog with the full command
        void vscode.window.showWarningMessage(`Baton: ${e.agentName} wants to run: ${approvalCommand(e.approval)}`, "Review…", "Deny").then(async (b) => {
          if (b === "Review…") await this.guard(() => act.reviewApproval(ctl, ui, e))
          else if (b === "Deny") await this.guard(() => act.denyApproval(ctl, e))
        })
      } else if (e.type === "question")
        void vscode.window.showInformationMessage(`Baton: ${e.item.title}`, "Answer…", "Show inbox").then(async (b) => {
          if (b === "Answer…") await this.guard(() => act.answerQuestion(ctl, ui, e))
          else if (b === "Show inbox") await this.focusInbox()
        })
      else
        void vscode.window.showInformationMessage(`Baton: ${e.item.title}`, "Show inbox").then(async (b) => {
          if (b) await this.focusInbox()
        })
    }
  }

  focusInbox() {
    return vscode.commands.executeCommand("baton.inbox.focus")
  }

  readonly ui: act.Ui = {
    choose: (message, detail, buttons) => Promise.resolve(vscode.window.showWarningMessage(message, { modal: true, detail }, ...buttons)),
    pick: async (items, opts) => (await vscode.window.showQuickPick(items, { title: opts.title, placeHolder: opts.placeholder, matchOnDetail: true }))?.value,
    pickMany: async (items, opts) =>
      (await vscode.window.showQuickPick(items, { title: opts.title, placeHolder: opts.placeholder, canPickMany: true }))?.map((i) => i.value),
    input: (opts) =>
      Promise.resolve(vscode.window.showInputBox({ title: opts.title, prompt: opts.prompt, placeHolder: opts.placeholder, ignoreFocusOut: true })),
    info: (m) => void vscode.window.showInformationMessage(`Baton: ${m}`),
    error: (m) => void vscode.window.showErrorMessage(`Baton: ${m}`),
    openExternal: async (url) => {
      await vscode.env.openExternal(vscode.Uri.parse(url))
    },
    terminal: (name, argv, cwd, onExit) => {
      const [shellPath, ...shellArgs] = argv
      const term = vscode.window.createTerminal({ name, shellPath, shellArgs, cwd })
      const sub = vscode.window.onDidCloseTerminal((t) => {
        if (t !== term) return
        sub.dispose()
        onExit()
      })
      this.disposables.push(sub)
      term.show()
    },
  }

  /** Run an action against the daemon, attaching first; errors become messages. */
  async guard<T>(fn: (ctl: NodeBatonClient, run: LiveState) => Promise<T>): Promise<T | undefined> {
    if (!(await this.attach(cfg().get<boolean>("autoStart") ?? false))) return undefined
    try {
      return await fn(this.client!, this.live!)
    } catch (e) {
      this.ui.error(errText(e))
      return undefined
    }
  }

  entry(arg: unknown): InboxEntry | undefined {
    const id = typeof arg === "string" ? arg : (arg as Node | undefined)?.ref?.entryId
    if (!id || !this.live) return undefined
    return inboxEntries(this.live.state).find((e) => e.item.id === id)
  }

  openDiff(agentId: string, file: string) {
    const ws = this.live?.state.workspaces.get(agentId)
    if (!ws) return
    const name = this.live?.state.agents.get(agentId)?.name ?? agentId
    const left = vscode.Uri.from(baseUri(agentId, file))
    const path = worktreeFile(ws.path, file)
    const right = existsSync(path) ? vscode.Uri.file(path) : vscode.Uri.from({ ...baseUri(agentId, file), query: `${baseUri(agentId, file).query}&empty=1` })
    return vscode.commands.executeCommand("vscode.diff", left, right, `${file} (${name}: base ↔ worktree)`, { preview: true })
  }

  dispose() {
    clearTimeout(this.retry)
    this.live?.dispose()
    this.client?.close()
    for (const d of this.disposables) d.dispose()
    this.inbox.dispose()
    this.agents.dispose()
    this.changes.dispose()
  }
}

const agentOf = (arg: unknown): string | undefined => (typeof arg === "string" ? arg : (arg as Node | undefined)?.ref?.agentId)

export function activate(ctx: vscode.ExtensionContext) {
  const b = new BatonExtension()
  ctx.subscriptions.push(b)
  const reg = (id: string, fn: (...args: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn))

  reg("baton.start", () => b.attach(true))
  reg("baton.focusInbox", () => b.focusInbox())
  reg("baton.sendTask", (text?: string) => b.guard((c) => act.sendToLead(c, b.ui, typeof text === "string" ? text : undefined)))
  reg("baton.messageAgent", (arg) => b.guard((c, l) => act.messageAgent(c, b.ui, l.state, agentOf(arg))))
  reg("baton.interruptAgent", (arg) => b.guard((c, l) => act.interruptAgent(c, b.ui, l.state, agentOf(arg))))
  reg("baton.stopAgent", (arg) => b.guard((c, l) => act.stopAgent(c, b.ui, l.state, agentOf(arg))))
  reg("baton.switchAutonomy", () => b.guard((c, l) => act.switchAutonomy(c, b.ui, l.state)))
  reg("baton.openWeb", () => b.guard((c) => act.openWebView(c, b.ui)))
  reg("baton.takeOver", (arg) => b.guard((c, l) => act.takeOver(c, b.ui, l.state, agentOf(arg))))
  reg("baton.openTranscript", (arg) =>
    b.guard(async (_c, l) => {
      const id = agentOf(arg) ?? (await act.pickAgent(l.state, b.ui, "Open whose transcript?", () => true))
      if (!id) return
      const name = l.state.agents.get(id)?.name ?? id
      const uri = vscode.Uri.from({ scheme: TRANSCRIPT_SCHEME, path: `/${name.replace(/[^\w.-]/g, "_")}.md`, query: `agent=${encodeURIComponent(id)}` })
      const doc = await vscode.workspace.openTextDocument(uri)
      await vscode.languages.setTextDocumentLanguage(doc, "markdown")
      await vscode.window.showTextDocument(doc, { preview: false })
    }),
  )
  reg("baton.inbox.open", (arg) => b.guard(async (c) => (b.entry(arg) ? act.openEntry(c, b.ui, b.entry(arg)!) : undefined)))
  reg("baton.inbox.approve", (arg) =>
    b.guard(async (c) => {
      const e = b.entry(arg)
      if (e?.type === "approval") await act.reviewApproval(c, b.ui, e)
    }),
  )
  reg("baton.inbox.deny", (arg) =>
    b.guard(async (c) => {
      const e = b.entry(arg)
      if (e?.type === "approval") await act.denyApproval(c, e)
    }),
  )
  reg("baton.inbox.answer", (arg) =>
    b.guard(async (c) => {
      const e = b.entry(arg)
      if (e?.type === "question") await act.answerQuestion(c, b.ui, e)
    }),
  )
  reg("baton.inbox.decline", (arg) =>
    b.guard(async (c) => {
      const e = b.entry(arg)
      if (e?.type === "question") await act.declineQuestion(c, e)
    }),
  )
  reg("baton.inbox.plan", (arg) =>
    b.guard(async (c, l) => {
      const e = b.entry(arg) ?? inboxEntries(l.state).find((x) => x.type === "plan")
      if (e?.type === "plan") await act.reviewPlan(c, b.ui, e)
    }),
  )
  reg("baton.merge", (arg) =>
    b.guard(async (c, l) => {
      const id = agentOf(arg) ?? (await act.pickAgent(l.state, b.ui, "Merge whose work?", (a) => !!l.state.workspaces.get(a.agentId)?.files.length))
      if (!id) return
      await act.mergeWork(c, b.ui, id, l.state.agents.get(id)?.name ?? id, l.state.workspaces.get(id)?.files.length ?? 0)
    }),
  )
  reg("baton.openDiff", (a: unknown, file?: string) => {
    const agentId = agentOf(a)
    const f = typeof file === "string" ? file : (a as Node | undefined)?.ref?.file
    if (agentId && f) return b.openDiff(agentId, f)
  })
  reg("baton.revertHunk", (arg: Node | undefined) =>
    b.guard(async (c) => {
      const agentId = arg?.ref?.agentId
      const file = arg?.ref?.file
      if (!agentId || !file) return
      const { patch } = await c.call("workspace.diff", { agentId, paths: [file] })
      const choice = await b.ui.pick(
        hunkChoices(patch, file).map((h) => ({ label: h.label, detail: h.detail, value: h })),
        { title: `Revert a hunk of ${file}`, placeholder: "The hunk is undone in the worker's worktree" },
      )
      if (!choice) return
      const r = await revertHunk(c, agentId, file, choice)
      b.ui.info(`Reverted hunk ${choice.hunkIndex + 1} of ${r.file} (−${r.removed} +${r.added})`)
    }),
  )

  // attach to a running daemon right away; start one only when baton.autoStart says so
  const root = b.root
  const isBatonProject = !!root && existsSync(join(root, ".baton"))
  void b.attach(isBatonProject && (cfg().get<boolean>("autoStart") ?? false), true)
}

export function deactivate() {}

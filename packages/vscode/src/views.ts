/** Native tree views over the pure nodes of model.ts (no webviews: agent text is shown as plain labels). */
import * as vscode from "vscode"
import type { Node } from "./model.ts"

export function toTreeItem(n: Node): vscode.TreeItem {
  const item = new vscode.TreeItem(n.label, n.collapsible ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None)
  item.id = n.id
  if (n.description !== undefined) item.description = n.description
  // plain strings, never MarkdownString: agent text can't inject links or commands
  if (n.tooltip !== undefined) item.tooltip = n.tooltip
  if (n.icon) item.iconPath = new vscode.ThemeIcon(n.icon)
  if (n.contextValue) item.contextValue = n.contextValue
  if (n.command) {
    const [command, ...args] = n.command
    item.command = { command, title: n.label, arguments: args }
  }
  return item
}

/** A tree whose roots come from `roots()`; call `refresh()` when the run state changes. */
export class NodeTree implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<Node | undefined>()
  readonly onDidChangeTreeData = this.emitter.event

  constructor(
    private roots: () => Node[],
    private empty?: () => Node | undefined,
  ) {}

  refresh() {
    this.emitter.fire(undefined)
  }

  getTreeItem(n: Node): vscode.TreeItem {
    return toTreeItem(n)
  }

  getChildren(n?: Node): Node[] {
    if (n) return n.children ?? []
    const r = this.roots()
    if (r.length) return r
    const e = this.empty?.()
    return e ? [e] : []
  }

  dispose() {
    this.emitter.dispose()
  }
}

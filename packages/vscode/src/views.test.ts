import { beforeAll, expect, mock, test } from "bun:test"
import { fixtureRun } from "./fixture.ts"
import { agentNodes, inboxNodes } from "./model.ts"

// a minimal stand-in for the parts of the vscode API the views use
class TreeItem {
  id?: string
  description?: string
  tooltip?: unknown
  iconPath?: unknown
  contextValue?: string
  command?: unknown
  constructor(
    public label: string,
    public collapsibleState: number,
  ) {}
}
class ThemeIcon {
  constructor(public id: string) {}
}
class EventEmitter<T> {
  private ls: ((e: T) => void)[] = []
  event = (l: (e: T) => void) => {
    this.ls.push(l)
    return { dispose() {} }
  }
  fire(e: T) {
    for (const l of this.ls) l(e)
  }
  dispose() {}
}
mock.module("vscode", () => ({ TreeItem, ThemeIcon, EventEmitter, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 } }))

let views: typeof import("./views.ts")
beforeAll(async () => {
  views = await import("./views.ts")
})

test("nodes become tree items with icons, menus and click commands", () => {
  const n = agentNodes(fixtureRun())[1]!
  const item = views.toTreeItem(n) as unknown as TreeItem
  expect(item.label).toBe("claude-1")
  expect(item.id).toBe("agent:w1")
  expect(item.collapsibleState).toBe(2)
  expect((item.iconPath as ThemeIcon).id).toBe("shield")
  expect(item.contextValue).toBe("baton.agent")
  expect(item.command).toEqual({ command: "baton.openTranscript", title: "claude-1", arguments: ["w1"] })
  expect(typeof item.tooltip).toBe("string")
})

test("the tree serves roots and children and refreshes", () => {
  const run = fixtureRun()
  const tree = new views.NodeTree(() => inboxNodes(run))
  let fired = 0
  tree.onDidChangeTreeData(() => fired++)
  const roots = tree.getChildren()
  expect(roots.map((r) => r.contextValue)).toEqual(["baton.question", "baton.approval", "baton.plan", "baton.ready"])
  expect(tree.getChildren(roots[1])[0]?.label).toBe("rm -rf build && bun run build --minify --target=node --outdir dist")
  tree.refresh()
  expect(fired).toBe(1)
  run.approvals.clear()
  expect(tree.getChildren().map((r) => r.contextValue)).not.toContain("baton.approval")
})

import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { BASE_SCHEME, baseContent, baseUri, filePatch, hunkChoices, parseBaseUri, reverseApply, revertHunk, worktreeFile } from "./diff.ts"
import { fakeControl } from "./fixture.ts"

const OLD = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", ""].join("\n")
const NEW = ["one", "TWO", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", ""].join("\n")
const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 one
-two
+TWO
 three
 four
@@ -10,3 +10,4 @@
 ten
 eleven
 twelve
+thirteen
`

describe("base URIs", () => {
  test("round trip, with odd agent ids and backslashes", () => {
    const u = baseUri("a/b c", "src\\deep\\x.ts")
    expect(u).toEqual({ scheme: BASE_SCHEME, path: "/src/deep/x.ts", query: "agent=a%2Fb%20c" })
    expect(parseBaseUri(u.path, u.query)).toEqual({ agentId: "a/b c", file: "src/deep/x.ts" })
    expect(parseBaseUri(u.path, `${u.query}&empty=1`)).toEqual({ agentId: "a/b c", file: "src/deep/x.ts" })
    expect(parseBaseUri("/x", "")).toBeUndefined()
    expect(parseBaseUri("/", "agent=a")).toBeUndefined()
  })

  test("worktree file path", () => {
    expect(worktreeFile("/wt", "src/a.ts")).toBe(join("/wt", "src", "a.ts"))
  })
})

describe("rebuilding the base", () => {
  test("reverse-applies every hunk", () => {
    expect(reverseApply(NEW, filePatch(PATCH, "src/a.ts")!)).toBe(OLD)
  })

  test("finds a hunk that moved a little", () => {
    expect(reverseApply(`zero\n${NEW}`, filePatch(PATCH, "src/a.ts")!)).toBe(`zero\n${OLD}`)
  })

  test("keeps CRLF line endings", () => {
    const crlf = (s: string) => s.replace(/\n/g, "\r\n")
    const patch = PATCH.split("\n")
      .map((l, i) => (i > 4 && l ? `${l}\r` : l))
      .join("\n")
    expect(reverseApply(crlf(NEW), filePatch(patch, "src/a.ts")!)).toBe(crlf(OLD))
  })

  test("gives up when the file no longer matches", () => {
    expect(reverseApply("something else\n", filePatch(PATCH, "src/a.ts")!)).toBeUndefined()
  })

  test("baseContent asks the daemon for the file's patch", async () => {
    const ctl = fakeControl({ "workspace.diff": { patch: PATCH } })
    expect(await baseContent(ctl, "w2", "src/a.ts", NEW)).toBe(OLD)
    expect(ctl.calls).toEqual([{ method: "workspace.diff", params: { agentId: "w2", paths: ["src/a.ts"] } }])
  })

  test("a new file has an empty base; an unchanged one is itself", async () => {
    const added = "diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n"
    expect(await baseContent(fakeControl({ "workspace.diff": { patch: added } }), "w", "n.txt", "a\nb\n")).toBe("")
    expect(await baseContent(fakeControl({ "workspace.diff": { patch: "" } }), "w", "n.txt", "same")).toBe("same")
  })

  test("a deleted file's base is its removed lines", () => {
    const deleted = "diff --git a/d.txt b/d.txt\ndeleted file mode 100644\n--- a/d.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y\n"
    expect(reverseApply("", filePatch(deleted, "d.txt")!)).toBe("x\ny")
  })
})

describe("hunks", () => {
  test("choices describe each hunk and carry its lines", () => {
    const c = hunkChoices(PATCH, "src/a.ts")
    expect(c.map((h) => h.label)).toEqual(["Hunk 1: @@ -1,4 +1,4 @@", "Hunk 2: @@ -10,3 +10,4 @@"])
    expect(c[0]?.detail).toBe("+1 −1  -two  ⏎  +TWO")
    expect(c[1]?.expect).toEqual([" ten", " eleven", " twelve", "+thirteen"])
    expect(hunkChoices(PATCH, "missing.ts").length).toBe(2) // a single-file patch is that file
    expect(hunkChoices("", "x")).toEqual([])
  })

  test("revert sends the hunk index and its lines as the guard", async () => {
    const ctl = fakeControl({ "workspace.revertHunk": { file: "src/a.ts", removed: 1, added: 0 } })
    const choice = hunkChoices(PATCH, "src/a.ts")[1]!
    await revertHunk(ctl, "w2", "src/a.ts", choice)
    expect(ctl.calls).toEqual([
      { method: "workspace.revertHunk", params: { agentId: "w2", file: "src/a.ts", hunkIndex: 1, expect: [" ten", " eleven", " twelve", "+thirteen"] } },
    ])
  })
})

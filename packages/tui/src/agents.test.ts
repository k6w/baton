import { expect, test } from "bun:test"
import { agentOptions, type Detected } from "./agents.ts"

const d = (id: string, installed: boolean, auth: Detected["auth"] = "ok"): Detected => ({ id, installed, auth })
const found = [d("claude", true), d("codex", true, "missing"), d("gemini", false), d("mock", true), d("opencode", true, "unknown")]

test("agent pickers offer installed agents only, signed-out ones marked, never mock", () => {
  expect(agentOptions(found, "claude")).toEqual([
    { id: "claude" },
    { id: "codex", note: "signed out" },
    { id: "opencode" },
  ])
})

test("the configured agent stays in the list, marked not installed, so the setting is never blank", () => {
  const o = agentOptions(found, "gemini")
  expect(o.find((x) => x.id === "gemini")).toEqual({ id: "gemini", note: "not installed" })
  expect(o.map((x) => x.id)).toContain("claude")
  // a configured agent the daemon has never heard of
  expect(agentOptions(found, "ghost").find((x) => x.id === "ghost")?.note).toBe("not installed")
})

test("mock is offered only while it is the configured value", () => {
  expect(agentOptions(found, "mock").map((x) => x.id)).toContain("mock")
})

test("auto adds an empty choice first (reviewer: a different vendor than the author)", () => {
  expect(agentOptions(found, "", { auto: true })[0]).toEqual({ id: "", note: "auto" })
  expect(agentOptions(found, "", { auto: false }).some((x) => x.id === "")).toBe(false)
})

test("before detection arrives the current value is still listed", () => {
  expect(agentOptions([], "codex")).toEqual([{ id: "codex", note: "not installed" }])
})

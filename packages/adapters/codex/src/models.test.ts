import { expect, test } from "bun:test"
import { toDetails } from "./models.ts"

test("model/list rows become details: hidden models and unknown efforts are dropped, ids kept once", () => {
  const rows = [
    {
      model: "gpt-a",
      displayName: "GPT A",
      supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }, { reasoningEffort: "turbo" }],
    },
    { model: "gpt-a", supportedReasoningEfforts: [{ reasoningEffort: "max" }] },
    { model: "old", hidden: true, supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
    { id: "bare" },
  ]
  expect(toDetails(rows)).toEqual([{ id: "gpt-a", displayName: "GPT A", efforts: ["low", "high"] }, { id: "bare" }])
})

test("without a model Codex's general effort list leaves out max; a model that offers it says so itself", async () => {
  const { codexAdapter } = await import("./index.ts")
  expect(codexAdapter.capabilities().efforts).toEqual(["low", "medium", "high", "xhigh"])
  expect(toDetails([{ model: "m", supportedReasoningEfforts: [{ reasoningEffort: "max" }] }])[0]?.efforts).toEqual(["max"])
})

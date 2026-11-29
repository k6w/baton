/** The run's title in the lead pane's frame and the terminal tab. */
import { afterEach, expect, test } from "bun:test"
import { BatonConfig, RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { Orchestrator } from "./components/Orchestrator.tsx"
import { UiContext } from "./context.ts"
import { tabTitle } from "./run-title.ts"
import { createUiState } from "./state.ts"
import { T0, teamRun } from "./team-fixture.ts"

const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

const titleEvent = (title: string, seq = 1000): BatonEvent =>
  ({ id: `t${seq}`, seq, ts: T0 + 60_000, runId: "r1", type: "run.title", data: { title, by: "auto" } }) as BatonEvent

test("tabTitle: project, then what the run is about (clipped), urgent count first", () => {
  expect(tabTitle({ urgent: 0, projectName: "shop" })).toBe("baton · shop")
  expect(tabTitle({ urgent: 2, projectName: "shop", title: "fix the login redirect" })).toBe("⚑2 baton · shop · fix the login redirect")
  const long = tabTitle({ urgent: 0, projectName: "", title: "x".repeat(80) })
  expect(long.startsWith("baton · project · ")).toBe(true)
  expect(long.endsWith("…")).toBe(true)
})

test("the lead pane's frame shows the run's title and follows it when it changes", async () => {
  const st = new RunState()
  for (const e of teamRun()) st.apply(e)
  st.apply(titleEvent("build the login page"))
  const ui = createUiState({
    run: st,
    config: BatonConfig.parse({ ui: { icons: "ascii" } }),
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
  })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <Orchestrator width={100} height={12} focused={false} onSubmit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 100, height: 12 },
  )
  disposers.push(() => {
    ui.dispose()
    t.renderer.destroy()
  })
  const frame = async () => {
    await Bun.sleep(120)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  const first = (await frame()).split("\n")[0] ?? ""
  expect(first).toContain("orchestrator")
  expect(first).toContain("build the login page")
  st.apply(titleEvent("Login page with OAuth", 1001))
  ui.bump()
  expect((await frame()).split("\n")[0]).toContain("Login page with OAuth")
})

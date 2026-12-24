import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import type { loadConfig } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

// whole-app tests against a live daemon: 5 s is too tight on a busy machine
setDefaultTimeout(30_000)

let daemon: Daemon
let client: BatonClient
let live: LiveRun
const root = mkdtempSync(join(tmpdir(), "baton-tui-"))

/** The user's message reached (or is pending for) that agent — direct messages are user inputs, not bus traffic. */
function userSent(text: string, agentId?: string): boolean {
  const s = live.state
  if (s.pending().some((p) => p.text === text && (!agentId || p.agentId === agentId))) return true
  for (const [id, f] of s.feeds) if ((!agentId || id === agentId) && f.items.some((i) => i.kind === "user" && !!i.inputId && i.text === text)) return true
  return false
}

async function until(pred: () => boolean, ms = 20_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(20)
  }
}

/**
 * Press a key until its effect shows (up to `tries` times, ~600 ms apart). Under a loaded test run,
 * late events can change a list right before the press (the approve guard then drops it, by design).
 */
async function pressUntil(press: () => void, pred: () => boolean, tries = 6, waitMs = 600) {
  for (let i = 0; i < tries; i++) {
    press()
    const end = Date.now() + waitMs
    while (Date.now() < end) {
      if (pred()) return
      await Bun.sleep(20)
    }
  }
  await until(pred, 2000)
}

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    demo: { workers: 5, speed: 0.05 },
    overrides: { project: { name: "portfolio" }, bus: { heartbeat_s: 1 } },
  })
  client = await BatonClient.open(daemon.socketPath, "tui")
  // the daemon looks for the installed agents 1.5 s after its start, which holds up this process (it runs in it):
  // now, not in the middle of a test
  await client.call("agents.detect", {})
  live = await client.live()
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await daemon?.stop()
})

async function mount(width: number, height: number, prefs: Record<string, unknown> = {}, render: { kittyKeyboard?: boolean } = {}) {
  const remote = (await client.call("config.get", {})).config as ReturnType<typeof loadConfig>["config"]
  const config = { ...remote, ui: { ...remote.ui, fps: 120, ...prefs } } as typeof remote
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme(config.ui.theme, { appearance: "dark" }), persist: false })
  const off = live.onEvent(() => ui.bump())
  let exited = false
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App
          onExit={() => {
            exited = true
          }}
        />
      </UiContext.Provider>
    ),
    { width, height, ...render },
  )
  return {
    t,
    ui,
    exited: () => exited,
    async frame() {
      await Bun.sleep(30)
      await t.renderOnce()
      return t.captureCharFrame()
    },
    dispose() {
      off()
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

describe("TUI", () => {
  test("empty state shows the orchestrator pane and hints", async () => {
    const m = await mount(100, 24)
    const f = await m.frame()
    expect(f).toContain("orchestrator")
    expect(f).toContain("portfolio")
    m.dispose()
  })

  test("demo run: grid of agent cards, bus pane, status bar", async () => {
    await client.submit("fix the typo in the README with 5 codex agents")
    await until(() => live.state.workers().length === 5 && live.state.totals.toolCalls > 8)
    const m = await mount(140, 44)
    const f = await m.frame()
    if (process.env.BATON_PRINT) console.log(f)
    for (let i = 1; i <= 5; i++) expect(f).toContain(`codex-${i}`)
    expect(f).toContain(">_")
    expect(f).toContain("bus")
    expect(f).toMatch(/⇄ bus .*(\d+ new|agent to agent)/)
    expect(f).toMatch(/♥ \d+ alive/)
    expect(f).toMatch(/\d+\/5 codex running/)
    expect(f).toContain("find typo")
    expect(f).toContain("╭─")
    m.dispose()
  })

  test("compact sizes don't crash and page the grid", async () => {
    const m = await mount(60, 20)
    const f = await m.frame()
    expect(f).toContain("orchestrator")
    expect(f).toMatch(/page \d\/\d|codex-1/)
    m.dispose()
  })

  test("every layout renders", async () => {
    for (const layout of ["grid", "list", "focus", "swarm", "wide"]) {
      const m = await mount(150, 40, { layout })
      const f = await m.frame()
      if (process.env.BATON_PRINT) console.log(`--- ${layout}\n${f}`)
      if (layout === "swarm") expect(f).toContain("fix the typo in the README")
      expect(f.length).toBeGreaterThan(100)
      expect(f).toContain("codex")
      m.dispose()
    }
  })

  test("themes and border styles render", async () => {
    for (const theme of ["catppuccin-mocha", "gruvbox-light", "mono"]) {
      for (const border of ["single", "ascii", "none"]) {
        const m = await mount(120, 36, { theme, border })
        const f = await m.frame()
        expect(f).toContain("codex-1")
        if (border === "ascii") expect(f).toContain("+-")
        m.dispose()
      }
    }
  })

  test("keyboard: palette, focus cycling, zoom, help", async () => {
    const m = await mount(140, 44)
    await m.frame()
    m.t.mockInput.pressKey("p", { ctrl: true })
    let f = await m.frame()
    expect(f).toContain("Commands")
    m.t.mockInput.pressEscape()
    f = await m.frame()
    expect(f).not.toContain("type to search commands")
    m.t.mockInput.pressTab()
    await m.frame()
    expect(m.ui.focus().kind).toBe("agent")
    m.t.mockInput.pressKey("z")
    f = await m.frame()
    expect(m.ui.zoomed()).not.toBeNull()
    expect(f).toContain("esc to close")
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.zoomed()).toBeNull()
    m.t.mockInput.pressKey("?")
    f = await m.frame()
    expect(f).toContain("Keyboard shortcuts")
    m.t.mockInput.pressEscape()
    m.dispose()
  })

  test("typing @mention shows completions and submits to the agent", async () => {
    if (live.state.workers().length === 0) {
      await client.submit("start 5 codex agents")
      await until(() => live.state.workers().length === 5)
    }
    const m = await mount(140, 44)
    await m.frame()
    await m.t.mockInput.typeText("@codex-")
    let f = await m.frame()
    expect(f).toContain("@codex-1")
    m.t.mockInput.pressTab()
    await m.frame()
    await m.t.mockInput.typeText("pong")
    if (process.env.BATON_PRINT) console.log("INPUT=", JSON.stringify(m.ui.input()), "\n", (await m.frame()).split("\n").slice(0, 16).join("\n"))
    m.t.mockInput.pressEnter()
    await m.frame()
    if (process.env.BATON_PRINT) console.log("AFTER INPUT=", JSON.stringify(m.ui.input()), live.state.pending())
    await until(() => userSent("pong"))
    f = await m.frame()
    expect(f).toContain("codex")
    m.dispose()
  })

  test("orchestrator input is multi-line: shift+enter / ctrl+j add a row, enter sends", async () => {
    const m = await mount(120, 40, {}, { kittyKeyboard: true })
    await m.frame()
    const long = "word ".repeat(60).trim() // wraps over several rows
    await m.t.mockInput.typeText(long)
    m.t.mockInput.pressEnter({ shift: true })
    await m.t.mockInput.typeText("second paragraph")
    m.t.mockInput.pressEnter({ shift: true })
    await m.t.mockInput.typeText("third")
    m.t.mockInput.pressEnter({ shift: true })
    await m.t.mockInput.typeText("fourth")
    const f = await m.frame()
    expect(m.ui.input()).toBe(`${long}\nsecond paragraph\nthird\nfourth`)
    expect(f).toContain("second paragraph")
    expect(f).toContain("third")
    // enter sends (to an agent, so the demo lead doesn't spawn more workers) and clears the box
    m.ui.setInput("@codex-1 multiline-ping")
    await m.frame()
    m.t.mockInput.pressEnter()
    await m.frame()
    expect(m.ui.input()).toBe("")
    await until(() => userSent("multiline-ping"))
    m.dispose()
  })

  test("orchestrator input caps at 8 rows and the history still shows above it", async () => {
    const m = await mount(120, 40, {}, { kittyKeyboard: true })
    await m.frame()
    for (let i = 0; i < 14; i++) {
      await m.t.mockInput.typeText(`line${i}`)
      m.t.mockInput.pressEnter({ shift: true })
    }
    await m.t.mockInput.typeText("last")
    const f = await m.frame()
    const rows = f.split("\n")
    // the box scrolls internally: the newest line is visible, the oldest is not
    expect(f).toContain("last")
    expect(f).not.toContain("line0")
    expect(rows.filter((r) => /line\d|last/.test(r)).length).toBeLessThanOrEqual(8)
    expect(f).toContain("orchestrator")
    m.dispose()
  })

  test("PgUp/PgDn while typing scroll the orchestrator history (not the grid)", async () => {
    if (!live.state.orchestratorId) await client.submit("hello")
    await until(() => !!live.state.orchestratorId)
    const m = await mount(120, 30)
    for (let i = 0; i < 10; i++) await m.frame()
    expect(m.ui.orchScroll.current).toBeDefined()
    const before = await m.frame()
    const page = m.ui.page()
    m.t.mockInput.pressKey("PAGE_UP")
    const after = await m.frame()
    expect(m.ui.page()).toBe(page)
    expect(after).not.toBe(before)
    m.t.mockInput.pressKey("PAGE_DOWN")
    m.dispose()
  })

  test("approvals inbox: ctrl+a lists requests, `a` approves through the daemon", async () => {
    const g = await client.spawn({ adapter: "mock", name: "gatekeeper", approval: "ask", options: { speed: 0, steps: ["exec"] } })
    await client.prompt(g.agentId, "do the risky thing")
    await until(() => [...live.state.approvals.values()].some((p) => p.agentId === g.agentId), 10000)
    const m = await mount(140, 44)
    await m.frame()
    m.t.mockInput.pressKey("a", { ctrl: true })
    let f = await m.frame()
    expect(f).toContain("◆ Inbox")
    expect(f).toContain("needs you")
    expect(f).toContain("gatekeeper")
    const before = [...live.state.approvals.values()].length
    // select the gatekeeper's request and approve it
    const idx = [...live.state.approvals.values()].sort((a, b) => a.ts - b.ts).findIndex((p) => p.agentId === g.agentId)
    for (let i = 0; i < idx; i++) m.t.mockInput.pressArrow("down")
    m.t.mockInput.pressKey("a")
    await until(() => [...live.state.approvals.values()].length < before)
    f = await m.frame()
    m.t.mockInput.pressEscape()
    m.dispose()
  })

  test("question card: shown in the orchestrator pane and the inbox; keys pick, type Other, send; esc keeps it open; ctrl+d declines", async () => {
    const asker = await client.spawn({ adapter: "mock", name: "asker", options: { speed: 0, steps: ["ask", "ask"] } })
    await client.prompt(asker.agentId, "theme it")
    const open = () => [...live.state.questions.values()].find((q) => q.agentId === asker.agentId)
    await until(() => !!open(), 10000)
    const first = open()!.requestId
    const m = await mount(140, 50)
    let f = await m.frame()
    expect(f).toContain("question for you")
    // the asker's card says it waits on you with a question, not for an approval
    expect(f).toContain("? question")
    expect(f).toContain("Waiting for you · question")
    expect(f).toContain("waiting for you")
    m.t.mockInput.pressKey("a", { ctrl: true })
    f = await m.frame()
    expect(f).toContain("asker asks you")
    expect(f).toContain("Approach")
    expect(f).toContain("CSS variables")
    expect(f).toContain("One set of custom properties")
    // Enter opens the card; esc leaves it without answering
    m.t.mockInput.pressEnter()
    await m.frame()
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(live.state.questions.has(first)).toBe(true)
    expect(m.ui.overlay()).toBe("inbox")
    // 2 picks the second option; Enter moves on to the next question
    m.t.mockInput.pressKey("2")
    m.t.mockInput.pressEnter()
    f = await m.frame()
    expect(f).toContain("Which screens should switch first?")
    expect(f).toContain("[ ]")
    // multiSelect: toggle Login and Dashboard, then write an extra one under Other
    m.t.mockInput.pressKey("1")
    m.t.mockInput.pressKey("3")
    m.t.mockInput.pressKey("4")
    m.t.mockInput.typeText("Billing")
    f = await m.frame()
    expect(f).toContain("[x] Login")
    expect(f).toContain("Billing")
    m.t.mockInput.pressEnter()
    await until(() => !live.state.questions.has(first))
    const card = live.state.feed(asker.agentId).index.get(first)
    expect(card?.kind === "question" && card.answers).toEqual({
      "Which approach should I take for the theme tokens?": "Design tokens file",
      "Which screens should switch first?": "Login, Dashboard, Billing",
    })
    // the second question: declined from the list with ctrl+d
    await until(() => !!open(), 10000)
    const second = open()!.requestId
    await m.frame()
    await pressUntil(
      () => m.t.mockInput.pressKey("d", { ctrl: true }),
      () => !live.state.questions.has(second),
    )
    const c2 = live.state.feed(asker.agentId).index.get(second)
    expect(c2?.kind === "question" && c2.resolved).toBe("declined")
    m.t.mockInput.pressEscape()
    m.dispose()
  }, 30000)

  test("inbox: with several agents waiting, the selected request is the one approved", async () => {
    // earlier tests leave requests waiting: start from an empty inbox
    await client.submit("/deny all")
    await until(() => live.state.approvals.size === 0)
    for (const n of ["r-one", "r-two", "r-three"]) {
      const g = await client.spawn({ adapter: "mock", name: n, approval: "ask", options: { speed: 0, steps: ["exec"] } })
      await client.prompt(g.agentId, "risky")
      await until(() => [...live.state.approvals.values()].some((p) => p.agentId === g.agentId), 10000)
    }
    const waiting = () => [...live.state.approvals.values()].map((p) => live.state.agents.get(p.agentId)?.name)
    const m = await mount(140, 44)
    await m.frame()
    m.t.mockInput.pressKey("a", { ctrl: true })
    await m.frame()
    const order = (await m.frame()).split("\n").flatMap((l) => /(r-one|r-two|r-three):/.exec(l)?.[1] ?? [])
    m.t.mockInput.pressArrow("down")
    await m.frame()
    // Enter never approves
    m.t.mockInput.pressEnter()
    await m.frame()
    // (also outlasts the approve-key guard that follows any change to the list)
    await Bun.sleep(350)
    expect(waiting()).toContain(order[1])
    expect(m.ui.overlay()).toBe("inbox")
    await pressUntil(
      () => m.t.mockInput.pressKey("a"),
      () => !waiting().includes(order[1]),
      6,
      1500, // a second "a" must not land on the next request
    )
    expect(waiting()).toContain(order[0])
    expect(waiting()).toContain(order[2])
    m.t.mockInput.pressEscape()
    m.dispose()
  }, 30000)

  test("inbox: s stops that agent's turn and denies the request", async () => {
    await client.submit("/deny all")
    await until(() => live.state.approvals.size === 0)
    const g = await client.spawn({ adapter: "mock", name: "stopper", approval: "ask", options: { speed: 0, steps: ["exec"] } })
    await client.prompt(g.agentId, "risky")
    await until(() => [...live.state.approvals.values()].some((p) => p.agentId === g.agentId), 10000)
    const m = await mount(140, 44)
    await m.frame()
    m.t.mockInput.pressKey("a", { ctrl: true })
    const f = await m.frame()
    expect(f).toContain("s stop turn")
    await pressUntil(
      () => m.t.mockInput.pressKey("s"),
      () => ![...live.state.approvals.values()].some((p) => p.agentId === g.agentId),
    )
    await until(() => daemon.runtime.store.query({ agentId: g.agentId, types: ["turn.interrupted"] }).length > 0)
    expect(daemon.runtime.store.query({ agentId: g.agentId, types: ["permission.resolved"] }).length).toBeGreaterThan(0)
    m.t.mockInput.pressEscape()
    m.dispose()
  }, 30000)

  test("the orchestrator can be selected like a card (tab from the input) and zoomed", async () => {
    const findLead = () => [...live.state.agents.values()].find((a) => a.isOrchestrator && a.status !== "exited")
    if (!findLead()) await client.submit("hello")
    await until(() => !!findLead())
    const lead = findLead()!
    const m = await mount(140, 44)
    await m.frame()
    m.ui.setFocus({ kind: "input" })
    m.t.mockInput.pressTab()
    let f = await m.frame()
    expect(m.ui.focus()).toEqual({ kind: "agent", agentId: lead.agentId })
    expect(f).toContain("selected · z zoom")
    m.t.mockInput.pressKey("z")
    await m.frame()
    expect(m.ui.zoomed()).toBe(lead.agentId)
    m.t.mockInput.pressEscape()
    f = await m.frame()
    expect(m.ui.zoomed()).toBeNull()
    m.dispose()
  })

  test("clicking the orchestrator pane selects it like a card, a double click zooms, a click on its input goes back to typing", async () => {
    const findLead = () => [...live.state.agents.values()].find((a) => a.isOrchestrator && a.status !== "exited")
    if (!findLead()) await client.submit("hello")
    await until(() => !!findLead())
    const lead = findLead()!
    const m = await mount(140, 44)
    await m.frame()
    m.ui.setFocus({ kind: "input" })
    const rows = (await m.frame()).split("\n")
    const top = rows.findIndex((r) => r.includes("orchestrator"))
    // a row of the conversation, under the pane's title
    await m.t.mockMouse.click(20, top + 2)
    let f = await m.frame()
    expect(m.ui.focus()).toEqual({ kind: "agent", agentId: lead.agentId })
    expect(f).toContain("selected · z zoom")
    // the input row (the prompt glyph) hands focus back to typing
    const input = f.split("\n").findIndex((r) => r.includes("❯"))
    expect(input).toBeGreaterThan(top)
    await m.t.mockMouse.click(10, input)
    await m.frame()
    expect(m.ui.focus()).toEqual({ kind: "input" })
    // two clicks in a row zoom it, exactly like a card
    await m.t.mockMouse.click(20, top + 2)
    await m.t.mockMouse.click(20, top + 2)
    f = await m.frame()
    expect(m.ui.zoomed()).toBe(lead.agentId)
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.zoomed()).toBeNull()
    m.dispose()
  })

  test("theme picker previews live and reverts on escape", async () => {
    const m = await mount(120, 40)
    await m.frame()
    const original = m.ui.theme().name
    m.t.mockInput.pressKey("t", { ctrl: true })
    let f = await m.frame()
    expect(f).toContain("Theme")
    m.t.mockInput.pressArrow("down")
    await m.frame()
    expect(m.ui.theme().name).not.toBe(original)
    m.t.mockInput.pressEscape()
    f = await m.frame()
    expect(m.ui.theme().name).toBe(original)
    expect(f).not.toContain("enter keep")
    m.dispose()
  })

  test("attention: ctrl+n jumps, space peeks, answering from the peek resolves the request, reply goes to the agent", async () => {
    const g = await client.spawn({ adapter: "mock", name: "peeky", approval: "ask", options: { speed: 0, steps: ["exec"] } })
    await client.prompt(g.agentId, "risky")
    await until(() => [...live.state.approvals.values()].some((p) => p.agentId === g.agentId), 10000)
    const m = await mount(140, 44)
    await m.frame()
    m.t.mockInput.pressKey("n", { ctrl: true })
    let f = await m.frame()
    expect(m.ui.overlay()).toBe("inbox") // approvals are answered in the inbox
    m.t.mockInput.pressEscape()
    await m.frame()
    // focus the agent and peek
    m.ui.setFocus({ kind: "agent", agentId: g.agentId })
    await m.frame()
    m.t.mockInput.pressKey(" ")
    f = await m.frame()
    expect(m.ui.overlay()).toBe("peek")
    expect(f).toContain("a allow · A always")
    m.t.mockInput.pressKey("a")
    await until(() => ![...live.state.approvals.values()].some((p) => p.agentId === g.agentId))
    // reply
    m.t.mockInput.pressKey("r")
    await m.frame()
    await m.t.mockInput.typeText("pong")
    m.t.mockInput.pressEnter()
    await until(() => userSent("pong", g.agentId))
    m.t.mockInput.pressEscape()
    m.dispose()
  })

  test("always allow shows the rule it saves; one broader than the request takes a second A", async () => {
    const g = await client.spawn({ adapter: "mock", name: "ruley", approval: "ask", options: { speed: 0 } })
    await until(() => live.state.agents.get(g.agentId)?.status === "ready")
    // earlier tests' requests would be selected first (the inbox starts at the oldest)
    for (const p of [...daemon.runtime.state.approvals.values()]) await daemon.runtime.resolvePermission(p.agentId, p.requestId, null, "user")
    daemon.runtime.emit(
      {
        type: "permission.requested",
        data: {
          requestId: "perm_rule1",
          title: "git status",
          kind: "execute",
          options: [
            { optionId: "once", name: "Allow", kind: "allow_once" },
            { optionId: "always", name: "Always", kind: "allow_always" },
            { optionId: "no", name: "Deny", kind: "reject_once" },
          ],
          rule: { kinds: ["execute"], match: "^git( |$)" },
        },
      },
      g.agentId,
    )
    await until(() => live.state.approvals.has("perm_rule1"))
    const m = await mount(140, 44)
    await m.frame()
    m.t.mockInput.pressKey("n", { ctrl: true })
    let f = await m.frame()
    expect(m.ui.overlay()).toBe("inbox")
    expect(f).toContain("A / p save: allow execute ~ ^git( |$)")
    expect(f).toContain("broader than this request")
    await Bun.sleep(700) // the approve keys wait a moment after the list changes
    m.t.mockInput.pressKey("A", { shift: true })
    f = await m.frame()
    expect(f).toContain("press A again to save it")
    await Bun.sleep(100)
    expect(live.state.approvals.has("perm_rule1")).toBe(true)
    m.t.mockInput.pressKey("A", { shift: true })
    await until(() => !live.state.approvals.has("perm_rule1"))
    m.dispose()
  })

  test("m on a focused card prefills '@name ' in the input (without typing the m)", async () => {
    const m = await mount(140, 44)
    await m.frame()
    const w = live.state.workers()[0]!
    m.ui.setFocus({ kind: "agent", agentId: w.agentId })
    await m.frame()
    m.t.mockInput.pressKey("m")
    await Bun.sleep(30)
    const f = await m.frame()
    expect(m.ui.focus().kind).toBe("input")
    expect(f).toContain(`❯ @${w.name} `)
    expect(f).not.toContain(`❯ m@`)
    m.dispose()
  })

  test("teaching surfaces: welcome, guide, recipes gallery", async () => {
    const m = await mount(130, 44)
    await m.frame()
    m.ui.setOverlay("welcome")
    let f = await m.frame()
    await Bun.sleep(150)
    f = await m.frame()
    if (process.env.BATON_PRINT) console.log(f)
    expect(f).toContain("Welcome to Baton")
    expect(f).toContain("On this machine")
    expect(f).toContain("you review & merge")
    // the tour: look → autonomy → start
    m.t.mockInput.pressArrow("right")
    f = await m.frame()
    expect(f).toContain("Your look")
    expect(f).toContain("Modern")
    m.t.mockInput.pressArrow("down")
    await m.frame()
    expect(m.ui.prefs.style).toBe("modern")
    expect(m.ui.prefs.frame).toBe("bar")
    m.t.mockInput.pressArrow("up")
    m.t.mockInput.pressArrow("right")
    f = await m.frame()
    expect(f).toContain("How freely may agents act?")
    m.t.mockInput.pressArrow("right")
    f = await m.frame()
    expect(f).toContain("Try one of these")
    expect(f).toContain("The keys you need")
    m.t.mockInput.pressKey("g")
    f = await m.frame()
    expect(f).toContain("Guide")
    expect(f).toContain("How Baton works")
    m.t.mockInput.pressArrow("down")
    f = await m.frame()
    expect(f).toContain("Talking to agents")
    m.t.mockInput.pressEscape()
    await m.frame()
    m.ui.setOverlay("recipes")
    await Bun.sleep(150)
    f = await m.frame()
    expect(f).toContain("best-of-3")
    m.t.mockInput.pressEnter()
    await Bun.sleep(30)
    f = await m.frame()
    expect(f).toContain("❯ /recipe best-of-3 ")
    m.dispose()
  })

  test("styles, background and run-wide autonomy (shift+tab)", async () => {
    const m = await mount(130, 40)
    await m.frame()
    // /style applies a whole preset; changing one part makes it "custom"
    await m.t.mockInput.typeText("/style modern")
    m.t.mockInput.pressEnter()
    await m.frame()
    expect(m.ui.prefs.style).toBe("modern")
    expect(m.ui.prefs.frame).toBe("bar")
    expect(m.ui.prefs.status_style).toBe("blocks")
    await m.t.mockInput.typeText("/frame accent")
    m.t.mockInput.pressEnter()
    await m.frame()
    expect(m.ui.prefs.style).toBe("custom")
    // background = terminal: the painted theme is transparent, the loaded one is untouched
    await m.t.mockInput.typeText("/background terminal")
    m.t.mockInput.pressEnter()
    await m.frame()
    expect(m.ui.theme().background).toBe("transparent")
    expect(m.ui.rawTheme().background).not.toBe("transparent")
    // the style gallery previews live and esc restores exactly what was there
    m.ui.setOverlay("style")
    let f = await m.frame()
    expect(f).toContain("Neon")
    m.t.mockInput.pressArrow("down")
    await m.frame()
    expect(m.ui.prefs.style).not.toBe("custom")
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.prefs.style).toBe("custom")
    expect(m.ui.prefs.frame).toBe("accent")
    // shift+tab in the input: normal → auto → yolo, for every agent
    m.t.mockInput.pressTab({ shift: true })
    await until(() => live.state.autonomy === "auto")
    m.t.mockInput.pressTab({ shift: true })
    await until(() => live.state.autonomy === "yolo")
    f = await m.frame()
    expect(f).toContain("▲ YOLO")
    expect([...live.state.agents.values()].filter((a) => a.status !== "exited").every((a) => a.approval === "yolo")).toBe(true)
    await m.t.mockInput.typeText("/autonomy normal")
    m.t.mockInput.pressEnter()
    await until(() => live.state.autonomy === "normal")
    m.ui.setPrefs("background", "theme")
    m.dispose()
  })

  test("zoom: / searches the agent history, y copies, w saves a transcript", async () => {
    const m = await mount(140, 44)
    await m.frame()
    const w = live.state.workers()[0]!
    m.ui.setZoomed(w.agentId)
    let f = await m.frame()
    m.t.mockInput.pressKey("/")
    await Bun.sleep(30)
    await m.frame()
    expect(m.ui.capturing()).toBe(true)
    await m.t.mockInput.typeText("Read")
    f = await m.frame()
    expect(f).toMatch(/\d+\/\d+/) // "1/3"-style match counter
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.capturing()).toBe(false)
    expect(m.ui.zoomed()).toBe(w.agentId) // escape closed the search, not the zoom
    m.t.mockInput.pressKey("w")
    f = await m.frame()
    expect(f).toContain("saved")
    // the toast wraps a long path (a Windows temp folder) anywhere, so read its text, not the frame
    expect(m.ui.toasts().some((x) => x.text.includes(join(".baton", "transcripts")))).toBe(true)
    m.t.mockInput.pressEscape()
    m.dispose()
  })

  test("regressions: closing keys and Enter never leak into the draft; small terminals; agent text with escape codes", async () => {
    const m = await mount(140, 44)
    await m.frame()
    await m.t.mockInput.typeText("hello")
    await m.frame()
    m.t.mockInput.pressKey("e", { ctrl: true }) // costs
    await m.frame()
    m.t.mockInput.pressKey("q")
    await m.frame()
    await Bun.sleep(20)
    expect(m.ui.input()).toBe("hello")
    m.t.mockInput.pressKey("t", { ctrl: true }) // theme picker
    await m.frame()
    m.t.mockInput.pressEnter()
    await Bun.sleep(30)
    await m.frame()
    expect(m.ui.input()).toBe("hello") // the draft was not sent
    m.dispose()
    // tiny terminals render without crashing
    for (const [w, h] of [
      [36, 20],
      [80, 8],
      [6, 4],
    ] as const) {
      for (const layout of ["grid", "list", "wide", "swarm", "focus"]) {
        const t = await mount(w, h, { layout })
        const f = await t.frame()
        expect(f.split("\n").every((l) => Bun.stringWidth(l) <= w)).toBe(true)
        t.dispose()
      }
    }
    // escape codes / carriage returns from agents never reach the screen raw
    const w = live.state.workers()[0]!
    daemon.runtime.emit(
      { type: "message.completed", data: { messageId: "ansi", role: "assistant", text: "progress 50%\rprogress 100% \x1b[31mred\x1b[0m done" } },
      w.agentId,
    )
    // the daemon sends events on its next tick: wait until this client has it
    await until(() => live.state.feed(w.agentId).index.has("ansi"))
    const m2 = await mount(140, 44)
    m2.ui.setZoomed(w.agentId)
    const f2 = await m2.frame()
    expect(f2).toContain("progress 100% red done")
    expect(f2).not.toContain("[31m")
    m2.dispose()
  })

  test("!!command runs in the project root and shows its output in the orchestrator pane", async () => {
    const m = await mount(140, 44)
    await m.frame()
    m.ui.setFocus({ kind: "input" })
    await m.t.mockInput.typeText("!!git --version")
    m.t.mockInput.pressEnter()
    let f = await m.frame()
    for (let i = 0; i < 200 && !f.includes("git version"); i++) f = await m.frame()
    if (process.env.BATON_PRINT) console.log(f)
    expect(f).toContain("! git --version")
    expect(f).toContain("git version")
    expect(m.ui.input()).toBe("")
    m.dispose()
  })

  test("history: / filters runs, n names a run, P pins it", async () => {
    const m = await mount(140, 44)
    await m.frame()
    m.ui.setOverlay("history")
    let f = await m.frame()
    for (let i = 0; i < 50 && f.includes("loading…"); i++) f = await m.frame()
    expect(f).toContain("type / to search")
    m.t.mockInput.pressKey("/")
    await Bun.sleep(30)
    await m.frame()
    await m.t.mockInput.typeText("zzqx")
    f = await m.frame()
    expect(f).toContain('No runs match "zzqx"')
    m.t.mockInput.pressEscape() // leaves the field, keeps the filter
    f = await m.frame()
    expect(f).toContain("/ zzqx")
    m.t.mockInput.pressEscape() // clears the filter
    f = await m.frame()
    expect(f).not.toContain("No runs match")
    m.t.mockInput.pressKey("n")
    await Bun.sleep(30)
    await m.frame()
    await m.t.mockInput.typeText("release prep")
    m.t.mockInput.pressEnter()
    const runId = daemon.runtime.runId
    await until(() => daemon.runtime.store.getKV(`runmeta:${runId}`)?.includes("release prep") ?? false)
    for (let i = 0; i < 50 && !f.includes("release prep"); i++) f = await m.frame()
    expect(f).toContain("release prep")
    // the name is searchable
    m.t.mockInput.pressKey("/")
    await Bun.sleep(30)
    await m.frame()
    await m.t.mockInput.typeText("release")
    m.t.mockInput.pressEnter()
    f = await m.frame()
    expect(f).toContain("1 of 1")
    m.t.mockInput.pressKey("p", { shift: true })
    await until(() => daemon.runtime.store.getKV(`runmeta:${runId}`)?.includes('"pinned":true') ?? false)
    for (let i = 0; i < 50 && !f.includes("◆ release prep"); i++) f = await m.frame()
    expect(f).toContain("◆ release prep")
    m.t.mockInput.pressEscape()
    m.t.mockInput.pressEscape()
    m.dispose()
  })
})

test("agent messages render Markdown (no raw ** or backticks on screen)", async () => {
  const a = await client.spawn({ adapter: "mock", name: "md", options: { speed: 0 } })
  await until(() => live.state.agents.get(a.agentId)?.status === "ready")
  daemon.runtime.emit(
    {
      type: "message.completed",
      data: {
        messageId: "md1",
        role: "assistant",
        text: "## Done\n\nAdded **rate limiting** to `POST /login`.\n\n- [x] tests pass\n- see [docs](https://example.com)\n\n| file | + |\n|---|---|\n| src/auth.ts | 42 |",
      },
    },
    a.agentId,
  )
  const m = await mount(120, 36)
  m.ui.setZoomed(a.agentId)
  let f = ""
  for (let i = 0; i < 30 && !f.includes("rate limiting"); i++) f = await m.frame()
  if (process.env.BATON_PRINT) console.log(f)
  expect(f).toContain("Added rate limiting to POST /login.")
  expect(f).toContain("☑ tests pass")
  expect(f).toContain("src/auth.ts │ 42")
  expect(f).not.toContain("**")
  expect(f).not.toContain("`POST")
  expect(f).not.toContain("## Done")
  m.dispose()
})

describe("the user's messages in the orchestrator pane: pending until delivered (daemon state)", () => {
  /** A queued message held by the daemon for the lead, as if the lead were busy. */
  const hold = (text: string) => {
    const rt = daemon.runtime
    const lead = rt.orchestrator()!
    const inputId = `in_test_${Math.random().toString(36).slice(2)}`
    lead.inputs.push({ inputId, text, mode: "queue", handed: false })
    rt.emit({ type: "input.pending", data: { inputId, text, mode: "queue" } }, lead.info.agentId)
    return inputId
  }
  const ensureLead = async () => {
    if (!live.state.orchestratorId) await client.submit("hello")
    await until(() => !!live.state.orchestratorId && !!daemon.runtime.orchestrator())
    return live.state.orchestratorId as string
  }

  test("a sent message shows at once, multi-line preserved, and lands in the thread once", async () => {
    const m = await mount(120, 40, {}, { kittyKeyboard: true })
    await m.frame()
    await m.t.mockInput.typeText("first line of ask")
    m.t.mockInput.pressEnter({ shift: true })
    await m.t.mockInput.typeText("second line of ask")
    m.t.mockInput.pressEnter()
    const id = await ensureLead()
    const want = "first line of ask\nsecond line of ask"
    await until(() => live.state.pending(id).some((p) => p.text === want) || live.state.feed(id).items.some((i) => i.kind === "user" && i.text === want))
    const f = await m.frame()
    expect(f).toContain("> first line of ask")
    expect(f).toContain("second line of ask")
    // once in the lead's pane (the demo lead also hands it to workers, whose cards show it too)
    const pane = f.slice(0, f.indexOf("\n╰"))
    expect(pane.split("first line of ask").length - 1).toBe(1)
    m.dispose()
  })

  test("queued: dimmed with its marker and place, pinned in the status line; ctrl+x cancels it, ↑ takes it back to edit", async () => {
    await ensureLead()
    // the lead can't take anything meanwhile (as if its result were still being checked): held stays held
    const lead = daemon.runtime.orchestrator()!
    lead.finishing = true
    const m = await mount(120, 40)
    hold("wait your turn please")
    hold("and then this one")
    // the events reach this client through the daemon socket: wait for them, not a fixed sleep
    await until(() => ["wait your turn please", "and then this one"].every((x) => live.state.pending().some((p) => p.text === x)))
    let f = await m.frame()
    expect(f).toContain("wait your turn please")
    expect(f).toContain("◌ queued")
    expect(f).toContain("◌ queued #2")
    expect(f).toContain("2 queued — next: wait your turn please")
    expect(f).toContain("ctrl+x cancel")
    // ctrl+x withdraws the newest one
    m.t.mockInput.pressKey("x", { ctrl: true })
    await until(() => !live.state.pending().some((p) => p.text === "and then this one"))
    f = await m.frame()
    expect(f).not.toContain("◌ queued #2")
    expect(f).toContain("1 queued — next: wait your turn please")
    // ↑ in the empty input takes the newest queued one back into the input
    m.t.mockInput.pressArrow("up")
    await until(() => !live.state.pending().some((p) => p.text === "wait your turn please"))
    await until(() => m.ui.input() === "wait your turn please")
    f = await m.frame()
    expect(f).not.toContain("◌ queued")
    lead.finishing = false
    m.dispose()
  })

  test("steering shows until the daemon reports delivery, then it is a plain line in the thread; reconnects see the same", async () => {
    const id = await ensureLead()
    const rt = daemon.runtime
    const m = await mount(120, 40)
    const inputId = "in_test_steer"
    rt.emit({ type: "input.pending", data: { inputId, text: "change course now", mode: "steer" } }, id)
    await until(() => live.state.pending(id).some((p) => p.inputId === inputId))
    let f = await m.frame()
    expect(f).toContain("change course now")
    expect(f).toContain("↳ steering")
    // a client that connects now (a reconnect) sees it pending too: it is daemon state
    const again = await BatonClient.open(daemon.socketPath, "test-2")
    const run2 = await again.live()
    expect(run2.state.pending(id).map((p) => p.text)).toContain("change course now")
    rt.emit({ type: "input.delivered", data: { inputId, via: "steer" } }, id)
    for (let i = 0; i < 20; i++) {
      f = await m.frame()
      if (!f.includes("↳ steering")) break
    }
    expect(f).toContain("change course now")
    expect(f).not.toContain("↳ steering")
    await until(() => run2.state.pending(id).length === 0)
    expect(run2.state.feed(id).items.some((i) => i.kind === "user" && i.inputId === inputId)).toBe(true)
    await run2.stop()
    again.close()
    m.dispose()
  })
})

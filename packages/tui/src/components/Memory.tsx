/**
 * Memory view (/mem, alt+m): RAM per agent with a sparkline, the biggest processes in each tree
 * and the machine's free memory, then programs agents left running. `s` puts the agent to sleep, `k` ends the
 * selected helper process, `x` stops the agent; both ask first.
 */
import type { ResourcesSnapshot } from "@batonsh/protocol"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { fmtMem, type MemRow, memLines, memRows } from "../memory.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

type Pending = { text: string; run: () => Promise<void> }

export function MemoryView(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [sel, setSel] = createSignal(0)
  const [pending, setPending] = createSignal<Pending | undefined>(undefined)
  const snap = () => ui.memory()
  const rows = createMemo(() => memRows(snap()))
  const current = (): MemRow | undefined => rows()[Math.min(sel(), Math.max(0, rows().length - 1))]
  const agentName = (id: string) => snap()?.agents.find((a) => a.agentId === id)?.name ?? ui.run.agents.get(id)?.name ?? id

  const W = () => Math.min(dims().width - 4, 110)
  const H = () => Math.max(10, dims().height - 4)

  const refresh = async () => {
    if (!ui.client) return
    try {
      ui.setMemory((await ui.client.call("resources.snapshot", { watch: true })) as ResourcesSnapshot)
    } catch {}
  }

  const fail = (what: string, e: unknown) => ui.toast(`${what} failed: ${e instanceof Error ? e.message : String(e)}`, "error")

  const sleep = async (row: MemRow | undefined) => {
    if (!row || !ui.client) return
    if (row.kind === "leftover") return ui.toast("that program isn't an agent: k ends it", "warn")
    const name = agentName(row.agentId)
    try {
      const r = await ui.client.call("agent.sleep", { agentId: row.agentId })
      if (r.ok) ui.toast(`${name} is asleep: its session closed, it wakes on the next message`)
      else ui.toast(`${name} can't sleep: ${r.reason ?? "not now"}`, "warn")
      await refresh()
    } catch (e) {
      fail("sleep", e)
    }
  }

  const askKill = (row: MemRow | undefined) => {
    if (!row || !ui.client) return
    if (row.kind === "leftover") {
      const l = snap()?.leftovers?.find((x) => x.pid === row.pid)
      const client = ui.client
      return setPending({
        text: `End ${row.name} (pid ${row.pid}${l ? `, ${fmtMem(l.rss)}` : ""}), left running by ${l?.agent ?? "an agent"}?`,
        run: async () => {
          try {
            const r = await client.call("leftovers.end", { pid: row.pid })
            if (r.ok) ui.toast(`ended ${r.name ?? row.name} (pid ${row.pid})`)
            else ui.toast(`couldn't end ${row.name} (pid ${row.pid})`, "warn")
            await refresh()
          } catch (e) {
            fail("end", e)
          }
        },
      })
    }
    if (row.kind !== "proc") return ui.toast("select a process under the agent (↓), or x to stop the agent", "warn")
    if (row.root) return ui.toast(`that is ${agentName(row.agentId)}'s own CLI: x stops the agent`, "warn")
    const proc = snap()
      ?.agents.find((a) => a.agentId === row.agentId)
      ?.top.find((p) => p.pid === row.pid)
    const client = ui.client
    setPending({
      text: `End ${row.name} (pid ${row.pid}${proc ? `, ${fmtMem(proc.rss)}` : ""}) and its children in ${agentName(row.agentId)}'s tree?`,
      run: async () => {
        try {
          const r = await client.call("process.kill", { agentId: row.agentId, pid: row.pid })
          ui.toast(`ended ${r.name} (pid ${row.pid})`)
          await refresh()
        } catch (e) {
          fail("kill", e)
        }
      },
    })
  }

  const askStop = (row: MemRow | undefined) => {
    if (!row || !ui.client) return
    if (row.kind === "leftover") return askKill(row)
    const client = ui.client
    const name = agentName(row.agentId)
    setPending({
      text: `Stop ${name}? Its session and every process it started end.`,
      run: async () => {
        try {
          await client.kill(row.agentId)
          ui.toast(`stopped ${name}`)
          await refresh()
        } catch (e) {
          fail("stop", e)
        }
      },
    })
  }

  useKeyboard((k) => {
    const p = pending()
    if (p) {
      setPending(undefined)
      if (k.name === "y" || k.name === "return" || k.name === "enter") void p.run()
      return
    }
    if (k.name === "escape" || k.name === "q") props.onClose()
    // k is "end process" here, so only the arrows move
    else if (k.name === "up") setSel((i) => Math.max(0, i - 1))
    else if (k.name === "down") setSel((i) => Math.min(Math.max(0, rows().length - 1), i + 1))
    else if (k.name === "s") void sleep(current())
    else if (k.name === "k") askKill(current())
    else if (k.name === "x") askStop(current())
    else if (k.name === "r") void refresh()
  })

  const lines = createMemo(() =>
    memLines(snap(), {
      theme: ui.theme(),
      sel: sel(),
      confirm: pending()?.text,
      color: (a) => {
        const v = ui.run.agents.get(a.agentId)
        return v ? agentLook(ui, v).color : undefined
      },
    }),
  )

  return (
    <Modal
      title="Memory"
      icon="memory"
      width={W()}
      height={Math.min(H(), lines().length + 3)}
      hint={ui.client ? "↑/↓ select · s sleep agent · k end process · x stop agent · r refresh · esc close" : "esc close"}
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}

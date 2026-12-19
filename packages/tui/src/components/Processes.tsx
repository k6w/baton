/**
 * Process view (/ps, /processes [agent]; p in an agent's zoom view): what each agent has running
 * below its own CLI. `k` ends the selected process and its children (asks first). The agent's own
 * CLI and Baton's processes are never listed. Refreshes every 10 s (the daemon's sample interval).
 */
import type { ProcessesSnapshot } from "@batonsh/protocol"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { fmtMem } from "../memory.ts"
import { PS_POLL_MS, psFilter, psLines, psRows } from "../processes.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

type Pending = { text: string; run: () => Promise<void> }

export function ProcessesView(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [snap, setSnap] = createSignal<ProcessesSnapshot | undefined>(undefined)
  const [sel, setSel] = createSignal(0)
  const [pending, setPending] = createSignal<Pending | undefined>(undefined)
  const rows = createMemo(() => psRows(snap()))
  const W = () => Math.min(dims().width - 4, 130)
  const H = () => Math.max(10, dims().height - 4)

  let inFlight = false
  const refresh = async () => {
    if (!ui.client || inFlight) return
    inFlight = true
    try {
      setSnap(await ui.client.call("processes.list", { watch: true, ...(psFilter() ? { agent: psFilter() } : {}) }))
    } catch (e) {
      ui.toast(`processes: ${e instanceof Error ? e.message : String(e)}`, "error")
    } finally {
      inFlight = false
    }
  }
  onMount(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), PS_POLL_MS)
    timer.unref?.()
    onCleanup(() => clearInterval(timer))
  })

  const askKill = () => {
    const r = rows()[Math.min(sel(), Math.max(0, rows().length - 1))]
    const client = ui.client
    if (!r || !client) return
    const p = snap()
      ?.agents.find((a) => a.agentId === r.agentId)
      ?.procs.find((x) => x.pid === r.pid)
    setPending({
      text: `End ${r.name} (pid ${r.pid}${p ? `, ${fmtMem(p.rss)}` : ""}) and its children in ${r.agent}'s tree?`,
      run: async () => {
        try {
          const res = await client.call("process.kill", { agentId: r.agentId, pid: r.pid })
          ui.toast(`ended ${res.name} (pid ${r.pid})`)
          await refresh()
        } catch (e) {
          ui.toast(`end failed: ${e instanceof Error ? e.message : String(e)}`, "error")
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
    else if (k.name === "up") setSel((i) => Math.max(0, i - 1))
    else if (k.name === "down") setSel((i) => Math.min(Math.max(0, rows().length - 1), i + 1))
    else if (k.name === "k") askKill()
    else if (k.name === "r") void refresh()
  })

  const lines = createMemo(() =>
    psLines(snap(), {
      theme: ui.theme(),
      sel: sel(),
      confirm: pending()?.text,
      filter: psFilter(),
      color: (a) => {
        const v = ui.run.agents.get(a.agentId)
        return v ? agentLook(ui, v).color : undefined
      },
    }),
  )

  return (
    <Modal
      title={psFilter() ? `Processes · ${psFilter()}` : "Processes"}
      icon="memory"
      width={W()}
      height={Math.min(H(), lines().length + 3)}
      hint={ui.client ? "↑/↓ select · k end process · r refresh · esc close" : "esc close"}
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}

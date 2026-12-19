/**
 * The models Codex offers with the reasoning efforts each supports, asked from `codex app-server`
 * (`model/list`). Needs no quota: only turns do.
 */
import { EFFORT_LEVELS, type EffortLevel, type ModelDetail } from "@batonsh/protocol"

/** One row of the app-server's `model/list` answer (only what we read). */
export interface CodexModelRow {
  model?: string
  id?: string
  displayName?: string
  description?: string
  hidden?: boolean
  supportedReasoningEfforts?: { reasoningEffort?: string }[]
}

/** model/list rows → details (hidden models and unknown effort names dropped, ids deduplicated). */
export function toDetails(rows: CodexModelRow[]): ModelDetail[] {
  const seen = new Set<string>()
  const out: ModelDetail[] = []
  for (const m of rows) {
    const id = m?.model ?? m?.id
    if (!id || m.hidden || seen.has(id)) continue
    seen.add(id)
    const efforts = (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort).filter((e): e is EffortLevel => EFFORT_LEVELS.includes(e as EffortLevel))
    out.push({
      id,
      ...(m.displayName && m.displayName !== id ? { displayName: m.displayName } : {}),
      ...(m.description ? { description: m.description } : {}),
      ...(efforts.length ? { efforts } : {}),
    })
  }
  return out
}

/** Ask `bin app-server` for its models; [] when it can't answer within `timeoutMs`. */
export async function probeCodexModels(bin: string, timeoutMs = 10_000): Promise<ModelDetail[]> {
  const proc = Bun.spawn([bin, "app-server"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true })
  const send = (o: unknown) => {
    proc.stdin.write(`${JSON.stringify(o)}\n`)
    proc.stdin.flush()
  }
  const timer = setTimeout(() => proc.kill(), timeoutMs)
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "baton", version: "0" } } })
    send({ method: "initialized" })
    send({ id: 2, method: "model/list", params: {} })
    const dec = new TextDecoder()
    let buf = ""
    for await (const chunk of proc.stdout) {
      buf += dec.decode(chunk, { stream: true })
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        try {
          const m = JSON.parse(line) as { id?: number; result?: { data?: CodexModelRow[] } }
          if (m.id === 2) return toDetails(m.result?.data ?? [])
        } catch {}
      }
    }
    return []
  } catch {
    return []
  } finally {
    clearTimeout(timer)
    proc.kill()
  }
}

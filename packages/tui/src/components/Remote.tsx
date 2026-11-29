/** Phone & web: starts the daemon's web view, shows a QR code that pairs a phone, and the paired devices (/web). */
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createSignal, onCleanup, onMount } from "solid-js"
import { copyText } from "../clipboard.ts"
import { useUi } from "../context.ts"
import { keyString } from "../keymap.ts"
import type { Line } from "../lines.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { keycap } from "../ui/widgets.ts"
import { Modal } from "./Overlays.tsx"

interface RemoteInfo {
  url: string
  openUrl: string
  lanUrls: string[]
  lan: boolean
  qr: string[]
  pairUrl?: string
  pairCode?: string
  pairExpiresAt?: number
  tls?: boolean
  fingerprint?: string
  publicUrl?: string
}

export interface DeviceRow {
  id: string
  name: string
  createdAt: number
  lastSeen: number
}

/** A link cut into rows of `width` (links have no spaces to wrap at), so all of it shows. */
function chunks(text: string, width: number): string[] {
  const w = Math.max(10, width)
  const out: string[] = []
  for (let i = 0; i < text.length; i += w) out.push(text.slice(i, i + w))
  return out.length ? out : [""]
}

export function ago(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

const LEGACY = "legacy"

export function RemoteOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const renderer = useRenderer()
  const dims = useTerminalDimensions()
  const [info, setInfo] = createSignal<RemoteInfo | undefined>()
  const [error, setError] = createSignal<string | undefined>()
  const [devices, setDevices] = createSignal<DeviceRow[]>([])
  const [legacy, setLegacy] = createSignal(false)
  const [sel, setSel] = createSignal(0)
  /** A revoke waiting for its second press: the row id, or "all". */
  const [arming, setArming] = createSignal<string | undefined>()
  const [now, setNow] = createSignal(Date.now())
  const start = async (opts: { lan?: boolean; rotate?: boolean; tls?: boolean; tailscale?: boolean } = {}) => {
    try {
      setInfo(await ui.client?.call("remote.start", opts))
      setError(undefined)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const refresh = async () => {
    const r = await ui.client?.call("remote.devices", {}).catch(() => undefined)
    if (!r) return
    setDevices(r.devices)
    setLegacy(r.legacy)
    setSel((s) => Math.min(s, Math.max(0, rows().length - 1)))
  }
  /** Selectable rows: each device, then the shared link while it works. */
  const rows = () => [...devices().map((d) => d.id), ...(legacy() ? [LEGACY] : [])]
  const revoke = async (what: string) => {
    setArming(undefined)
    const r = await ui.client?.call("remote.revoke", what === "all" ? { all: true } : what === LEGACY ? { legacy: true } : { deviceId: what })
    ui.toast(r?.ok ? (what === "all" ? "every device signed out" : "signed out") : "nothing to sign out")
    await refresh()
    // the open link changes once the shared token is gone
    if (what === "all" || what === LEGACY) await start({ lan: info()?.lan, tls: info()?.tls })
  }
  const copy = (text: string) => {
    const via = copyText(renderer, text)
    ui.toast(via.startsWith("nothing") ? `couldn't copy the link: ${via}` : "pairing link copied — it works once, for 10 minutes")
  }
  onMount(() => void start())
  const tick = setInterval(() => {
    setNow(Date.now())
    void refresh()
  }, 5000)
  onCleanup(() => clearInterval(tick))
  useKeyboard((k) => {
    const ks = keyString(k)
    const i = info()
    const armed = arming()
    if (ks !== "x" && ks !== "shift+x") setArming(undefined)
    if (k.name === "escape" || k.name === "return" || k.name === "enter") props.onClose()
    else if (k.name === "up" || ks === "k") setSel((s) => Math.max(0, s - 1))
    else if (k.name === "down" || ks === "j") setSel((s) => Math.min(Math.max(0, rows().length - 1), s + 1))
    else if (ks === "x") {
      const id = rows()[sel()]
      if (id) armed === id ? void revoke(id) : setArming(id)
    } else if (ks === "shift+x") {
      if (rows().length) armed === "all" ? void revoke("all") : setArming("all")
    } else if ((ks === "c" || ks === "y") && i) copy(i.pairUrl ?? i.openUrl)
    else if (ks === "p") void start({ lan: i?.lan, tls: i?.tls })
    else if (ks === "l") void start({ lan: !i?.lan, tls: i?.tls })
    else if (ks === "h") void start({ lan: i?.lan, tls: !i?.tls })
    else if (ks === "t") void start({ lan: i?.lan, tailscale: !i?.publicUrl })
    else if (ks === "r") void start({ lan: i?.lan, tls: i?.tls, rotate: true })
    else if (ks === "s") {
      void ui.client?.call("remote.stop", {}).then(() => ui.toast("web view stopped"))
      props.onClose()
    }
  })
  /** Other ways in: the remaining network addresses, each with the same pairing code. */
  const others = (i: RemoteInfo) => {
    const link = i.pairUrl ?? i.openUrl
    const key = link.includes("#") ? link.slice(link.indexOf("#")) : ""
    return [...new Set(i.lanUrls.map((u) => `${u.replace(/\/?#.*$/, "").replace(/\/$/, "")}/${key}`))].filter((u) => u && u !== link)
  }
  const inner = () => W() - 4
  const deviceLines = (): Line[] => {
    const t = ui.theme()
    const out: Line[] = [{ segs: [{ text: "Paired devices", fg: t.text, bold: true }] }]
    if (!rows().length) out.push({ segs: [{ text: "  none yet — scan the code with your phone", fg: t.textMuted }] })
    devices().forEach((d, n) => {
      const on = sel() === n
      out.push({
        segs: [
          { text: on ? "› " : "  ", fg: t.accent },
          { text: d.name.padEnd(24).slice(0, 24), fg: on ? t.accent : t.text, bold: on },
          { text: `  seen ${ago(d.lastSeen, now())} · paired ${new Date(d.createdAt).toLocaleDateString()}`, fg: t.textMuted },
        ],
      })
    })
    if (legacy()) {
      const on = sel() === devices().length
      out.push({
        segs: [
          { text: on ? "› " : "  ", fg: t.accent },
          { text: "legacy link".padEnd(24), fg: on ? t.accent : t.warning, bold: on },
          { text: "  shared token: works for anyone who has the old link", fg: t.textMuted },
        ],
      })
    }
    const armed = arming()
    if (armed && armed !== "all")
      out.push({
        segs: [
          {
            text: `  x again to ${armed === LEGACY ? "revoke the legacy link" : `sign out ${devices().find((d) => d.id === armed)?.name ?? "it"}`}`,
            fg: t.warning,
          },
        ],
      })
    if (armed === "all") out.push({ segs: [{ text: "  X again to sign out every device and the legacy link", fg: t.warning }] })
    return out
  }
  const text = (): Line[] => {
    const t = ui.theme()
    const i = info()
    if (error()) return [{ segs: [{ text: error()!, fg: t.error }] }]
    if (!i) return [{ segs: [{ text: "starting…", fg: t.textMuted }] }]
    const out: Line[] = []
    const link = i.pairUrl ?? i.openUrl
    for (const row of chunks(link, inner())) out.push({ segs: [{ text: row, fg: t.accent, bold: true }] })
    if (i.pairCode && i.pairExpiresAt) {
      const left = i.pairExpiresAt - now()
      out.push({
        segs:
          left > 0
            ? [
                { text: "pairing code ", fg: t.textMuted },
                { text: i.pairCode, fg: t.text, bold: true },
                { text: ` · works once · expires in ${Math.max(1, Math.round(left / 60_000))} min`, fg: t.textMuted },
              ]
            : [{ text: "this pairing code expired — press p for a new one", fg: t.warning }],
      })
    }
    out.push({
      segs: [
        { text: i.lan ? "reachable from your network — " : "this machine only — ", fg: t.textMuted },
        { text: i.lan ? "scan it with your phone" : "press l to allow your phone (same Wi-Fi)", fg: i.lan ? t.success : t.warning },
      ],
    })
    const more = others(i)
    if (more.length) {
      out.push({ segs: [{ text: "also at:", fg: t.textMuted }] })
      for (const u of more) for (const row of chunks(u, inner() - 2)) out.push({ segs: [{ text: `  ${row}`, fg: t.textMuted }] })
    }
    if (i.publicUrl) out.push({ segs: [{ text: "Published on your tailnet with a real HTTPS certificate.", fg: t.success }] })
    else if (i.tls)
      out.push({ segs: [{ text: `HTTPS (Baton's certificate — trust it once on the phone) · ${i.fingerprint?.slice(0, 23) ?? ""}…`, fg: t.success }] })
    else if (i.lan) out.push({ segs: [{ text: "Plain HTTP on your network — h for HTTPS, t for Tailscale.", fg: t.warning }] })
    out.push({ segs: [] }, ...deviceLines(), { segs: [] })
    out.push({
      segs: [
        keycap(t, "↑↓"),
        { text: " device  ", fg: t.textMuted },
        keycap(t, "x"),
        { text: " sign out  ", fg: t.textMuted },
        keycap(t, "X"),
        { text: " sign out all  ", fg: t.textMuted },
        keycap(t, "p"),
        { text: " new code  ", fg: t.textMuted },
        keycap(t, "c"),
        { text: " copy link", fg: t.textMuted },
      ],
    })
    out.push({
      segs: [
        keycap(t, "l"),
        { text: i.lan ? " this machine only  " : " phone / network  ", fg: t.textMuted },
        keycap(t, "h"),
        { text: i.tls ? " http  " : " https  ", fg: t.textMuted },
        keycap(t, "t"),
        { text: " tailscale  ", fg: t.textMuted },
        keycap(t, "r"),
        { text: " new legacy link  ", fg: t.textMuted },
        keycap(t, "s"),
        { text: " stop  ", fg: t.textMuted },
        keycap(t, "esc"),
        { text: " close", fg: t.textMuted },
      ],
    })
    return out
  }
  const lines = (): Line[] => {
    const i = info()
    const body = text()
    // the code is always black on white, whatever the theme: phones need the contrast
    if (!i || error() || i.qr.length + body.length + 4 > dims().height - 2) return body
    return [...i.qr.map((q): Line => ({ segs: [{ text: "  " }, { text: q, fg: "#ffffff", bg: "#000000" }] })), { segs: [] }, ...body]
  }
  // wide enough for the whole link when the terminal is
  const W = () => Math.min(Math.max(96, (info()?.qr[0]?.length ?? 40) + 8, (info()?.pairUrl ?? info()?.openUrl ?? "").length + 4), dims().width - 4)
  return (
    <Modal title="Phone & web" width={W()} height={Math.min(lines().length + 3, dims().height - 2)} hint="pair a phone · follow, approve and send tasks">
      <Txt value={toStyled(lines(), inner())} />
    </Modal>
  )
}

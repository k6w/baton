/**
 * Phone & web: starts the daemon's web view, shows a QR code that pairs a phone, the paired devices
 * and the read-only share links (/web); v makes a share link, x x revokes one (/share makes one too).
 */
import type { RemoteShareInfo } from "@batonsh/protocol"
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
  localPairUrl?: string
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

/** What streamer mode shows instead of a link, code or QR that grants access. */
export const HIDDEN = "link, pairing code and QR hidden in streamer mode — c still copies the link · /streamer off to show"

/** `/share [name] [2h]`: a duration anywhere sets how long it works, the rest is who it's for. */
export function parseShareArgs(arg: string): { name?: string; expires?: string } {
  const words = arg.trim().split(/\s+/).filter(Boolean)
  const dur = words.findIndex((w) => /^\d+(\.\d+)?(s|m|h|d)$/i.test(w))
  const expires = dur >= 0 ? words[dur] : undefined
  const name = words
    .filter((_, i) => i !== dur)
    .join(" ")
    .replace(/^["']|["']$/g, "")
  return { ...(name ? { name } : {}), ...(expires ? { expires } : {}) }
}

/** "1h 20m left" for a share link. */
export function leftText(expiresAt: number, now: number): string {
  const m = Math.round((expiresAt - now) / 60_000)
  if (m <= 0) return "expiring"
  if (m < 60) return `${m}m left`
  if (m < 48 * 60) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""} left`
  return `${Math.round(m / 1440)}d left`
}

/** A just-made share link, as the screen shows it. */
interface ShareMade {
  url: string
  share: RemoteShareInfo
  expiresIn: string
  warnings: string[]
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
  const [shares, setShares] = createSignal<RemoteShareInfo[]>([])
  const [made, setMade] = createSignal<ShareMade | undefined>()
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
    setShares(r.shares ?? [])
    setLegacy(r.legacy)
    setSel((s) => Math.min(s, Math.max(0, rows().length - 1)))
  }
  /** Selectable rows: each device, each share link, then the shared link while it works. */
  const rows = () => [...devices().map((d) => d.id), ...shares().map((x) => x.id), ...(legacy() ? [LEGACY] : [])]
  const isShare = (id: string) => shares().some((x) => x.id === id)
  const revoke = async (what: string) => {
    setArming(undefined)
    const share = isShare(what)
    const r = await ui.client?.call(
      "remote.revoke",
      what === "all" ? { all: true } : what === LEGACY ? { legacy: true } : share ? { shareId: what } : { deviceId: what },
    )
    if (share && made()?.share.id === what) setMade(undefined)
    if (what === "all") setMade(undefined)
    ui.toast(r?.ok ? (what === "all" ? "every device and share link signed out" : share ? "share link revoked" : "signed out") : "nothing to sign out")
    await refresh()
    // the open link changes once the shared token is gone
    if (what === "all" || what === LEGACY) await start({ lan: info()?.lan, tls: info()?.tls })
  }
  const copy = (text: string) => {
    const via = copyText(renderer, text, { raw: true })
    ui.toast(via.startsWith("nothing") ? `couldn't copy the link: ${via}` : "pairing link copied — it works once, for 10 minutes")
  }
  /** A new read-only link: copied, shown with its warnings. */
  const share = async () => {
    try {
      const r = await ui.client?.call("remote.share", { lan: info()?.lan, tls: info()?.tls, sharedBy: ui.me || undefined })
      if (!r) return
      setMade(r)
      const via = copyText(renderer, r.url, { raw: true })
      ui.toast(
        `read-only link ${via.startsWith("nothing") ? "made" : "copied"} · works for ${r.expiresIn}`,
        r.warnings.some((w) => /only works on this machine|Plain HTTP/.test(w)) ? "warn" : undefined,
      )
      await refresh()
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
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
    } else if (ks === "v") void share()
    else if ((ks === "c" || ks === "y") && i) copy(i.pairUrl ?? i.openUrl)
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
    if (!devices().length && !legacy()) out.push({ segs: [{ text: "  none yet — scan the code with your phone", fg: t.textMuted }] })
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
    if (shares().length) out.push({ segs: [{ text: "Read-only links", fg: t.text, bold: true }] })
    shares().forEach((x, n) => {
      const on = sel() === devices().length + n
      out.push({
        segs: [
          { text: on ? "› " : "  ", fg: t.accent },
          { text: x.name.padEnd(24).slice(0, 24), fg: on ? t.accent : t.text, bold: on },
          { text: "  read-only", fg: t.info },
          {
            text: ` · ${x.watching ? `${x.watching} watching` : "nobody watching"} · ${leftText(x.expiresAt, now())} · max ${x.maxViewers}`,
            fg: t.textMuted,
          },
        ],
      })
    })
    if (legacy()) {
      const on = sel() === devices().length + shares().length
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
            text: `  x again to ${
              armed === LEGACY
                ? "revoke the legacy link"
                : isShare(armed)
                  ? `revoke the read-only link for ${shares().find((x) => x.id === armed)?.name ?? "it"}`
                  : `sign out ${devices().find((d) => d.id === armed)?.name ?? "it"}`
            }`,
            fg: t.warning,
          },
        ],
      })
    if (armed === "all") out.push({ segs: [{ text: "  X again to sign out every device, share link and the legacy link", fg: t.warning }] })
    return out
  }
  const text = (): Line[] => {
    const t = ui.theme()
    const i = info()
    if (error()) return [{ segs: [{ text: error()!, fg: t.error }] }]
    if (!i) return [{ segs: [{ text: "starting…", fg: t.textMuted }] }]
    const out: Line[] = []
    const link = i.pairUrl ?? i.openUrl
    // streamer mode: the link, the pairing code and the QR grant access — never on screen
    const hidden = ui.prefs.streamer
    if (hidden) out.push({ segs: [{ text: HIDDEN, fg: t.warning, bold: true }] })
    else for (const row of chunks(link, inner())) out.push({ segs: [{ text: row, fg: t.accent, bold: true }] })
    if (!hidden && i.pairCode && i.pairExpiresAt) {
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
    // opened on this machine, this one pairs the browser with full control
    if (!hidden && i.localPairUrl && i.localPairUrl !== link) {
      out.push({ segs: [{ text: "on this machine (full control):", fg: t.textMuted }] })
      for (const row of chunks(i.localPairUrl, inner() - 2)) out.push({ segs: [{ text: `  ${row}`, fg: t.accent }] })
    }
    const more = hidden ? [] : others(i)
    if (more.length) {
      out.push({ segs: [{ text: "also at:", fg: t.textMuted }] })
      for (const u of more) for (const row of chunks(u, inner() - 2)) out.push({ segs: [{ text: `  ${row}`, fg: t.textMuted }] })
    }
    if (i.publicUrl) out.push({ segs: [{ text: "Published on your tailnet with a real HTTPS certificate.", fg: t.success }] })
    else if (i.tls)
      out.push({ segs: [{ text: `HTTPS (Baton's certificate — trust it once on the phone) · ${i.fingerprint?.slice(0, 23) ?? ""}…`, fg: t.success }] })
    else if (i.lan) out.push({ segs: [{ text: "Plain HTTP on your network — h for HTTPS, t for Tailscale.", fg: t.warning }] })
    const m = made()
    if (m) {
      out.push({ segs: [] }, { segs: [{ text: `Read-only link for ${m.share.name} · works for ${m.expiresIn}`, fg: t.text, bold: true }] })
      if (hidden) out.push({ segs: [{ text: "  link hidden in streamer mode (it was copied)", fg: t.warning }] })
      else for (const row of chunks(m.url, inner())) out.push({ segs: [{ text: row, fg: t.info }] })
      for (const w of m.warnings) out.push({ segs: [{ text: `! ${w}`, fg: t.warning, bold: true }] })
    }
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
        { text: " copy link  ", fg: t.textMuted },
        keycap(t, "v"),
        { text: " read-only link", fg: t.textMuted },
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
    if (!i || error() || ui.prefs.streamer || i.qr.length + body.length + 4 > dims().height - 2) return body
    return [...i.qr.map((q): Line => ({ segs: [{ text: "  " }, { text: q, fg: "#ffffff", bg: "#000000" }] })), { segs: [] }, ...body]
  }
  // wide enough for the whole link when the terminal is
  const W = () =>
    ui.prefs.streamer
      ? Math.min(96, dims().width - 4)
      : Math.min(Math.max(96, (info()?.qr[0]?.length ?? 40) + 8, (info()?.pairUrl ?? info()?.openUrl ?? "").length + 4), dims().width - 4)
  return (
    <Modal
      title="Phone & web"
      icon="web"
      width={W()}
      height={Math.min(lines().length + 3, dims().height - 2)}
      hint="esc close · pair a phone to follow, approve and send tasks"
    >
      <Txt value={toStyled(lines(), inner())} />
    </Modal>
  )
}

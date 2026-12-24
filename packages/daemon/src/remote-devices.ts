/**
 * Paired devices for the web view. A phone scans a QR code carrying a one-time pairing code (10 minutes,
 * kept in memory only) and trades it for its own token; each device can be renamed and revoked on its own.
 * Only token hashes are stored, next to the project's link token and signing secret (owner-only file).
 *
 * The old shared link token keeps working ("legacy link") until it is revoked or rotated.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { stateDir } from "@batonsh/kernel"
import type { Share } from "./remote-shares.ts"

export const PAIR_TTL_MS = 10 * 60_000
/**
 * Wrong codes one address may send per pairing window before it is turned away (a guessed code
 * would need ~2^40 tries anyway). Counted per address, so one device on the network can't lock
 * everyone else out by spending a shared budget.
 */
export const PAIR_MAX_FAILURES = 20
/** Backstop across all addresses: past this many wrong codes in a window, every open code is dropped. */
const PAIR_MAX_FAILURES_TOTAL = 1000

export interface Device {
  id: string
  name: string
  createdAt: number
  lastSeen: number
  /** sha256 of the device's token (the token itself is never stored). */
  tokenHash: string
  /** Paired from a browser on this machine (the `baton web` link): full control under `full_control = "local"`. */
  local?: boolean
  /** Paired by a click on the desktop shortcut: the next click replaces it. */
  launcher?: boolean
}

export interface DeviceInfo {
  id: string
  name: string
  createdAt: number
  lastSeen: number
  local?: boolean
}

interface State {
  devices: Device[]
}

/** Who is calling the web view: the shared link, a paired device, or a read-only share link. */
export type Caller = { kind: "legacy" } | { kind: "device"; device: Device } | { kind: "viewer"; share: Share }

const remoteDir = () => join(stateDir(), "remote")
const projectKey = (projectRoot: string) => createHash("sha1").update(projectRoot).digest("hex").slice(0, 16)
const sha = (t: string) => createHash("sha256").update(t).digest("hex")

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** A readable device name from a browser's user agent ("iPhone · Safari"). */
export function deviceName(ua: string | null | undefined): string {
  const s = ua ?? ""
  const os = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? (/;\s*([^;)]+?)\s+Build\//.exec(s)?.[1]?.trim() ?? "Android")
        : /Windows/.test(s)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(s)
            ? "Mac"
            : /CrOS/.test(s)
              ? "Chromebook"
              : /Linux/.test(s)
                ? "Linux"
                : ""
  const browser = /EdgA?\//.test(s) ? "Edge" : /Firefox|FxiOS/.test(s) ? "Firefox" : /CriOS|Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : ""
  return [os, browser].filter(Boolean).join(" · ") || "Browser"
}

/** Pairing codes: 8 characters without look-alikes, shown as ABCD-EFGH. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "")

export class DeviceStore {
  private readonly file: string
  private state: State
  private codes = new Map<string, { until: number; launcher: boolean }>()
  /** Wrong codes per address in the current window (and when that window ends). */
  private failures = new Map<string, { n: number; until: number }>()
  private totalFailures = 0
  private lastWrite = new Map<string, number>()

  constructor(
    readonly projectRoot: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(remoteDir(), `${projectKey(projectRoot)}.devices.json`)
    this.state = this.load()
  }

  private load(): State {
    if (existsSync(this.file))
      try {
        const s = JSON.parse(readFileSync(this.file, "utf8")) as State
        if (Array.isArray(s.devices)) return { devices: s.devices.filter((d) => d && typeof d.tokenHash === "string") }
      } catch {}
    return { devices: [] }
  }

  private save(): void {
    mkdirSync(remoteDir(), { recursive: true, mode: 0o700 })
    writeFileSync(this.file, JSON.stringify(this.state, null, 2), { mode: 0o600 })
  }

  /** A fresh one-time pairing code (expires after 10 minutes). `launcher`: for the desktop shortcut's link. */
  newCode(launcher = false): { code: string; expiresAt: number } {
    this.prune()
    let raw = ""
    for (let i = 0; i < 8; i++) raw += ALPHABET[randomInt(ALPHABET.length)]
    const expiresAt = this.now() + PAIR_TTL_MS
    this.codes.set(raw, { until: expiresAt, launcher })
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt }
  }

  private prune(): void {
    const t = this.now()
    for (const [c, x] of this.codes) if (x.until <= t) this.codes.delete(c)
    for (const [a, f] of this.failures) if (f.until <= t) this.failures.delete(a)
  }

  /** Has `from` (the caller's address) used up its wrong codes for now? */
  pairBlocked(from = ""): boolean {
    const f = this.failures.get(from)
    if (f && f.until <= this.now()) this.failures.delete(from)
    return (this.failures.get(from)?.n ?? 0) >= PAIR_MAX_FAILURES
  }

  /**
   * Trade a pairing code for a device token; the code is used up either way it matches. `from`:
   * the caller's address, for the per-address limit on wrong codes. `local`: the request came from this machine.
   * `open`: does a device have a page open now?
   */
  pair(code: string, name: string, from = "", local = false, open: (id: string) => boolean = () => true): { token: string; device: DeviceInfo } | undefined {
    this.prune()
    if (this.pairBlocked(from)) return undefined
    const want = normCode(code)
    const hit = [...this.codes.keys()].find((c) => same(c, want))
    if (!hit) {
      const f = this.failures.get(from) ?? { n: 0, until: this.now() + PAIR_TTL_MS }
      f.n++
      this.failures.set(from, f)
      if (++this.totalFailures >= PAIR_MAX_FAILURES_TOTAL) {
        this.codes.clear()
        this.totalFailures = 0
      }
      return undefined
    }
    const launcher = local && !!this.codes.get(hit)?.launcher
    this.codes.delete(hit)
    this.failures.delete(from)
    const token = `d_${randomBytes(24).toString("base64url")}`
    const t = this.now()
    const device: Device = {
      id: randomBytes(6).toString("hex"),
      name: cleanName(name) || "Browser",
      createdAt: t,
      lastSeen: t,
      tokenHash: sha(token),
      ...(local ? { local: true } : {}),
      ...(launcher ? { launcher: true } : {}),
    }
    // each click on the shortcut pairs again: the keys of earlier clicks go, except one an open page still
    // uses, or one so new that its page may be about to (a double click)
    if (launcher) this.state.devices = this.state.devices.filter((d) => !d.launcher || open(d.id) || t - d.createdAt < 60_000)
    this.state.devices.push(device)
    this.save()
    return { token, device: info(device) }
  }

  /** The device a token belongs to (and note that it was seen; written at most once a minute). */
  check(token: string): Device | undefined {
    if (!token.startsWith("d_")) return undefined
    const h = sha(token)
    const d = this.state.devices.find((x) => same(x.tokenHash, h))
    if (!d) return undefined
    const t = this.now()
    d.lastSeen = t
    if (t - (this.lastWrite.get(d.id) ?? 0) > 60_000) {
      this.lastWrite.set(d.id, t)
      this.save()
    }
    return d
  }

  list(): DeviceInfo[] {
    return this.state.devices.map(info)
  }

  rename(id: string, name: string): boolean {
    const d = this.state.devices.find((x) => x.id === id)
    const n = cleanName(name)
    if (!d || !n) return false
    d.name = n
    this.save()
    return true
  }

  revoke(id: string): boolean {
    const before = this.state.devices.length
    this.state.devices = this.state.devices.filter((x) => x.id !== id)
    if (this.state.devices.length === before) return false
    this.save()
    return true
  }

  revokeAll(): number {
    const n = this.state.devices.length
    this.state.devices = []
    this.codes.clear()
    this.save()
    return n
  }
}

const cleanName = (n: string) =>
  n
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 40)
const info = (d: Device): DeviceInfo => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeen: d.lastSeen, ...(d.local ? { local: true } : {}) })

const stores = new Map<string, DeviceStore>()
/** One store per project (pairing codes live in memory, shared by every server restart). */
export function deviceStore(projectRoot: string): DeviceStore {
  const key = `${stateDir()}|${projectRoot}`
  let s = stores.get(key)
  if (!s) {
    s = new DeviceStore(projectRoot)
    stores.set(key, s)
  }
  return s
}

/**
 * Read-only share links for the web view ("watch my run"). `baton web --share` / `/share` makes a link
 * whose token (`v_…`) only reads the run: every action route refuses it (remote.ts), and everything it
 * receives goes through secret redaction. Each link expires (default `[remote] share_ttl`, 2h), lets at most
 * a few browsers watch at once, and can be revoked on its own. Only token hashes are stored, next to
 * the paired devices (owner-only file); a share link never carries a device token.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { stateDir } from "@batonsh/kernel"

export const SHARE_DEFAULT_TTL_MS = 2 * 60 * 60_000
/** A link never outlives a week, whatever was asked for. */
export const SHARE_MAX_TTL_MS = 7 * 24 * 60 * 60_000
export const SHARE_DEFAULT_MAX_VIEWERS = 5
/** Active links per project: making more drops nothing, it is refused. */
export const SHARE_MAX_ACTIVE = 20
/** Wrong share tokens one address may send per window before it is turned away (like pairing codes). */
export const SHARE_MAX_FAILURES = 20
const FAILURE_WINDOW_MS = 10 * 60_000

export interface Share {
  id: string
  /** Who the link is for ("Sam"): the name viewers show up under. */
  name: string
  /** Who made it, shown on the viewer's page. */
  sharedBy: string
  createdAt: number
  expiresAt: number
  maxViewers: number
  /** sha256 of the token (the token itself is never stored). */
  tokenHash: string
}

export type ShareInfo = Omit<Share, "tokenHash">

const remoteDir = () => join(stateDir(), "remote")
const projectKey = (projectRoot: string) => createHash("sha1").update(projectRoot).digest("hex").slice(0, 16)
const sha = (t: string) => createHash("sha256").update(t).digest("hex")

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const cleanName = (n: string) =>
  n
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 40)

/** "2h", "30m", "1d", "90s", "45" (minutes) → ms; undefined when it isn't a duration. */
export function parseDuration(s: string | undefined): number | undefined {
  if (!s) return undefined
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h|d)?\s*$/i.exec(s)
  if (!m) return undefined
  const n = Number(m[1])
  const unit = (m[2] ?? "m").toLowerCase()
  const ms = n * ({ s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as Record<string, number>)[unit]!
  return ms > 0 ? ms : undefined
}

/** "1h 30m" / "45m" / "2d" for a span in ms. */
export function formatSpan(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m < 60) return `${m}m`
  if (m < 48 * 60) return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`
  return `${Math.round(m / 1440)}d`
}

export class ShareStore {
  private readonly file: string
  private shares: Share[]
  private failures = new Map<string, { n: number; until: number }>()

  constructor(
    readonly projectRoot: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(remoteDir(), `${projectKey(projectRoot)}.shares.json`)
    this.shares = this.load()
  }

  private load(): Share[] {
    if (existsSync(this.file))
      try {
        const s = JSON.parse(readFileSync(this.file, "utf8")) as { shares?: Share[] }
        if (Array.isArray(s.shares)) return s.shares.filter((x) => x && typeof x.tokenHash === "string" && typeof x.expiresAt === "number")
      } catch {}
    return []
  }

  private save(): void {
    mkdirSync(remoteDir(), { recursive: true, mode: 0o700 })
    writeFileSync(this.file, JSON.stringify({ shares: this.shares }, null, 2), { mode: 0o600 })
  }

  /** Drop expired links (saved only when something went). */
  private prune(): void {
    const t = this.now()
    const before = this.shares.length
    this.shares = this.shares.filter((s) => s.expiresAt > t)
    if (this.shares.length !== before) this.save()
    for (const [a, f] of this.failures) if (f.until <= t) this.failures.delete(a)
  }

  /** A new read-only link. Throws when too many are active. */
  create(opts: { name?: string; sharedBy?: string; ttlMs?: number; maxViewers?: number } = {}): { token: string; share: ShareInfo } {
    this.prune()
    if (this.shares.length >= SHARE_MAX_ACTIVE)
      throw new Error(`${SHARE_MAX_ACTIVE} share links are already active: revoke some first (baton web --devices lists them)`)
    const ttl = Math.min(SHARE_MAX_TTL_MS, Math.max(60_000, opts.ttlMs ?? SHARE_DEFAULT_TTL_MS))
    const t = this.now()
    const token = `v_${randomBytes(24).toString("base64url")}`
    const share: Share = {
      id: `s${randomBytes(5).toString("hex")}`,
      name: cleanName(opts.name ?? "") || "Guest",
      sharedBy: cleanName(opts.sharedBy ?? "") || "someone",
      createdAt: t,
      expiresAt: t + ttl,
      maxViewers: Number.isFinite(opts.maxViewers) ? Math.max(1, Math.min(50, Math.floor(opts.maxViewers as number))) : SHARE_DEFAULT_MAX_VIEWERS,
      tokenHash: sha(token),
    }
    this.shares.push(share)
    this.save()
    return { token, share: info(share) }
  }

  /** Has `from` sent too many wrong share tokens for now? */
  blocked(from = ""): boolean {
    const f = this.failures.get(from)
    if (f && f.until <= this.now()) this.failures.delete(from)
    return (this.failures.get(from)?.n ?? 0) >= SHARE_MAX_FAILURES
  }

  /** The live (unexpired, unrevoked) share a token belongs to. A wrong `v_` token counts against `from`. */
  check(token: string, from = ""): Share | undefined {
    if (!token.startsWith("v_")) return undefined
    if (this.blocked(from)) return undefined
    const h = sha(token)
    const s = this.shares.find((x) => same(x.tokenHash, h))
    if (s && s.expiresAt > this.now()) return s
    const f = this.failures.get(from) ?? { n: 0, until: this.now() + FAILURE_WINDOW_MS }
    f.n++
    this.failures.set(from, f)
    return undefined
  }

  list(): ShareInfo[] {
    this.prune()
    return this.shares.map(info)
  }

  revoke(id: string): boolean {
    const before = this.shares.length
    this.shares = this.shares.filter((x) => x.id !== id)
    if (this.shares.length === before) return false
    this.save()
    return true
  }

  revokeAll(): number {
    this.prune()
    const n = this.shares.length
    this.shares = []
    this.save()
    return n
  }
}

const info = ({ tokenHash: _, ...rest }: Share): ShareInfo => rest

const stores = new Map<string, ShareStore>()
/** One store per project (shared by every server restart, so rate limits survive one). */
export function shareStore(projectRoot: string): ShareStore {
  const key = `${stateDir()}|${projectRoot}`
  let s = stores.get(key)
  if (!s) {
    s = new ShareStore(projectRoot)
    stores.set(key, s)
  }
  return s
}

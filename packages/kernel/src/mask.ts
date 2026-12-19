/**
 * Streamer mode: mask what must not be seen on a shared screen (a stream, a recording, a screen share).
 * Display only — never applied to stored events or to what agents receive.
 *
 * Masks secrets (redactSecrets: tokens, `KEY=value` passwords, URL credentials, private keys), emails,
 * IPv4 / IPv6 addresses, phone numbers, the home directory and username in paths, and this machine's
 * hostname. Like redact.ts, every pattern uses bounded quantifiers only, so the cost stays linear in the
 * input even when it is hostile; cheap `includes` checks skip the patterns that cannot match.
 */
import { homedir, hostname, userInfo } from "node:os"
import { redactSecrets } from "./redact.ts"

/** What replaces an email, address or number. */
export const MASK = "•••"

export interface MaskContext {
  /** The home directory (→ `~`). */
  home?: string
  /** The login name (hidden after /Users/, /home/, C:\Users\). */
  user?: string
  /** This machine's hostname. */
  host?: string
}

let local: Required<MaskContext> | undefined
/** The current machine's home, user and hostname (read once). */
export function localMaskContext(): Required<MaskContext> {
  if (!local) {
    let user = ""
    try {
      user = userInfo().username
    } catch {}
    let host = ""
    try {
      host = hostname()
    } catch {}
    local = { home: homedir(), user, host }
  }
  return local
}

const EMAIL = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,64})@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}(?![A-Za-z0-9-]|\.[A-Za-z0-9])/g

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)"
/** Not after a letter, digit, dot, `v`, `@` or `-` (versions: v1.2.3.4, pkg@1.2.3.4, node-1.2.3.4) and not followed by more dotted digits. */
const IPV4 = new RegExp(`(?<![\\w.@-])${OCTET}(?:\\.${OCTET}){3}(?![\\w-]|\\.\\d)`, "g")

/** Colon-separated hex groups; filtered below so times (12:30:45) and `std::vector` stay. */
const IPV6 = /(?<![\w:.])(?:[0-9A-Fa-f]{1,4}:){1,7}(?:[0-9A-Fa-f]{1,4}|:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,5}|:)(?![\w:])/g

/** +1 415 555 0132 · (415) 555-0132 · 415-555-0132 · +44 20 7946 0958 (separators required, digits counted below). */
const PHONE = /(?<![\w+.:/-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])(?:\d{2,4}[ .-]\d{3,4}|\d{5,8})(?![\w-]|[.:]\d)/g

function isIpv6(m: string): boolean {
  if (m === "::" || m === "::1") return false
  const colons = m.split(":").length - 1
  if (!m.includes("::") && colons < 5) return false
  const hex = m.replace(/:/g, "")
  // at least one group with a letter or more than two digits: times and plain numbers stay
  return hex.length >= 4 && /[A-Fa-f]|\d{3}/.test(hex)
}

function isPhone(m: string): boolean {
  const digits = m.replace(/\D/g, "").length
  return m.startsWith("+") ? digits >= 8 && digits <= 15 : digits >= 10 && digits <= 12
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const pathRes = new Map<string, RegExp>()
function cachedRe(key: string, make: () => RegExp): RegExp {
  let re = pathRes.get(key)
  if (!re) {
    if (pathRes.size > 32) pathRes.clear()
    re = make()
    pathRes.set(key, re)
  }
  re.lastIndex = 0
  return re
}

/** `text` with secrets, emails, addresses, phone numbers, the home directory, username and hostname masked. */
export function maskForDisplay(text: string, ctx: MaskContext = localMaskContext()): string {
  if (!text) return text
  let out = redactSecrets(text).text
  const { home, user, host } = ctx
  if (home && home.length > 1 && out.includes(home)) out = out.split(home).join("~")
  if (user && user.length > 1 && out.includes(user)) {
    // only inside home-like paths: a username that is a common word ("dev") stays elsewhere
    const re = cachedRe(`u:${user}`, () => new RegExp(`([/\\\\](?:Users|home|export/home)[/\\\\])${escapeRe(user)}(?![\\w.-])`, "gi"))
    out = out.replace(re, `$1${MASK}`)
  }
  if (host && host.length > 2) {
    const base = host.replace(/\.local$/i, "")
    if (base.length > 2 && out.toLowerCase().includes(base.toLowerCase())) {
      const re = cachedRe(`h:${base}`, () => new RegExp(`(?<![\\w-])${escapeRe(base)}(?:\\.local)?(?![\\w-])`, "gi"))
      out = out.replace(re, MASK)
    }
  }
  if (out.includes("@")) out = out.replace(EMAIL, (m, local: string) => (local === "git" ? m : `${MASK}@${MASK}`))
  if (out.includes(".")) out = out.replace(IPV4, (m) => (m === "127.0.0.1" || m === "0.0.0.0" ? m : MASK))
  if (out.includes(":")) out = out.replace(IPV6, (m) => (isIpv6(m) ? MASK : m))
  if (/\d[ .()-]{1,2}\d/.test(out)) out = out.replace(PHONE, (m) => (isPhone(m) ? MASK : m))
  return out
}

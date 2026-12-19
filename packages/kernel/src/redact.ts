/**
 * Secret redaction for text that leaves the machine (notifications, exports). Best effort: known token shapes,
 * private keys (PEM, PGP), credentials in URLs and secret-looking `key=value` pairs.
 *
 * Every pattern starts with a literal anchor and uses bounded quantifiers only (no nested `+`/`*`), so the cost
 * stays linear in the input even when it is hostile. Character classes never include `"` or `\`, so redacting
 * JSON (or JSON inside JSON) keeps it valid.
 */

export const REDACTED = "[REDACTED]"

type Rule = { re: RegExp; to: (m: string, ...g: (string | undefined)[]) => string }

const whole = () => REDACTED
/** Keep the first capture group (a label / scheme), redact the rest. */
const keepFirst = (_m: string, a?: string) => `${a}${REDACTED}`

/** Words that make a key look secret; the key may carry a short prefix (`my_api_key`, `GITHUB_TOKEN`). */
const KEY_WORDS =
  "(?:secret|token|passwd|password|(?<![A-Za-z])(?:pass|pwd)|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|auth[_-]?key|session[_-]?key|signing[_-]?key)"
const SECRET_KEY = `[A-Za-z0-9_.-]{0,40}?${KEY_WORDS}`
/** Unquoted keys start at a word boundary, and `.` and `-` are boundaries: the prefix needs only word characters
 *  (same matches, but a long `a.b.c…` run no longer retries a 40-char prefix at every character). */
const BARE_KEY = `[A-Za-z0-9_]{0,40}?${KEY_WORDS}`

/**
 * Unquoted values that are code, not a literal: a call (`getToken()`, `auth.read(path`) or a member
 * access (`process.env.TOKEN`, `this.token`). Bare identifiers stay redacted: in an env file that is
 * what a password looks like.
 */
const IDENT = "[A-Za-z_$][A-Za-z0-9_$]{0,80}"
const CODE_VALUE = new RegExp(`^${IDENT}(?:\\.${IDENT}){0,10}\\(|^${IDENT}(?:\\.${IDENT}){1,10}$`)

/** Values that are not secrets even under a secret-looking key (counts, flags, placeholders). */
const benign = (v: string) =>
  /^(?:\d{1,30}|true|false|null|none|undefined|redacted|\[REDACTED\]|x{3,}|\*{3,}|<[^>]{0,40}>|\$\{?[A-Za-z_][A-Za-z0-9_]{0,60}\}?)$/i.test(v)

/** The rules keyed on SECRET_KEY can only match where one of its words appears: skip them otherwise
 *  (they try a 40-char prefix at every word boundary, which adds up on long dotted runs). */
const KEY_WORD =
  /secret|token|passwd|password|pass|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth[_-]?key|session[_-]?key|signing[_-]?key/i
const keyed = new Set<Rule>()

const RULES: Rule[] = [
  // vendor tokens (most specific first)
  { re: /sk-ant-[A-Za-z0-9_-]{20,200}/g, to: whole },
  { re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,200}/g, to: whole },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,200}/g, to: whole },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,200}/g, to: whole },
  { re: /\bglpat-[A-Za-z0-9_-]{20,200}/g, to: whole },
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,200}/g, to: whole },
  { re: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{10,200}/g, to: whole },
  { re: /\bnpm_[A-Za-z0-9]{30,200}/g, to: whole },
  // Stripe secret / restricted keys and webhook signing secrets
  { re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,200}/g, to: whole },
  { re: /\bwhsec_[A-Za-z0-9]{20,200}/g, to: whole },
  { re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, to: whole },
  { re: /\bAIza[A-Za-z0-9_-]{35}/g, to: whole },
  // JSON web tokens: three base64url segments
  { re: /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,2000}/g, to: whole },
  // Authorization header values
  { re: /\b((?:Bearer|Basic|Token)\s{1,5})[A-Za-z0-9._~+/=-]{16,1000}/g, to: keepFirst },
  // user:password@host in URLs (keeps the user)
  { re: /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'\\]{1,100}:)[^\s/@"'\\]{1,200}@/gi, to: (_m, a) => `${a}${REDACTED}@` },
  // "key": "value" (JSON, possibly escaped inside another JSON string)
  {
    re: new RegExp(`((?:\\\\?["'])${SECRET_KEY}(?:\\\\?["'])\\s{0,5}:\\s{0,5}(?:\\\\?["']))([^"'\\\\\\r\\n]{6,500})`, "gi"),
    to: (m, a, v) => (benign(v!) ? m : `${a}${REDACTED}`),
  },
  // key=value / key: value (env files, shell, YAML, logs); a quoted value is redacted up to its closing quote
  {
    re: new RegExp(`(\\b${BARE_KEY}\\s{0,5}[=:]\\s{0,5})(?:"([^"\\\\\\r\\n]{6,500})"|'([^'\\\\\\r\\n]{6,500})'|([^\\s"'\\\\,;&<>]{6,500}))`, "gi"),
    to: (m, a, dq, sq, bare) => {
      const v = dq ?? sq ?? bare ?? ""
      if (benign(v) || (bare !== undefined && CODE_VALUE.test(bare))) return m
      return dq !== undefined ? `${a}"${REDACTED}"` : sq !== undefined ? `${a}'${REDACTED}'` : `${a}${REDACTED}`
    },
  },
]

for (const r of RULES) if (r.re.source.includes("(?:secret|token")) keyed.add(r)

// also PGP's "-----BEGIN PGP PRIVATE KEY BLOCK-----"
const PEM_BEGIN = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g
const PEM_END = /-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/y
const PEM_SPAN = 10_000

/** Private key blocks: `BEGIN … PRIVATE KEY` up to the matching END within 10k chars. Scans with indexOf so a
 *  flood of BEGIN lines without an END stays linear. */
function redactPem(text: string): { text: string; count: number } {
  if (!text.includes("PRIVATE KEY")) return { text, count: 0 }
  let out = ""
  let last = 0
  let count = 0
  let endAt = -2 // cached position of the next "-----END " at or after the cursor
  PEM_BEGIN.lastIndex = 0
  for (let m = PEM_BEGIN.exec(text); m; m = PEM_BEGIN.exec(text)) {
    const from = m.index + m[0].length
    let found = -1
    for (let i = from; ; ) {
      if (endAt < i) endAt = text.indexOf("-----END ", i)
      if (endAt < 0 || endAt - from > PEM_SPAN) break
      PEM_END.lastIndex = endAt
      const e = PEM_END.exec(text)
      if (e) {
        found = endAt + e[0].length
        break
      }
      i = endAt + 1
    }
    if (endAt < 0) break // no END anywhere further on: nothing else can match
    if (found < 0) continue
    out += `${text.slice(last, m.index)}${REDACTED}`
    last = found
    count++
    PEM_BEGIN.lastIndex = found
  }
  return count ? { text: out + text.slice(last), count } : { text, count: 0 }
}

/** Replace secrets in `text`; `count` = how many were found. */
export function redactSecrets(text: string): { text: string; count: number } {
  if (!text) return { text, count: 0 }
  const pem = redactPem(text)
  let out = pem.text
  let count = pem.count
  const words = KEY_WORD.test(out)
  for (const r of RULES) {
    if (!words && keyed.has(r)) continue
    out = out.replace(r.re, (m: string, ...g: unknown[]) => {
      // replace() passes the groups (undefined when they did not take part), then offset and input
      const next = r.to(m, ...(g.slice(0, -2) as (string | undefined)[]))
      if (next !== m) count++
      return next
    })
  }
  return { text: out, count }
}

/** Every string in a JSON-like value (object keys included) with secrets redacted; other values as they are. */
export function redactDeep<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return redactSecrets(v).text
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) out[redactSecrets(k).text] = walk(x)
      return out
    }
    return v
  }
  return walk(value) as T
}

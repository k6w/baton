/**
 * Provider errors: which ones are worth retrying (rate limits, overload, 5xx, dropped
 * connections), how long to wait (Retry-After, else exponential backoff with jitter), and which
 * mean the account is out of quota or credits. Retrying won't help with quota errors. They are
 * reported with "usage limit" in the message, so the daemon's quota handling recognizes them.
 */

interface ApiErrorLike {
  message?: string
  statusCode?: number
  responseHeaders?: Record<string, string>
  responseBody?: string
  isRetryable?: boolean
  cause?: unknown
  code?: string
}

const QUOTA =
  /insufficient[_ ]?quota|exceeded your (?:current )?quota|credit balance|out of credits|insufficient[_ ]?(?:credits?|balance|funds)|billing|payment required|usage[_ ]limit|plan limit|monthly limit|spend(?:ing)? limit/i
const NETWORK =
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|socket hang up|fetch failed|network|connection (?:reset|closed|error)|terminated|other side closed/i

function fields(e: unknown): ApiErrorLike {
  return e && typeof e === "object" ? (e as ApiErrorLike) : { message: typeof e === "string" ? e : undefined }
}

/** Status code of an AI SDK APICallError (or one it wraps). */
export function statusOf(e: unknown): number | undefined {
  for (let x = e, depth = 0; x && depth < 4; depth++) {
    const f = fields(x)
    if (typeof f.statusCode === "number") return f.statusCode
    x = f.cause
  }
  return undefined
}

function text(e: unknown): string {
  const parts: string[] = []
  for (let x = e, depth = 0; x && depth < 4; depth++) {
    const f = fields(x)
    if (f.message) parts.push(f.message)
    if (f.responseBody) parts.push(f.responseBody)
    if (f.code) parts.push(f.code)
    x = f.cause
  }
  return parts.join(" ")
}

/** The provider says the account is out of quota / credits (not a short rate limit). */
export function isQuotaError(e: unknown): boolean {
  const status = statusOf(e)
  if (status === 402) return true
  return QUOTA.test(text(e))
}

/** One-line message for a quota error; contains "usage limit" for the daemon. */
export function quotaMessage(e: unknown, provider: string): string {
  const detail = fields(e).message?.trim() || text(e).trim() || "out of quota"
  return `${provider} usage limit reached (out of quota or credits; retrying won't help until it resets or is topped up): ${detail}`
}

/** Is this transient: rate limit, overload, server error, timeout, dropped connection? */
export function isRetryable(e: unknown): boolean {
  if (isQuotaError(e)) return false
  const status = statusOf(e)
  if (status !== undefined) return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500
  if (fields(e).isRetryable === true) return true
  return NETWORK.test(text(e))
}

/** Delay the provider asked for (Retry-After / retry-after-ms / x-ratelimit-reset-*), in ms. */
export function retryAfterMs(e: unknown, now = Date.now()): number | undefined {
  const h = fields(e).responseHeaders
  if (!h) return undefined
  const get = (k: string) => Object.entries(h).find(([n]) => n.toLowerCase() === k)?.[1]
  const ms = Number(get("retry-after-ms"))
  if (Number.isFinite(ms) && ms >= 0) return ms
  const ra = get("retry-after")
  if (ra !== undefined) {
    const secs = Number(ra)
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000)
    const at = Date.parse(ra)
    if (Number.isFinite(at)) return Math.max(0, at - now)
  }
  return undefined
}

export interface RetryPolicy {
  /** Retries after the first attempt. */
  maxRetries: number
  /** First backoff step (doubles each retry). */
  baseMs: number
  /** Longest single wait. */
  maxDelayMs: number
}

export const DEFAULT_RETRY: RetryPolicy = { maxRetries: 4, baseMs: 1000, maxDelayMs: 60_000 }

/** How long to wait before retry number `attempt` (0-based), or undefined when not to retry. */
export function retryDelay(e: unknown, attempt: number, p: RetryPolicy = DEFAULT_RETRY, random = Math.random): number | undefined {
  if (attempt >= p.maxRetries || !isRetryable(e)) return undefined
  const asked = retryAfterMs(e)
  if (asked !== undefined) return Math.min(asked, p.maxDelayMs)
  const base = p.baseMs * 2 ** attempt
  return Math.min(p.maxDelayMs, Math.round(base * (0.75 + random() * 0.5)))
}

/** Sleep that ends early (resolves false) when the signal aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve(true)
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      resolve(false)
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

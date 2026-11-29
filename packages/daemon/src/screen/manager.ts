/**
 * Per-agent screen state: at most one headless browser page and one off-screen terminal per agent,
 * closed when the agent exits or sleeps (and when the run closes).
 */
import { BrowserPage, type BrowserSandbox } from "./browser.ts"
import { within } from "./cdp.ts"
import type { TermSession } from "./term.ts"

/** The most an agent's exit (or the run's close) waits for its screens; each close is bounded well below it anyway. */
const CLOSE_LIMIT_MS = 15_000

export interface AgentScreens {
  browser?: BrowserPage
  term?: TermSession
}

export class ScreenManager {
  private byAgent = new Map<string, AgentScreens>()

  get(agentId: string): AgentScreens {
    let s = this.byAgent.get(agentId)
    if (!s) {
      s = {}
      this.byAgent.set(agentId, s)
    }
    return s
  }

  /** The agent's page (created, not yet started, when it has none). */
  browser(agentId: string, sb: BrowserSandbox): BrowserPage {
    const s = this.get(agentId)
    s.browser ??= new BrowserPage(sb)
    return s.browser
  }

  /** How many browsers / terminals are open (for tests and status). */
  counts(): { browsers: number; terms: number } {
    let browsers = 0
    let terms = 0
    for (const s of this.byAgent.values()) {
      if (s.browser?.open) browsers++
      if (s.term?.running) terms++
    }
    return { browsers, terms }
  }

  async closeBrowser(agentId: string): Promise<boolean> {
    const s = this.byAgent.get(agentId)
    const b = s?.browser
    if (!s || !b) return false
    s.browser = undefined
    const was = b.open
    await b.close().catch(() => {})
    return was
  }

  async closeTerm(agentId: string): Promise<boolean> {
    const s = this.byAgent.get(agentId)
    const t = s?.term
    if (!s || !t) return false
    s.term = undefined
    await t.close().catch(() => {})
    return true
  }

  /** Close everything the agent had open (exit, sleep). */
  async closeAgent(agentId: string): Promise<void> {
    if (!this.byAgent.has(agentId)) return
    await within(Promise.all([this.closeBrowser(agentId), this.closeTerm(agentId)]), CLOSE_LIMIT_MS)
    this.byAgent.delete(agentId)
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.byAgent.keys()].map((id) => this.closeAgent(id)))
  }
}

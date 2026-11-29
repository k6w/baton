import { describe, expect, test } from "bun:test"
import type { PendingApproval, PendingQuestion } from "@batonsh/protocol"
import { ACT_TTL_MS, approvalConfirmHtml, checkLink, mintLink, questionConfirmHtml, signLink, UsedLinks } from "./remote-act.ts"
import { clipText, LIMITS, type NotifyPayload, notifyText, ntfyButtons } from "./remote-notify.ts"

const secret = "s3cret"
const parse = (u: string) => {
  const url = new URL(u)
  const [, kind, agentId, requestId, choice] = url.pathname.split("/")
  return {
    kind: kind as "act" | "ans",
    agentId: agentId ?? "",
    requestId: requestId ?? "",
    choice: choice ?? "",
    exp: url.searchParams.get("exp"),
    sig: url.searchParams.get("sig"),
  }
}

describe("signed answer links", () => {
  const now = 1_700_000_000_000
  const link = parse(mintLink("https://h", secret, "act", "a1", "rq1", "allow", now))
  const check = (o: Partial<typeof link>, at = now) => {
    const l = { ...link, ...o }
    return checkLink(secret, l.kind, l.agentId, l.requestId, l.choice, l.exp, l.sig, at)
  }

  test("valid for 15 minutes, then expired", () => {
    expect(check({})).toBe("ok")
    expect(check({}, now + ACT_TTL_MS - 1)).toBe("ok")
    expect(check({}, now + ACT_TTL_MS + 1)).toBe("expired")
  })

  test("bound to the request, agent, answer, kind and expiry", () => {
    expect(check({ requestId: "rq2" })).toBe("bad")
    expect(check({ agentId: "a2" })).toBe("bad")
    expect(check({ choice: "deny" })).toBe("bad")
    expect(check({ kind: "ans" })).toBe("bad")
    // stretching the expiry breaks the signature
    expect(check({ exp: String(Number(link.exp) + 3_600_000) })).toBe("bad")
    expect(check({ exp: null })).toBe("bad")
    expect(check({ sig: "x" })).toBe("bad")
    // a correctly signed link can't claim to live longer than the TTL
    const far = now + 10 * ACT_TTL_MS
    expect(checkLink(secret, "act", "a1", "rq1", "allow", String(far), signLink(secret, "act", "a1", "rq1", "allow", far), now)).toBe("bad")
  })

  test("single use per request", () => {
    let t = now
    const used = new UsedLinks(() => t)
    expect(used.take("rq1")).toBe(true)
    expect(used.take("rq1")).toBe(false)
    expect(used.take("rq2")).toBe(true)
    t += 2 * ACT_TTL_MS
    expect(used.take("rq1")).toBe(true)
  })
})

describe("confirm pages", () => {
  const approval: PendingApproval = {
    agentId: "a1",
    requestId: "rq1",
    title: "Bash(make deploy (+2 lines))",
    kind: "execute",
    detail: "Deploys the site",
    command: ["make build", "make deploy <prod>", `export KEY=${["sk-ant-", "api03-", "Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe"].join("")}`].join("\n"),
    cwd: "/work/site",
    options: [],
    ts: 0,
  }

  test("approval: agent, reason, full command, cwd, escaped and redacted", () => {
    const html = approvalConfirmHtml(approval, { agent: "claude-3", project: "site", decision: "allow", exp: 10 * 60_000, now: 0 })
    expect(html).toContain("claude-3")
    expect(html).toContain("Deploys the site")
    expect(html).toContain("make build\nmake deploy &lt;prod&gt;")
    expect(html).toContain("3 lines")
    expect(html).toContain("/work/site")
    expect(html).toContain(">Allow</button>")
    expect(html).toContain("10 minutes")
    expect(html).not.toContain("Zx9Yw8Vu7")
  })

  test("question: every option, the chosen one marked, and a way to the web view", () => {
    const q: PendingQuestion = {
      agentId: "a1",
      requestId: "rq9",
      questions: [
        {
          question: "Which DB?",
          header: "DB",
          multiSelect: false,
          options: [
            { label: "Postgres", description: "safe" },
            { label: "<SQLite>", description: "" },
          ],
        },
      ],
      ts: 0,
    }
    const html = questionConfirmHtml(q, 1, { agent: "lead", project: "p", exp: 60_000, now: 0 })
    expect(html).toContain("Which DB?")
    expect(html).toContain("Postgres")
    expect(html).toContain('<li class="on">&lt;SQLite&gt;')
    expect(html).toContain("Answer: &lt;SQLite&gt;")
    expect(html).toContain("/#/inbox/rq9")
  })
})

describe("notification payloads", () => {
  test("clipText keeps whole lines and says how many were left out", () => {
    const cmd = Array.from({ length: 40 }, (_, i) => `echo ${i}`).join("\n")
    const c = clipText(cmd, LIMITS.ntfy)
    expect(c.split("\n").length).toBe(LIMITS.ntfy.lines + 1)
    expect(c.endsWith("…+15 lines")).toBe(true)
    expect(clipText("a\nb", LIMITS.ntfy)).toBe("a\nb")
    // one very long line is cut, not dropped
    const long = clipText("x".repeat(10_000), LIMITS.ntfy)
    expect(long.length).toBeLessThanOrEqual(LIMITS.ntfy.chars)
    expect(long.endsWith("…")).toBe(true)
    expect(clipText(`short\n${"y".repeat(5000)}\nz`, LIMITS.ntfy)).toContain("…+1 line")
  })

  const approval: NotifyPayload = {
    kind: "approval",
    title: "Baton — approval needed",
    body: "w: Bash(rm -rf build (+1 line))",
    project: "p",
    command: "rm -rf build\nmake",
    cwd: "/work",
    actions: { review: "https://h/act/a/r/allow?exp=1&sig=s", deny: "https://h/act/a/r/deny?exp=1&sig=s", open: "https://h/#/inbox/r" },
    open: "https://h/#/inbox/r",
  }

  test("approvals carry the full command and cwd per provider", () => {
    expect(notifyText(approval, "ntfy")).toContain("rm -rf build\nmake")
    expect(notifyText(approval, "ntfy")).toContain("in /work")
    expect(notifyText(approval, "slack")).toContain("```rm -rf build\nmake```")
  })

  test("a command gets Review (opens the confirm page), never a POSTing Allow", () => {
    const b = ntfyButtons(approval) ?? ""
    expect(b).toContain("view, Review, https://h/act/a/r/allow")
    expect(b).toContain("http, Deny, https://h/act/a/r/deny?exp=1&sig=s, method=POST")
    expect(b).not.toContain("http, Allow")
    expect(b.split(";").length).toBe(3)
    const plain = ntfyButtons({ ...approval, actions: { allow: "https://h/a", deny: "https://h/d" } }) ?? ""
    expect(plain).toContain("http, Allow, https://h/a, method=POST")
  })

  const question = (n: number, multiSelect = false): NotifyPayload => ({
    kind: "question",
    title: "Baton — question for you",
    body: "lead: Which DB?",
    project: "p",
    open: "https://h/#/inbox/q",
    question: {
      text: "Which DB?",
      multiSelect,
      more: 0,
      options: Array.from({ length: n }, (_, i) => ({ label: `Opt, ${i}`, description: `d${i}`, ...(multiSelect ? {} : { url: `https://h/ans/a/q/${i}` }) })),
    },
  })

  test("question options become buttons (up to 3), Open fills a free slot", () => {
    const two = ntfyButtons(question(2)) ?? ""
    expect(two).toBe(
      "http, Opt 0, https://h/ans/a/q/0, method=POST, clear=true; http, Opt 1, https://h/ans/a/q/1, method=POST, clear=true; view, Open, https://h/#/inbox/q",
    )
    const three = ntfyButtons(question(3)) ?? ""
    expect(three.split(";").length).toBe(3)
    expect(three).not.toContain("Open")
    const five = ntfyButtons(question(5)) ?? ""
    expect(five.split(";").length).toBe(3)
    expect(five).toContain("view, Open")
    expect(ntfyButtons(question(3, true))).toBe("view, Open, https://h/#/inbox/q")
    expect(notifyText(question(2), "ntfy")).toContain("1. Opt, 0 — d0\n2. Opt, 1 — d1")
    expect(notifyText(question(2, true), "ntfy")).toContain("pick several")
  })
})

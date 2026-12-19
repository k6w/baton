import { describe, expect, test } from "bun:test"
import { MASK, maskForDisplay } from "./mask.ts"
import { REDACTED } from "./redact.ts"

const ctx = { home: "/Users/alice", user: "alice", host: "Alices-MacBook-Pro.local" }
const m = (s: string) => maskForDisplay(s, ctx)

describe("maskForDisplay", () => {
  test("secrets: tokens, KEY=value passwords, URL credentials", () => {
    expect(m("ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345")).not.toContain("abcdefghij")
    expect(m("DB_PASSWORD=hunter2hunter2")).toBe(`DB_PASSWORD=${REDACTED}`)
    expect(m("postgres://admin:s3cretpw@db.internal:5432/app")).toBe(`postgres://admin:${REDACTED}@db.internal:5432/app`)
    expect(m("token: ghp_abcdefghijklmnopqrstuvwxyz0123456789")).not.toContain("ghp_")
  })

  test("emails", () => {
    expect(m("mail alice.smith+tag@example.co.uk now")).toBe(`mail ${MASK}@${MASK} now`)
    expect(m("<bob@corp.example.com>")).toBe(`<${MASK}@${MASK}>`)
    // not emails: git remotes, npm versions, decorators
    expect(m("git@github.com:k6w/baton.git")).toBe("git@github.com:k6w/baton.git")
    expect(m("react@18.2.0 and @types/node@20.1.0")).toBe("react@18.2.0 and @types/node@20.1.0")
    expect(m("@Component({ selector })")).toBe("@Component({ selector })")
  })

  test("IPv4 and IPv6 addresses", () => {
    expect(m("ssh 192.168.1.20 -p 22")).toBe(`ssh ${MASK} -p 22`)
    expect(m("http://10.0.0.7:7777/#t")).toBe(`http://${MASK}:7777/#t`)
    expect(m("addr fe80::1ff:fe23:4567:890a%en0")).toContain(MASK)
    expect(m("2001:db8:85a3:0:0:8a2e:370:7334")).toBe(MASK)
    expect(m("[2001:db8::1]:8080")).toBe(`[${MASK}]:8080`)
    // loopback and unspecified stay: they say nothing about you
    expect(m("listening on 127.0.0.1:3000 and 0.0.0.0")).toBe("listening on 127.0.0.1:3000 and 0.0.0.0")
  })

  test("false positives: versions, times, code and numbers stay", () => {
    for (const s of [
      "baton 0.5.3",
      "v1.2.3.4",
      "node-1.2.3.4",
      "pkg@1.2.3.4",
      "1.2.3.4.5",
      "version 0.5.3.1-beta",
      "at 12:30:45.123",
      "2024-01-15T10:30:00Z",
      "std::vector<int> a; foo::bar()",
      "a:b:c:d",
      "dead:beef",
      "line 1234 of 5678",
      "lines 10-20, 30-45",
      "999.999.999.999",
      "sha 3f2a9c1 and 1.5 MB",
      "ratio 16:9 at 1920x1080",
      "issue #1234",
      "1,234,567 tokens",
      "cost $12.34",
    ])
      expect(m(s)).toBe(s)
  })

  test("phone numbers", () => {
    expect(m("call +1 415 555 0132")).toBe(`call ${MASK}`)
    expect(m("(415) 555-0132")).toBe(MASK)
    expect(m("415-555-0132.")).toBe(`${MASK}.`)
    expect(m("+44 20 7946 0958")).toBe(MASK)
    expect(m("+49-30-1234567")).toBe(MASK)
  })

  test("home directory, username and hostname", () => {
    expect(m("/Users/alice/code/app/src/x.ts")).toBe("~/code/app/src/x.ts")
    expect(m("cd /home/alice/app")).toBe(`cd /home/${MASK}/app`)
    expect(m("C:\\Users\\alice\\app")).toBe(`C:\\Users\\${MASK}\\app`)
    // the username alone, outside a path, is a word like any other
    expect(m("alice wrote this")).toBe("alice wrote this")
    expect(m("alice@Alices-MacBook-Pro ~ %")).toBe(`alice@${MASK} ~ %`)
    expect(m("host Alices-MacBook-Pro.local up")).toBe(`host ${MASK} up`)
  })

  test("home: the whole folder only (no prefix matches inside a longer name or path)", () => {
    const al = (x: string) => maskForDisplay(x, { home: "/Users/al", user: "al", host: "" })
    expect(al("/Users/al/y")).toBe("~/y")
    expect(al("cd /Users/al")).toBe("cd ~")
    expect(al('"/Users/al"')).toBe('"~"')
    expect(al("/Users/alex/y")).toBe("/Users/alex/y")
    expect(al("path/Users/al")).toBe("path/Users/al".replace("/Users/al", `/Users/${MASK}`))
    expect(al("/Users/al.bak")).toBe("/Users/al.bak")
    // end of a sentence, and URLs
    expect(al("Home is /Users/al.")).toBe("Home is ~.")
    expect(al("open file:///Users/al/x")).toBe("open file://~/x")
    expect(al("C:/Users/al/y")).toBe("C:~/y")
    const bob = (x: string) => maskForDisplay(x, { home: "/home/bob", user: "bob", host: "" })
    expect(bob("/home/bobby/x and /home/bob/x")).toBe("/home/bobby/x and ~/x")
  })

  test("hostname: short or everyday names stay; real ones are masked", () => {
    expect(maskForDisplay("dev server is up", { host: "dev" })).toBe("dev server is up")
    expect(maskForDisplay("the server is up", { host: "server" })).toBe("the server is up")
    expect(maskForDisplay("on localhost:3000", { host: "localhost" })).toBe("on localhost:3000")
    expect(maskForDisplay("ssh jdoe-x1.lan", { host: "jdoe-x1.lan" })).toBe(`ssh ${MASK}`)
  })

  test("phone: phone-shaped only, never space-separated numbers", () => {
    for (const s of ["tokens 1024 2048 4096", "415 555 0132", "sizes 1280 720 1080 1920", "12 345 6789"]) expect(m(s)).toBe(s)
    expect(m("+1 415 555 0132")).toBe(MASK)
    expect(m("415.555.0132")).toBe(MASK)
  })

  test("Stripe secret, restricted and webhook keys", () => {
    for (const k of ["sk_live_51HxAbCdEfGhIjKlMnOp", "rk_test_51HxAbCdEfGhIjKlMnOpQr", "whsec_AbCdEfGhIjKlMnOpQrStUv"])
      expect(m(`key ${k} end`)).toBe(`key ${REDACTED} end`)
    // publishable keys are meant to be public
    expect(m("pk_live_51HxAbCdEfGhIjKlMnOp")).toBe("pk_live_51HxAbCdEfGhIjKlMnOp")
  })

  test("idempotent, and plain text is returned as is", () => {
    const s = "a@b.io at 192.168.0.1, /Users/alice/x, +1 415 555 0132, PASSWORD=abcdefgh1"
    const once = m(s)
    expect(m(once)).toBe(once)
    expect(m("")).toBe("")
    expect(m("nothing to see here")).toBe("nothing to see here")
  })

  test("adversarial 100k inputs finish fast", () => {
    const inputs = [
      "a".repeat(100_000),
      "a@".repeat(50_000),
      `${"a".repeat(60)}@`.repeat(1_600),
      `x@${"a.".repeat(50_000)}`,
      "1.".repeat(50_000),
      "255.255.255.".repeat(8_000),
      "a:".repeat(50_000),
      "abcd:".repeat(20_000),
      "abcd::".repeat(15_000),
      "1 ".repeat(50_000),
      "+1 415 ".repeat(14_000),
      "(415) ".repeat(16_000),
      "/Users/alice".repeat(8_000),
      "sk-".repeat(33_000),
    ]
    for (const s of inputs) {
      const t0 = performance.now()
      m(s)
      expect(performance.now() - t0).toBeLessThan(250)
    }
  })
})

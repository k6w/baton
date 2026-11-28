import { describe, expect, test } from "bun:test"
import { REDACTED, redactSecrets } from "./index.ts"

const r = (s: string) => redactSecrets(s).text
const a20 = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"

describe("redactSecrets", () => {
  test("vendor tokens", () => {
    const cases = [
      `sk-ant-api03-${a20}`,
      `sk-proj-${a20}`,
      `sk-${a20}`,
      `ghp_${a20}`,
      `gho_${a20}`,
      `github_pat_11ABC_${a20}`,
      `glpat-${a20}`,
      "xoxb-1234567890-abcdefghij",
      "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXX",
      `npm_${a20}${a20}`,
      "AKIAIOSFODNN7EXAMPLE",
      "AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ]
    for (const c of cases) {
      const out = redactSecrets(`token is ${c} ok`)
      expect(out.text).toBe(`token is ${REDACTED} ok`)
      expect(out.count).toBe(1)
    }
  })

  test("private keys, auth headers, URL credentials", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----"
    expect(r(`key:\n${pem}\nafter`)).toBe(`key:\n${REDACTED}\nafter`)
    expect(r("-----BEGIN OPENSSH PRIVATE KEY-----\\nb3BlbnNzaA\\n-----END OPENSSH PRIVATE KEY-----")).toBe(REDACTED)
    // a public certificate is not a secret
    const cert = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----"
    expect(r(cert)).toBe(cert)
    expect(r(`Authorization: Bearer ${a20}xyz`)).toBe(`Authorization: Bearer ${REDACTED}`)
    expect(r("curl -H 'Authorization: Basic dXNlcjpwYXNzd29yZDEyMw=='")).toBe(`curl -H 'Authorization: Basic ${REDACTED}'`)
    expect(r("git clone https://bob:hunter2pass@github.com/x/y")).toBe(`git clone https://bob:${REDACTED}@github.com/x/y`)
    expect(r("postgres://app:s3cr3t@db:5432/x")).toBe(`postgres://app:${REDACTED}@db:5432/x`)
  })

  test("secret-looking key=value and JSON pairs; harmless values stay", () => {
    expect(r("export OPENAI_API_KEY=abcdef123456")).toBe(`export OPENAI_API_KEY=${REDACTED}`)
    expect(r("password: 'correct horse battery'")).toBe(`password: '${REDACTED}'`)
    expect(r('DB_PASSWORD="two words"')).toBe(`DB_PASSWORD="${REDACTED}"`)
    expect(r('{"client_secret": "abc 123 def 456", "name": "x"}')).toBe(`{"client_secret": "${REDACTED}", "name": "x"}`)
    // JSON inside a JSON string stays valid
    const nested = JSON.stringify({ text: JSON.stringify({ api_key: "zzzzzzzzzz" }) })
    const out = r(nested)
    expect(out).not.toContain("zzzzzzzzzz")
    expect(JSON.parse(JSON.parse(out).text).api_key).toBe(REDACTED)
    for (const ok of ["max_tokens=4096", "input_tokens: 123456", "token=true", `password=$${"{"}PASSWORD}`, "the token was rotated"]) expect(r(ok)).toBe(ok)
    expect(redactSecrets("nothing to see").count).toBe(0)
  })

  test("adversarial 100k inputs finish fast", () => {
    const inputs = [
      "a".repeat(100_000),
      "sk-".repeat(33_000),
      "-----BEGIN RSA PRIVATE KEY-----\n".repeat(3_000),
      `-----END RSA PRIVATE KEY-----${"-----BEGIN RSA PRIVATE KEY-----x".repeat(3_000)}`,
      "eyJ".repeat(33_000),
      `eyJ${"a".repeat(50_000)}.eyJ${"a".repeat(50_000)}`,
      "password=".repeat(11_000),
      `"api_key":"${"x".repeat(100_000)}`,
      `https://${"a".repeat(50_000)}:${"b".repeat(50_000)}`,
      "https://a:".repeat(10_000),
      "Bearer ".repeat(14_000),
      `${"x_".repeat(50_000)}token=`,
    ]
    for (const s of inputs) {
      const t0 = performance.now()
      redactSecrets(s)
      expect(performance.now() - t0).toBeLessThan(250)
    }
  })
})

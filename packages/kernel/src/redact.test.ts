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
      ["AI", "za", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"].join(""),
      ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join("."),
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
    const bearer = ["Bear", "er"].join("")
    expect(r(`Authorization: ${bearer} ${a20}xyz`)).toBe(`Authorization: ${bearer} ${REDACTED}`)
    const basic = Buffer.from(["us", "er:pass", "word123"].join("")).toString("base64")
    expect(r(`curl -H 'Authorization: Basic ${basic}'`)).toBe(`curl -H 'Authorization: Basic ${REDACTED}'`)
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

  test("PGP private key blocks", () => {
    const pgp = "-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBF0abc\n=Xyz1\n-----END PGP PRIVATE KEY BLOCK-----"
    expect(r(`key:\n${pgp}\nafter`)).toBe(`key:\n${REDACTED}\nafter`)
    // the public half is not a secret
    const pub = "-----BEGIN PGP PUBLIC KEY BLOCK-----\nmQINBF0abc\n-----END PGP PUBLIC KEY BLOCK-----"
    expect(r(pub)).toBe(pub)
  })

  test("pass / pwd / passwd keys", () => {
    expect(r("DB_PASS=hunter22x")).toBe(`DB_PASS=${REDACTED}`)
    expect(r("pass: s3cretvalue")).toBe(`pass: ${REDACTED}`)
    expect(r("PWD=hunter22x")).toBe(`PWD=${REDACTED}`)
    expect(r("mysql_pwd='abc def ghi'")).toBe(`mysql_pwd='${REDACTED}'`)
    expect(r("passwd=hunter22x")).toBe(`passwd=${REDACTED}`)
    expect(r('{"pass": "hunter22x"}')).toBe(`{"pass": "${REDACTED}"}`)
    // words that merely contain "pass" are not keys
    for (const ok of ["bypass=enabled_all", "compass: northbound", "passenger=somebody"]) expect(r(ok)).toBe(ok)
  })

  test("code (calls, member access) under a secret-looking key is not redacted; literals are", () => {
    for (const ok of [
      "const token = getToken()",
      "token = getToken(opts, 1)",
      "password: readPassword(path)",
      "apiKey = process.env.API_KEY",
      "secret = this.config.secret",
      "token = new TokenStore()",
    ])
      expect(r(ok)).toBe(ok)
    expect(r('token = "abc123def456"')).toBe(`token = "${REDACTED}"`)
    expect(r("token = abc123def456")).toBe(`token = ${REDACTED}`)
    expect(r("PASSWORD=hunter22x")).toBe(`PASSWORD=${REDACTED}`)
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
      // dotted and dashed runs: a word boundary at every character
      `token ${"a.".repeat(50_000)}`,
      `password ${"a-".repeat(50_000)}`,
      `secret ${"255.255.255.".repeat(8_000)}`,
    ]
    for (const s of inputs) {
      const t0 = performance.now()
      redactSecrets(s)
      expect(performance.now() - t0).toBeLessThan(250)
    }
  })
})

/** The Mac recorder. On a Mac it really runs (CI: a machine without a person, and often without a microphone). */
import { expect, test } from "bun:test"
import { code, macRecorderCommand, streamFormat } from "./mac.ts"

test("the format is 16 kHz mono 16-bit", () => {
  const v = new DataView(streamFormat().buffer)
  expect(v.getFloat64(0, true)).toBe(16_000)
  expect([v.getUint32(8, true), v.getUint32(12, true)]).toEqual([0x6c70636d, 12])
  expect([16, 20, 24, 28, 32].map((at) => v.getUint32(at, true))).toEqual([2, 1, 2, 1, 16])
  expect(code("uid ")).toBe(0x75696420)
})

test.if(process.platform === "darwin")(
  "on a Mac: microphones are listed, and recording gives samples or says why not",
  async () => {
    const list = Bun.spawn(macRecorderCommand(["--list"]), { stdout: "pipe", stderr: "pipe" })
    const [names, trouble] = await Promise.all([new Response(list.stdout).text(), new Response(list.stderr).text()])
    expect([await list.exited, trouble]).toEqual([0, ""])
    const p = Bun.spawn(macRecorderCommand(), { stdout: "pipe", stderr: "pipe" })
    let bytes = 0
    const reading = (async () => {
      for await (const c of p.stdout) {
        bytes += c.length
        if (bytes >= 16_000) break
      }
    })()
    const said = new Response(p.stderr).text()
    await Promise.race([reading, p.exited, Bun.sleep(8000)])
    p.kill("SIGINT")
    await p.exited
    const words = await said
    console.log(`microphones: ${names.trim().split("\n").join(", ") || "none"}; ${bytes} bytes; said: ${words.trim() || "nothing"}`)
    if (names.trim()) expect(bytes).toBeGreaterThanOrEqual(16_000)
    else expect(words).toBe("no microphone found\n")
  },
  30_000,
)

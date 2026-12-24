/**
 * A headless page to photograph, for the README and site media. As a command it saves the named
 * stills of a page built by `render.ts`, two pixels per CSS pixel:
 *
 *   bun scripts/media/shoot.ts <frames.html> <out-dir> [frame-name=file.png …]
 *   bun scripts/media/shoot.ts <frames.html> <out-dir> --all     every frame on a transparent background, the empty
 *                                                               window, and frames.txt for ffmpeg's concat demuxer
 *
 * `--clear` as the last argument photographs the window alone, on a transparent background.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { findBrowser, launchBrowser } from "../../packages/daemon/src/screen/cdp.ts"

export type Clip = { x: number; y: number; width: number; height: number }

export async function openPage(url: string, width: number, height: number, scale = 1, mobile = false, args: string[] = []) {
  const exe = findBrowser()
  if (!exe) throw new Error("no Chromium-family browser found: set BATON_BROWSER")
  const browser = await launchBrowser(exe, { args })
  const { cdp } = browser
  const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true })
  const send = <T>(method: string, params: Record<string, unknown> = {}) => cdp.send<T>(method, params, sessionId, 60_000)
  await send("Page.enable")
  // as in a browser where nobody has been asked yet; a headless one says "denied"
  await send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(Notification, 'permission', { get: () => 'default' })" })
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile })
  const loaded = cdp.once("Page.loadEventFired", sessionId, 30_000)
  await send("Page.navigate", { url })
  await loaded
  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  /** Wait until `expression` is truthy. */
  const until = async (expression: string, ms = 15_000) => {
    const end = Date.now() + ms
    while (!(await evaluate(`!!(${expression})`))) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${expression}`)
      await Bun.sleep(50)
    }
  }
  const shot = async (opts: { clip?: Clip; jpeg?: number } = {}) => {
    const r = await send<{ data: string }>("Page.captureScreenshot", {
      ...(opts.jpeg ? { format: "jpeg", quality: opts.jpeg } : { format: "png" }),
      ...(opts.clip ? { clip: { ...opts.clip, scale: 1 } } : {}),
    })
    return Buffer.from(r.data, "base64")
  }
  /** Leave out the page's background (and render.ts's photo). */
  const clear = async () => {
    await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } })
    await evaluate("document.body?.classList.add('clear')")
  }
  return { evaluate, until, shot, clear, close: () => browser.close() }
}

/** Paint frame `i` and give the window's box. */
const box = (i: number) => `(show(${i}), (({ x, y, width, height }) => ({ x, y, width, height }))(document.getElementById("stage").getBoundingClientRect()))`

if (import.meta.main) {
  const clear = process.argv.at(-1) === "--clear"
  const [page, outDir, ...pairs] = process.argv.slice(2, clear ? -1 : undefined)
  if (!page || !outDir) {
    console.error("usage: bun scripts/media/shoot.ts <frames.html> <out-dir> [frame-name=file.png …]")
    process.exit(2)
  }
  mkdirSync(outDir, { recursive: true })
  const p = await openPage(pathToFileURL(resolve(page)).href, 1600, 1200, 2)
  try {
    await p.until("document.body.dataset.ready")
    if (clear) await p.clear()
    const named = await p.evaluate<{ i: number; name?: string }[]>("window.frames.filter((f) => f.name)")
    if (pairs[0] === "--all") {
      // the window is the same in every frame, so it is photographed once, empty; the frames go over it
      const empty = await p.evaluate<Clip>(`(document.getElementById("term").style.visibility = "hidden", ${box(0)})`)
      writeFileSync(join(outDir, "window.png"), await p.shot({ clip: empty }))
      const all = await p.evaluate<{ i: number; t: number; name?: string }[]>("window.frames.filter((f) => !f.name)")
      const file = (k: number) => `f-${String(k).padStart(4, "0")}.png`
      const PAGES = 4
      await Promise.all(
        Array.from({ length: PAGES }, async (_, n) => {
          const q = await openPage(pathToFileURL(resolve(page)).href, 1600, 1200, 2)
          await q.until("document.body.dataset.ready")
          await q.clear()
          for (let k = n; k < all.length; k += PAGES) {
            const clip = await q.evaluate<Clip>(box((all[k] as { i: number }).i))
            writeFileSync(join(outDir, file(k)), await q.shot({ clip }))
          }
          await q.close()
        }),
      )
      const list = all.flatMap((f, k) => [`file '${file(k)}'`, `duration ${(((all[k + 1]?.t ?? f.t + 2000) - f.t) / 1000).toFixed(3)}`])
      list.push(list.at(-2) as string)
      writeFileSync(join(outDir, "frames.txt"), `${list.join("\n")}\n`)
      console.log(`${all.length} frames → ${outDir}`)
    }
    const want =
      pairs[0] === "--all"
        ? []
        : pairs.length
          ? pairs.map((s) => s.split("=") as [string, string])
          : named.map((f) => [f.name, `${f.name}.png`] as [string, string])
    for (const [name, file] of want) {
      const f = named.find((n) => n.name === name)
      if (!f) throw new Error(`no frame named ${name}`)
      const clip = await p.evaluate<Clip>(box(f.i))
      writeFileSync(join(outDir, file), await p.shot({ clip }))
      console.log(`${name} → ${join(outDir, file)}`)
    }
  } finally {
    await p.close()
  }
}

/**
 * Renders the launch film (docs/assets/media/launch.mp4). The film itself is `scene.ts`, a canvas that
 * can draw any moment of itself; this serves it to a few headless browsers, photographs every frame and
 * encodes them.
 *
 *   bun scripts/media/film/render.ts <media-dir> --stills 1.5,8     a few moments as PNG
 *   bun scripts/media/film/render.ts <media-dir>                    every frame → <media-dir>/out/picture.mp4
 *
 * <media-dir> holds what `capture.tsx` and `shoot.ts` made: `video-clear/` (shoot --all --clear of the
 * recording), `glass/` (the stills, --clear) and `web/` (the web view).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { openPage } from "../shoot.ts"
import { FPS, LENGTH, RECORDING } from "./timing.ts"

const [media, ...flags] = process.argv.slice(2)
if (!media) {
  console.error("usage: bun scripts/media/film/render.ts <media-dir> [--stills 1.5,8]")
  process.exit(2)
}
const outDir = join(media, "out")
mkdirSync(outDir, { recursive: true })
const assets = resolve(join(import.meta.dir, "..", "..", "..", "docs", "assets"))

/** The recording's frame on screen at a given second. */
const list = [...readFileSync(join(media, "video-clear", "frames.txt"), "utf8").matchAll(/file '(.+)'\nduration (.+)/g)]
const frameAt = (seconds: number) => {
  let t = 0
  for (const [, file, d] of list) {
    t += Number(d)
    if (t > seconds) return file as string
  }
  throw new Error(`the recording is shorter than ${seconds} s`)
}

const built = await Bun.build({ entrypoints: [join(import.meta.dir, "scene.ts")], target: "browser" })
if (!built.success) throw new AggregateError(built.logs, "could not build the scene")
const script = await (built.outputs[0] as Blob).text()
const page = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Plex; src: url(/assets/fonts/plex-sans.woff2) format("woff2"); font-weight: 100 700; }
@font-face { font-family: Mono; src: url(/assets/fonts/jetbrains-mono.woff2) format("woff2"); font-weight: 100 800; }
@font-face { font-family: Sym; src: url(/assets/fonts/jetbrains-mono-symbols.woff2) format("woff2"); }
html, body { margin: 0; overflow: hidden; } canvas { display: block; }</style>
<canvas id="film" width="1920" height="1080"></canvas>
<script>window.RECORDED = ${JSON.stringify(RECORDING.map(([, s]) => frameAt(s)))}</script>
<script type="module" src="/scene.js"></script>`
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname)
    if (path === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } })
    if (path === "/scene.js") return new Response(script, { headers: { "content-type": "text/javascript" } })
    if (path.includes("..")) return new Response("no", { status: 400 })
    const m = /^\/(assets|video|glass|web)\/(.+)$/.exec(path)
    return m
      ? new Response(
          Bun.file(m[1] === "assets" ? join(assets, m[2] as string) : join(media, m[1] === "video" ? "video-clear" : (m[1] as string), m[2] as string)),
        )
      : new Response("no", { status: 404 })
  },
})

const start = async () => {
  const gpu = process.platform === "win32" ? ["--use-angle=d3d11", "--force_high_performance_gpu"] : []
  const pg = await openPage(server.url.href, 1920, 1080, 1, false, ["--ignore-gpu-blocklist", "--enable-gpu", ...gpu])
  await pg.until("window.ready || window.failed", 60_000)
  const failed = await pg.evaluate<string | undefined>("window.failed")
  if (failed) throw new Error(failed)
  return pg
}
const stills = flags.includes("--stills") ? (flags[flags.indexOf("--stills") + 1] ?? "").split(",").map(Number) : undefined
if (stills) {
  const pg = await start()
  console.log(await pg.evaluate("window.ready"))
  const t0 = performance.now()
  for (const t of stills) {
    await pg.evaluate(`seek(${t})`)
    writeFileSync(join(outDir, `still-${t.toFixed(2).padStart(5, "0")}.png`), await pg.shot())
  }
  console.log(`${((performance.now() - t0) / stills.length).toFixed(0)} ms a frame`)
  await pg.close()
} else {
  // each browser takes one stretch of the film and pipes it to its own encoder; the parts are joined after
  const workers = Number(process.env.FILM_WORKERS) || 3
  const total = Math.round(LENGTH * FPS)
  const color =
    "scale=in_range=full:out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709"
  const x264 = "-c:v libx264 -preset slow -crf 22 -threads 2 -color_primaries bt709 -color_trc bt709 -colorspace bt709".split(" ")
  await Promise.all(
    Array.from({ length: workers }, async (_, k) => {
      const [a, b] = [Math.round((total * k) / workers), Math.round((total * (k + 1)) / workers)]
      const enc = Bun.spawn(
        [
          "ffmpeg",
          "-v",
          "error",
          "-y",
          "-f",
          "image2pipe",
          "-c:v",
          "mjpeg",
          "-framerate",
          String(FPS),
          "-i",
          "-",
          "-vf",
          color,
          ...x264,
          join(outDir, `part-${k}.mp4`),
        ],
        { stdin: "pipe", stderr: "inherit" },
      )
      const pg = await start()
      for (let f = a; f < b; f++) {
        await pg.evaluate(`seek(${f / FPS})`)
        enc.stdin.write(await pg.shot({ jpeg: 96 }))
        await enc.stdin.flush()
      }
      await pg.close()
      await enc.stdin.end()
      if ((await enc.exited) !== 0) throw new Error(`encoder ${k} failed`)
    }),
  )
  const parts = join(outDir, "parts.txt")
  writeFileSync(parts, Array.from({ length: workers }, (_, k) => `file 'part-${k}.mp4'`).join("\n"))
  const joined = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-i", parts, "-c", "copy", join(outDir, "picture.mp4")], { stderr: "inherit" })
  if (joined.exitCode !== 0) throw new Error("could not join the parts")
  console.log(`${join(outDir, "picture.mp4")}: ${total} frames`)
}
await server.stop(true)

/**
 * Where the compiled binary starts (scripts/build.ts). The desktop shortcut on a running project only needs a link
 * and a browser: that is answered here, before the whole CLI is loaded. Everything else is main.ts.
 */
const args = process.argv.slice(2)
if (args.length === 2 && args[0] === "web" && args[1] === "--app") {
  const { openIfRunning } = await import("./app.ts")
  const code = await openIfRunning().catch(() => undefined)
  if (code !== undefined) process.exit(code)
}
await import("./main.ts")

export {}

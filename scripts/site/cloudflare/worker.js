/**
 * baton.drwn.net: the website, as GitHub Pages publishes it (.github/workflows/docs.yml), under a shorter address.
 * It only passes pages on, so a new version of the site needs nothing here.
 *   bunx wrangler deploy -c scripts/site/cloudflare/wrangler.toml     after changing this file
 */
const ORIGIN = "https://k6w.github.io/baton"
/** What a page or a video player asks with; nothing else of the visitor's request is passed on. */
const ASKS = ["accept", "if-none-match", "if-modified-since", "if-range", "range"]

export default {
  async fetch(request) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } })
    const url = new URL(request.url)
    if (url.protocol === "http:") {
      url.protocol = "https:"
      return Response.redirect(url.href, 301)
    }
    const headers = new Headers()
    for (const name of ASKS) if (request.headers.has(name)) headers.set(name, request.headers.get(name))
    const answer = await fetch(ORIGIN + url.pathname + url.search, { method: request.method, headers, redirect: "manual" })
    const out = new Response(answer.body, answer)
    // a folder without its slash: stay on this address
    const to = answer.headers.get("location")
    if (to) out.headers.set("location", to.replace(/^https?:\/\/k6w\.github\.io\/baton/, "") || "/")
    return out
  },
}

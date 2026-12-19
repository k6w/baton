/**
 * Streamer mode for text inputs (the message box, search and edit boxes). An input draws its own
 * buffer and its value must stay what you typed, so secrets in it are painted over: a solid bar
 * (foreground = background), re-done on every edit and whenever streamer mode flips.
 *
 *   <input ref={(r) => maskRef(r, () => ui.theme().textSubtle)} … />
 */
import { SyntaxStyle, type TextareaRenderable } from "@opentui/core"
import { createEffect, createRoot } from "solid-js"
import { sensitiveSpans, streamerOn } from "./mask.ts"

const REF = 0x5e5 // our highlights' tag: removed and re-added on every change

const painters = new Map<TextareaRenderable, () => void>()

// one watcher for all inputs: streamer mode flips → every live input repaints
createRoot(() =>
  createEffect(() => {
    streamerOn()
    for (const [r, paint] of painters) {
      if (r.isDestroyed) painters.delete(r)
      else paint()
    }
  }),
)

/** How many inputs are watched (for tests). */
export const maskedInputs = (): number => painters.size

/** Keep `r`'s secret spans hidden while streamer mode is on (call from the input's `ref`; safe to call again). */
export function maskRef(r: TextareaRenderable | undefined, color: () => string): () => void {
  if (!r) return () => {}
  const known = painters.get(r)
  if (known) {
    known()
    return known
  }
  let style: SyntaxStyle | undefined
  let styleId = 0
  let styleColor = ""
  const paint = () => {
    if (r.isDestroyed) {
      painters.delete(r)
      try {
        style?.destroy()
      } catch {}
      return
    }
    try {
      r.removeHighlightsByRef(REF)
      if (!streamerOn()) return
      const spans = sensitiveSpans(r.plainText)
      if (!spans.length) return
      if (!style || styleColor !== color()) {
        // the renderable's own scene owns the style (as OpenTUI's code renderables make theirs)
        style ??= SyntaxStyle.create((r as unknown as { _ctx: { nativeScene: Parameters<typeof SyntaxStyle.create>[0] } })._ctx.nativeScene)
        styleColor = color()
        styleId = style.registerStyle(`streamer.mask.${styleColor}`, { fg: styleColor, bg: styleColor })
        if (r.syntaxStyle !== style) r.syntaxStyle = style
      }
      for (const [start, end] of spans) r.addHighlightByCharRange({ start, end, styleId, priority: 100, hlRef: REF })
    } catch {
      // an OpenTUI without highlight ranges: the input just isn't masked
    }
  }
  painters.set(r, paint)
  // gone: drop it (and its style) now, not at the next streamer flip
  r.on("destroyed", () => {
    painters.delete(r)
    try {
      style?.destroy()
    } catch {}
    style = undefined
  })
  // every edit, whoever makes it (typing, paste, setText); after the buffer settles
  r.editBuffer.on("content-changed", () => queueMicrotask(paint))
  queueMicrotask(paint)
  return paint
}

/**
 * A scrollback of styled lines that only mounts the rows near the viewport: the rest is two empty
 * spacers, so a change costs what is on the screen, not what is in the conversation. The view
 * follows the bottom until you scroll up; then the lines you are reading stay put while the text
 * around them changes (older messages load above, new ones arrive below).
 */
import type { ScrollBoxRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, onCleanup } from "solid-js"
import type { Line } from "../lines.ts"
import { sameRows, toStyled } from "./styled.ts"
import { Txt } from "./Txt.tsx"

/** Rows per text block: a changed row re-sends its block only. */
export const BLOCK_ROWS = 32
/** Rows mounted above and below the viewport. */
const MARGIN = 48
/** Rows that must match to recognise the lines being read in the new text. */
const ANCHOR = 6

/** How far the lines at `top` moved from `prev` to `next` (0 when they can't be found). */
export function lineShift(prev: readonly Line[], next: readonly Line[], top: number): number {
  const n = Math.min(ANCHOR, prev.length - top)
  if (n <= 0) return 0
  const at = (i: number) => {
    for (let k = 0; k < n; k++) if (next[i + k] !== prev[top + k]) return false
    return true
  }
  if (at(top)) return 0
  for (let i = next.indexOf(prev[top] as Line); i >= 0; i = next.indexOf(prev[top] as Line, i + 1)) if (at(i)) return i - top
  return 0
}

export interface ScrollLinesProps {
  lines: readonly Line[]
  width: number
  /** Rows of the viewport (exact with `fixed`, else what the first frame assumes). */
  height: number
  fixed?: boolean
  focused?: boolean
  ref?: (r: ScrollBoxRenderable) => void
  /** Less than a screen above what is shown: time for older lines. */
  onNearTop?: () => void
  /** Whether the view follows the bottom (false once the user scrolled up). */
  onFollow?: (following: boolean) => void
}

export function ScrollLines(props: ScrollLinesProps) {
  const renderer = useRenderer()
  let scroll: ScrollBoxRenderable | undefined
  /** Scroll position to restore once the new height is laid out. */
  let target: number | undefined
  let prevLines: readonly Line[] = []
  const [tick, setTick] = createSignal(0)
  let queued = false
  // position changes also come from inside a frame's layout: react after it
  const moved = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      setTick((n) => n + 1)
    })
  }

  const viewH = () => scroll?.viewport.height || props.height
  const following = () => !scroll || (target === undefined && scroll.stickyScroll && scroll.scrollTop >= scroll.scrollHeight - scroll.viewport.height)

  const view = createMemo(
    (prev: { from: number; to: number; top: number; follow: boolean }) => {
      tick()
      const lines = props.lines
      const h = viewH()
      const follow = following()
      let top = follow ? lines.length - h : (target ?? scroll!.scrollTop)
      if (!follow && lines !== prevLines) {
        const by = lineShift(prevLines, lines, top)
        if (by) {
          top += by
          target = top
        }
      }
      prevLines = lines
      let from = Math.max(0, Math.floor((top - MARGIN) / BLOCK_ROWS))
      let to = Math.max(from, Math.ceil((top + h + MARGIN) / BLOCK_ROWS))
      // text being selected stays mounted: the copy covers all of it
      if (renderer.getSelection()?.isDragging) {
        from = Math.min(from, prev.from)
        to = Math.max(to, prev.to)
      }
      const last = Math.ceil(lines.length / BLOCK_ROWS)
      return { from: Math.min(from, last), to: Math.min(to, last), top, follow }
    },
    { from: 0, to: 0, top: 0, follow: true },
  )

  const restore = () => {
    if (target === undefined || !scroll) return
    // beyond the height known so far: wait for the layout (it would be clamped to the bottom)
    if (target >= scroll.scrollHeight - scroll.viewport.height) return
    const to = target
    target = undefined
    scroll.scrollTop = to
  }
  createEffect(() => {
    const v = view()
    restore()
    const h = viewH()
    queueMicrotask(() => {
      props.onFollow?.(v.follow)
      if (v.top < h) props.onNearTop?.()
    })
  })

  const blocks = createMemo(() => Array.from({ length: view().to - view().from }, (_, i) => view().from + i), undefined, {
    equals: (a, b) => a.length === b.length && a[0] === b[0],
  })
  const below = () => Math.max(0, props.lines.length - view().to * BLOCK_ROWS)

  return (
    <scrollbox
      ref={(r: ScrollBoxRenderable) => {
        scroll = r
        r.verticalScrollBar.on("change", moved)
        const laidOut = () => {
          restore()
          // still out of reach: the text got shorter than that
          target = undefined
          moved()
        }
        r.content.on("resize", laidOut)
        r.viewport.on("resize", moved)
        renderer.on("selection", moved)
        onCleanup(() => renderer.off("selection", moved))
        props.ref?.(r)
      }}
      {...(props.fixed ? { height: props.height, flexShrink: 0 } : { flexGrow: 1, minHeight: 0 })}
      stickyScroll
      stickyStart="bottom"
      scrollY
      focused={props.focused ?? false}
    >
      <box height={view().from * BLOCK_ROWS} flexShrink={0} />
      <For each={blocks()}>
        {(b) => {
          // the same rows keep the same array, so toStyled returns the same StyledText (no repaint)
          const rows = createMemo(() => props.lines.slice(b * BLOCK_ROWS, (b + 1) * BLOCK_ROWS), undefined, { equals: sameRows })
          return (
            <box height={rows().length} flexShrink={0}>
              <Txt value={toStyled(rows(), props.width)} />
            </box>
          )
        }}
      </For>
      <box height={below()} flexShrink={0} />
    </scrollbox>
  )
}

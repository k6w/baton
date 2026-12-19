/**
 * A long run of lines (a scrollback) drawn as a stack of fixed-size text blocks. Feed lines are
 * shared across frames, so when a streamed chunk changes the tail only the blocks whose rows
 * changed get a new StyledText: the rest keep theirs and are not re-encoded for the native side.
 */
import { createMemo, Index } from "solid-js"
import type { Line } from "../lines.ts"
import { sameRows, toStyled } from "./styled.ts"
import { Txt } from "./Txt.tsx"

export const BLOCK_ROWS = 64

export function BlockTxt(props: { lines: readonly Line[]; width: number }) {
  const count = createMemo(() => Math.max(1, Math.ceil(props.lines.length / BLOCK_ROWS)))
  const slots = createMemo(() => Array.from({ length: count() }, (_, i) => i))
  return (
    <Index each={slots()}>
      {(slot) => {
        // the same rows keep the same array, so toStyled returns the same StyledText (no repaint)
        const rows = createMemo(() => props.lines.slice(slot() * BLOCK_ROWS, (slot() + 1) * BLOCK_ROWS), undefined, { equals: sameRows })
        return <Txt value={toStyled(rows(), props.width)} />
      }}
    </Index>
  )
}

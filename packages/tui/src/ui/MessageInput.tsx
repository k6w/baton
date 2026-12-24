/**
 * Multi-line message box shared by the orchestrator pane and the agent peek reply: soft-wraps,
 * grows with its content up to `maxRows` (then scrolls internally).
 * Enter sends · alt+enter sends as a steer when `onSubmitAlt` is set (else a newline) ·
 * shift+enter / ctrl+j insert a newline.
 * Big pastes collapse to a chip (`paste`), and with `vim` the box has normal/insert modes.
 */
import type { KeyBinding, KeyEvent, PasteEvent, TextareaRenderable } from "@opentui/core"
import { createEffect, createSignal } from "solid-js"
import { useUi } from "../context.ts"
import { attachClipboardImage } from "../image-attach.ts"
import { keyString } from "../keymap.ts"
import { width as sw } from "../lines.ts"
import { growEdit, imagePath, type PasteStore, shouldCollapse } from "../paste.ts"
import { type VimState, vimKey } from "../vim.ts"
import { atomicChips, indexAt, leaveChip, offsetAt } from "./atomic-chips.ts"
import { maskRef } from "./mask-input.ts"

export const MESSAGE_MAX_ROWS = 8

export const messageKeyBindings: KeyBinding[] = [
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
  { name: "linefeed", action: "newline" },
]

/** Visual rows `text` takes when word-wrapped to `cols` columns (min 1). */
export function wrappedRows(text: string, cols: number): number {
  const w = Math.max(1, cols)
  let rows = 0
  for (const para of text.split("\n")) {
    let n = 1
    let used = 0
    for (const word of para.split(/(?<=\s)/)) {
      const len = sw(word)
      if (used > 0 && used + sw(word.trimEnd()) > w) {
        n++
        used = 0
      }
      if (len > w) {
        // a word longer than the line is hard-wrapped
        if (used > 0) n++
        n += Math.ceil(sw(word.trimEnd()) / w) - 1
        used = sw(word.trimEnd()) % w
      } else used += len
    }
    rows += n
  }
  return Math.max(1, rows)
}

export interface MessageInputProps {
  /** Columns available to the text area (used to estimate the wrapped height). */
  cols: number
  focused: boolean
  placeholder: string
  maxRows?: number
  initialValue?: string
  ref?: (r: TextareaRenderable) => void
  onInput?: (value: string) => void
  onSubmit: (value: string) => void
  /** alt+enter: the other way to send (the composer: steer into a busy agent's turn). */
  onSubmitAlt?: (value: string) => void
  onKeyDown?: (key: KeyEvent) => void
  /** Reports the row count whenever it changes, so the parent can lay out around it. */
  onRows?: (rows: number) => void
  /** Collapse big pastes / pasted images into chips kept here (expanded by the parent on submit). */
  paste?: PasteStore
  /** `ui.paste_collapse_lines` (0 = never collapse). */
  collapseLines?: number
  /** Project root: pasted relative image paths resolve against it. */
  root?: string
  /** Vim mode: the current state and where to report changes (undefined = vim off). */
  vim?: VimState
  onVim?: (s: VimState) => void
  /** vim j/k past the first/last line. */
  onVimHistory?: (dir: "up" | "down") => void
}

const decoder = new TextDecoder()
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** Pasted bytes as text (escape sequences and carriage returns removed). */
export function pasteText(bytes: Uint8Array): string {
  return decoder.decode(bytes).replace(ANSI, "").replace(/\r\n?/g, "\n")
}

/** The character a key types (`A` for shift+a), or its name for special keys. */
export function keyChar(key: Pick<KeyEvent, "name" | "sequence" | "ctrl" | "meta">): string {
  if (key.ctrl || key.meta) return `ctrl:${key.name}`
  const seq = key.sequence ?? ""
  if (seq.length === 1 && seq >= " " && seq !== "\x7f") return seq
  return key.name
}

export function MessageInput(props: MessageInputProps) {
  const ui = useUi()
  const pasteImageKeys = () => ui.keymap.commands.find((c) => c.id === "input.pasteImage")?.keys ?? ["ctrl+v"]
  let ref: TextareaRenderable | undefined
  const [text, setText] = createSignal(props.initialValue ?? "")
  const rows = () => Math.min(props.maxRows ?? MESSAGE_MAX_ROWS, wrappedRows(text(), props.cols))
  let reported = 0
  const report = () => {
    const r = rows()
    if (r !== reported) {
      reported = r
      props.onRows?.(r)
    }
  }
  createEffect(report)

  const onKeyDown = (key: KeyEvent) => {
    props.onKeyDown?.(key)
    if (key.defaultPrevented || !ref) return
    if (props.onSubmitAlt && (key.name === "return" || key.name === "kpenter") && (key.meta || key.option) && !key.shift) {
      key.preventDefault()
      props.onSubmitAlt(ref.plainText)
      return
    }
    if (props.vim) {
      const at = indexAt(ref)
      const r = vimKey(props.vim, ref.plainText, at, keyChar(key))
      if (r.state !== props.vim) props.onVim?.(r.state)
      if (r.history) props.onVimHistory?.(r.history)
      if (r.handled) {
        key.preventDefault()
        // a chip is deleted whole here too
        const e = props.paste && growEdit(ref.plainText, r.text, props.paste.ranges(ref.plainText))
        const text = e ? ref.plainText.slice(0, e.start) + e.insert + ref.plainText.slice(e.end) : r.text
        if (text !== ref.plainText) ref.setText(text)
        ref.cursorOffset = offsetAt(ref, e ? e.start + e.insert.length : r.cursor)
        if (props.paste) leaveChip(ref, props.paste, at, r.state.mode === "normal")
        return
      }
    }
    // ctrl+v (input.pasteImage, rebindable): the clipboard's image as a chip (terminals only paste text)
    if (props.paste && pasteImageKeys().includes(keyString(key))) {
      key.preventDefault()
      clipboardImage(true)
      return
    }
  }

  /** `loud`: say so when there's no image (ctrl+v); an empty paste only reports a missing tool. */
  const clipboardImage = (loud: boolean) => {
    const store = props.paste
    if (!store) return
    void attachClipboardImage(store).then((r) => {
      if ("label" in r) ref?.insertText(r.label)
      else if (loud || !r.empty) ui.toast(r.error, "warn")
    })
  }

  const onPaste = (event: PasteEvent) => {
    const store = props.paste
    if (!store || !ref) return
    // cmd+v with an image copied: most terminals paste nothing at all — fetch the image instead
    if (!event.bytes.byteLength && !event.metadata?.mimeType) {
      clipboardImage(false)
      return
    }
    const mime = event.metadata?.mimeType ?? ""
    let label: string | undefined
    if (mime.startsWith("image/")) label = store.addImageBytes(event.bytes, mime)?.label
    else {
      const text = pasteText(event.bytes)
      const img = imagePath(text, props.root ?? process.cwd())
      if (img) label = store.addImageFile(img)?.label
      else if (shouldCollapse(text, props.collapseLines)) label = store.addText(text).label
    }
    if (store.lastError) {
      // a refused image: say why, and don't paste its bytes as text
      event.preventDefault()
      ui.toast(store.lastError, "warn")
      store.lastError = undefined
      return
    }
    if (!label) return
    event.preventDefault()
    ref.insertText(label)
  }

  return (
    <textarea
      ref={(r: TextareaRenderable) => {
        ref = r
        atomicChips(r, () => props.paste)
        // streamer mode: a key typed or pasted here is painted over (the value stays what you typed)
        maskRef(r, () => ui.theme().textSubtle)
        props.ref?.(r)
      }}
      height={rows()}
      flexGrow={1}
      wrapMode="word"
      initialValue={props.initialValue}
      focused={props.focused}
      placeholder={props.placeholder}
      keyBindings={messageKeyBindings}
      backgroundColor="transparent"
      focusedBackgroundColor="transparent"
      textColor={ui.theme().text}
      focusedTextColor={ui.theme().text}
      placeholderColor={ui.theme().textSubtle}
      cursorColor={ui.theme().primary}
      onContentChange={() => {
        const v = ref?.plainText ?? ""
        setText(v)
        props.onInput?.(v)
      }}
      // a click into a chip
      onCursorChange={() => {
        if (ref && props.paste) leaveChip(ref, props.paste, undefined, props.vim?.mode === "normal")
      }}
      onSubmit={(() => props.onSubmit(ref?.plainText ?? "")) as never}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    />
  )
}

/** Replace the box's text (and put the cursor at the end) — keeps the sizing signal in sync via onContentChange. */
export function setMessage(r: TextareaRenderable | undefined, value: string) {
  if (!r || r.plainText === value) return
  r.setText(value)
  r.cursorOffset = offsetAt(r, value.length)
}

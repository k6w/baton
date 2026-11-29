/**
 * Global input injection: shell commands that type or click into whatever real window has focus
 * (SendKeys, keybd_event, xdotool, osascript keystrokes, nircmd, AutoHotkey, …). A worker doing
 * this lands its keystrokes in the user's own windows (their editor, their Baton session), so the
 * policy always asks the user first, at every autonomy level, yolo included. The screen tools
 * (browser_* / term_*) are the safe way to drive UIs.
 */

const PATTERNS: { re: RegExp; what: string }[] = [
  // .NET / WScript SendKeys (PowerShell, VBScript, JScript, C#)
  { re: /\bSendKeys\b|\bSendWait\s*\(|\.SendKeys\s*\(/i, what: "SendKeys" },
  { re: /\bWScript\.Shell\b[\s\S]{0,400}\bAppActivate\b|\bAppActivate\s*\(/i, what: "WScript AppActivate (focus another window)" },
  // Win32 input APIs (Add-Type / ctypes / P/Invoke)
  {
    re: /\b(keybd_event|mouse_event)\b|\bSendInput\b[\s\S]{0,300}\buser32\b|\buser32\b[\s\S]{0,300}\b(SendInput|PostMessage[AW]?|SendMessage[AW]?)\b/i,
    what: "Win32 keybd_event / SendInput",
  },
  { re: /\bSetForegroundWindow\b/i, what: "SetForegroundWindow (focus another window)" },
  // X11 / Wayland
  { re: /\bxdotool\b[\s\S]{0,40}\b(key|keydown|keyup|type|click|mousemove|mousedown|mouseup|windowactivate|windowfocus)\b/i, what: "xdotool key/type" },
  { re: /\b(ydotool|wtype|xte)\b/i, what: "ydotool / wtype / xte" },
  { re: /\bxvkbd\b[\s\S]{0,40}-text\b/i, what: "xvkbd -text" },
  // macOS
  { re: /\bosascript\b[\s\S]{0,400}\b(keystroke|key\s+code|click\s+(at|button|menu))\b/i, what: "osascript keystroke" },
  { re: /\bSystem Events\b[\s\S]{0,200}\b(keystroke|key\s+code)\b/i, what: "System Events keystroke" },
  { re: /\bcliclick\b/i, what: "cliclick" },
  // Windows helper tools
  { re: /\bnircmd(c)?(\.exe)?\b[\s\S]{0,40}\b(sendkey|sendkeypress|sendmouse|setcursor)\b/i, what: "nircmd sendkey" },
  { re: /\bAutoHotkey\w*\b|\.ahk\b/i, what: "AutoHotkey Send" },
  { re: /\bAutoIt\w*\b|\bControlSend\s*\(/i, what: "AutoIt Send" },
  // Python / Node desktop automation libraries
  { re: /\bpyautogui\b|\bpynput\b|\bpywinauto\b[\s\S]{0,200}\b(type_keys|send_keys|click_input)\b/i, what: "pyautogui / pynput / pywinauto" },
  { re: /\b(robotjs|nut-js|@nut-tree)\b|\brobot\.(keyTap|typeString|moveMouse)\b/i, what: "robotjs / nut.js" },
  { re: /\bjava\.awt\.Robot\b/i, what: "java.awt.Robot" },
  // clipboard automation that pastes into a focused window
  {
    re: /\b(Set-Clipboard|clip(\.exe)?|pbcopy|xclip|xsel|wl-copy)\b[\s\S]{0,300}\b(SendKeys|keystroke|xdotool|\^v|ctrl\+v|key\s+ctrl\+v)\b/i,
    what: "clipboard paste into a window",
  },
]

/** Why `command` looks like global input injection (undefined = it doesn't). */
export function inputInjection(command: string): string | undefined {
  const text = command.slice(0, 20_000)
  for (const p of PATTERNS)
    if (p.re.test(text))
      return `looks like global input injection (${p.what}): keystrokes and clicks would land in the user's real windows. Use Baton's screen tools instead (browser_* for web pages, term_* for terminal programs).`
  return undefined
}

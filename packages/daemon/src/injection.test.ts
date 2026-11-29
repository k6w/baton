import { describe, expect, test } from "bun:test"
import { inputInjection } from "./injection.ts"
import { PolicyEngine } from "./policy.ts"

const INJECTING = [
  `powershell -c "$w = New-Object -ComObject WScript.Shell; $w.SendKeys('hello{ENTER}')"`,
  `powershell -Command "[System.Windows.Forms.SendKeys]::SendWait('^v')"`,
  `Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.SendKeys]::SendWait("q")`,
  `cscript //nologo type.vbs & wscript.exe -e "CreateObject(""WScript.Shell"").AppActivate ""Windows Terminal"""`,
  `Add-Type @"[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);"@`,
  `python -c "import ctypes; ctypes.windll.user32.SendInput(1, x, 40)"`,
  `xdotool key ctrl+c`,
  `xdotool type 'hello world'`,
  `xdotool search --name Terminal windowactivate`,
  `ydotool type hi`,
  `osascript -e 'tell application "System Events" to keystroke "q" using command down'`,
  `osascript -e 'tell application "System Events" to key code 36'`,
  `nircmd sendkeypress ctrl+v`,
  `nircmdc.exe sendkey enter press`,
  `"C:\\Program Files\\AutoHotkey\\AutoHotkey.exe" type.ahk`,
  `python -c "import pyautogui; pyautogui.typewrite('x')"`,
  `node -e "require('robotjs').keyTap('enter')"`,
]

const SAFE = [
  "bun test",
  "git status && git diff",
  "grep -rn sendMessage src/",
  `node -e "page.keyboard.press('Enter')"`,
  "xdotool getactivewindow getwindowname",
  "osascript -e 'display notification \"done\"'",
  "Set-Clipboard -Value hello",
  "bunx playwright test",
  "echo keystroke counter",
]

describe("input injection detector", () => {
  for (const c of INJECTING) test(`flags: ${c.slice(0, 60)}`, () => expect(inputInjection(c)).toContain("screen tools"))
  for (const c of SAFE) test(`passes: ${c.slice(0, 60)}`, () => expect(inputInjection(c)).toBeUndefined())
})

describe("policy: input injection always asks", () => {
  const req = (cmd: string) => ({ agentId: "a1", agentName: "w1", adapter: "claude", title: `Bash(${cmd})`, kind: "execute" as const, detail: cmd })

  test("even in yolo, and even with an allow rule", () => {
    const p = new PolicyEngine("yolo", [{ kinds: ["execute"], action: "allow" }])
    p.setAutonomy("yolo")
    expect(p.decide(req("xdotool key Return"))).toBe("ask")
    expect(p.forcedAsk(req("xdotool key Return"))).toContain("xdotool")
    expect(p.decide(req("bun test"))).toBe("allow")
  })

  test("a remembered 'always allow' does not cover it", () => {
    const p = new PolicyEngine("balanced", [])
    const r = req(`powershell -c "(New-Object -ComObject WScript.Shell).SendKeys('x')"`)
    p.remember(r, "allow_always")
    expect(p.decide(r)).toBe("ask")
  })

  test("the user's deny rules still deny", () => {
    const p = new PolicyEngine("yolo", [{ match: "SendKeys", action: "deny" }])
    expect(p.decide(req("[System.Windows.Forms.SendKeys]::SendWait('q')"))).toBe("deny")
  })

  test("only shell commands: reading a file that mentions SendKeys is fine", () => {
    const p = new PolicyEngine("balanced", [])
    expect(p.decide({ ...req("x"), title: "Read(notes about SendKeys.md)", kind: "read", detail: "SendKeys" })).toBe("allow")
  })
})

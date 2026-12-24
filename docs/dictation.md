# Dictation

Speak a message instead of typing it. The text appears in the message box, where you can edit it.
**It is never sent by itself.**

| In the terminal app | |
|---|---|
| Start, and stop again | <kbd>alt</kbd>+<kbd>v</kbd> or <kbd>f8</kbd> (`input.dictate`), or `/dictate` |
| Cancel | <kbd>esc</kbd>: the recording is thrown away |
| Install it, choose or change the model | `/dictate install` (or `/dictate setup`); the one in use keeps working while another downloads |
| List microphones | `/dictate devices` |
| Delete what was downloaded | `/dictate remove` |

While it records, the line above the message box shows the level and the time. When you stop, the text goes in at
the cursor. There is no partial text while you speak.

| In the web app | |
|---|---|
| Start, and stop again | the microphone button beside the message box, <kbd>alt</kbd>+<kbd>v</kbd> or <kbd>f8</kbd> |
| Cancel | <kbd>esc</kbd> or the ✕ in the recording line: the recording is thrown away |

The web app records with the browser's microphone and sends the recording to the computer running Baton, so it works
from a phone too. The browser asks once whether the page may use the microphone. Browsers allow that only on the
computer running Baton itself (`http://127.0.0.1`) or over HTTPS: from another device, start the
[web view](remote.md) with `baton web --https` or `--tailscale`. Leaving the conversation or hiding the page stops the
recording and keeps nothing. A read-only link has no microphone.

## Installing it, or not

Voice dictation is optional. The [install scripts](quickstart.md) ask once, and Enter means yes:

```text
Install voice dictation (681 MB, runs on this computer)? [Y/n]
```

To answer without being asked, both ways:

| | Install it | Leave it out |
|---|---|---|
| macOS, Linux | `curl … \| sh -s -- --dictation` | `curl … \| sh -s -- --no-dictation` |
| Windows | `./install.ps1 -Dictation` | `./install.ps1 -NoDictation` |
| Any, before the command | `BATON_DICTATION=yes` | `BATON_DICTATION=no` |

With no terminal to ask on, or in CI (`CI` is set), the scripts download nothing and print how to add it. A download that
fails doesn't fail Baton's installation.

After a no, Baton remembers it for all your projects and through updates. The key, `/dictate` and the web app's microphone
stay, say that dictation isn't installed and how to install it (`/dictate install`, or the **Install** button), and don't
open the download by themselves. Installing it later, from anywhere, clears the no. `baton update` never asks or downloads it.

| Command | |
|---|---|
| `baton dictation` | Whether it is set up. |
| `baton dictation install [--model whisper-small] [--yes]` | Show what would be downloaded, ask and download it. `--yes` doesn't ask. |
| `baton dictation remove` | Delete the engine and the models. |
| `baton dictation skip` | Say no: don't offer the download again. |

## The first time

If nobody asked you while installing (you updated from an older version, or used npm or Homebrew), Baton tells you once, in
one line at the message box: **New: voice dictation**. `alt+v` (option+v on a Mac; or **Install** in the browser) shows the download and asks.
The line goes away when you send a message or, in the browser, close it, and doesn't come back.

Dictation needs a speech engine and a model, which are not part of Baton. The first time, Baton shows what it would
download, from where, how big it is and under which licence. It downloads only after you agree: `y` in the terminal,
**Download** in the web app, which offers this only to a browser with [full control](remote.md).

| Model | Download, with the engine | Languages | Licence |
|---|---|---|---|
| `parakeet` (default) | about 681 MB | 25 European ones, detected automatically | CC-BY-4.0 (NVIDIA Parakeet TDT 0.6B v3) |
| `whisper-small` | about 385 MB | about 100 | MIT (OpenAI Whisper) |
| `whisper-base` | about 170 MB | about 100, least accurate | MIT (OpenAI Whisper) |

For Japanese, Chinese, Arabic, Hindi and other languages outside Europe, pick a Whisper model.

The engine is [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) from registry.npmjs.org, for Windows,
macOS and Linux with glibc (not Alpine), on x64 and arm64. The models come from huggingface.co. Versions are pinned and every
file is checked against a SHA-256 built into Baton; one that doesn't match is not used. An interrupted download
goes on where it stopped. Everything is kept in `dictation/` in Baton's state folder, for all your projects, and
works offline from then on.

Time to turn speech into text on a 2019 laptop processor (AMD Ryzen 5 3550H, 4 threads), once the model is loaded:

| Recording | `parakeet` | `whisper-small` | `whisper-base` |
|---|---|---|---|
| 5 s | 1.9 s | 7.3 s | 2.2 s |
| 12 s | 3.2 s | 14.6 s | 4.4 s |
| 17 s | 5.1 s | 21.9 s | 6.6 s |

Loading took 3 to 8 seconds; it happens while you speak. `parakeet` uses about 1 GB of memory
until two minutes after the last use (`keep_warm_s`).

## Recording in the terminal

- **Windows:** nothing to install.
- **macOS:** `sox` (`brew install sox`) or `ffmpeg`. macOS asks once whether your terminal may use the microphone; if you
  said no, allow it in System Settings › Privacy & Security › Microphone and restart the terminal.
- **Linux:** the first that works of `parecord`, `arecord`, `sox` and `ffmpeg`.
- **Over SSH** the microphone is on the other computer, so dictate in a local terminal or in the web app.

A recording stops at `max_seconds` (two minutes) and is transcribed.

## Privacy

With the local engine your voice never leaves the computer. A recording is kept in memory only, and neither it nor
its text goes into the run's event log (the message does once you send it, like any other). With your own `command`,
the recording is a temporary file that is deleted when the command ends. With an `endpoint`, it is sent there.

## Configuration

```toml
[dictation]
enabled = true
# model = "parakeet"              # parakeet | whisper-small | whisper-base; unset = the one picked at setup
language = "auto"                 # or a code like "en", "pt-BR" (parakeet always detects it)
max_seconds = 120                 # longest recording, 5 to 600
keep_warm_s = 120                 # how long the model stays in memory after the last use
# device = "Microphone (USB)"     # as `/dictate devices` lists it; unset = the system's default
```

Use your own speech-to-text instead of the local engine, and nothing is downloaded:

```toml
[dictation]
# a command that prints the text; {file} is a 16 kHz mono WAV (Baton quotes the path), {language} the language or "auto"
command = "my-transcriber --lang {language} {file}"
```

```toml
[dictation]
# or an OpenAI-compatible API: recordings are sent there
endpoint = "https://api.openai.com/v1"
endpoint_model = "whisper-1"
api_key = "env:OPENAI_API_KEY"
```

A repository can't choose these for you: `command`, `endpoint`, `api_key` and `device` from a project's config wait for
[`baton trust`](configuration.md#trusting-a-project).

## HTTP

The daemon's [web server](remote.md) takes recordings too, with the same key as the rest of its API. Read-only viewers
are refused.

| Request | |
|---|---|
| `GET /api/dictate` | whether it is ready, and what setup would download |
| `POST /api/dictate` | a 16 kHz mono 16-bit WAV (`Content-Type: audio/wav`) → `{"ok": true, "text": "…"}` |
| `POST /api/dictate/warm` | load the model ahead of a recording |
| `POST /api/dictate/setup` | start the download; `{"consent": true, "model": "parakeet"}`, sent only once the user agreed (`{"cancel": true}` stops it); needs [full control](remote.md) |

A recording that is too long gets `413`, `429` means four are already waiting, and `409` means it isn't set up or is switched off.

# README and site media

The terminal screenshots and the demo recording come from a real `baton demo` run (simulated agents), with
no terminal window and no keystrokes sent to your desktop:

1. `bun scripts/media/capture.tsx <video|views> <out-dir>` starts a demo daemon in fresh temp config and state
   dirs, mounts the real terminal app in OpenTUI's test renderer, drives it with the mock keyboard and writes
   every frame (text, colors, attributes per cell span) to `<out-dir>/<plan>.jsonl`. `views` takes the stills
   (inbox, composer, zoom, timeline, radar); `video` records the run from task to merge, 10 frames a second.
   `MEDIA_ROOT` sets where the throwaway project lives (it appears in a few frames, so keep it neutral, e.g.
   `C:/tmp/baton-media`); `MEDIA_COLS` / `MEDIA_ROWS` set the size (150 × 44).
2. `bun scripts/media/render.ts <frames.jsonl> <out.html>` turns the frames into one HTML page in the site's
   monospace font. In a headless browser, `window.show(i)` paints frame `i` and `window.frames` lists them
   with their time and name; screenshot `#win` for each.
3. Encode the PNG sequence with ffmpeg (concat demuxer, each frame shown until the next one's time), to
   `docs/assets/media/demo.mp4` and `docs/assets/demo.gif` (keep the GIF under 4 MB).

The web view shots are taken from `baton web` on a demo run in a headless browser at 1440 × 900 and a
412 px phone viewport.

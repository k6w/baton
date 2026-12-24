# README and site media

Everything here comes from a real `baton demo` run (simulated agents), with no terminal window and no
keystrokes sent to your desktop. Work in a scratch folder (`M` below, outside the repository).

## Screenshots and the demo recording

1. **Capture.** `bun scripts/media/capture.tsx <video|views|web> <dir>` starts a demo daemon in fresh temp config
   and state dirs, mounts the real terminal app in OpenTUI's test renderer and drives it with the mock keyboard.
   `video` records the run from task to merge and `views` takes the stills (inbox, composer, zoom, timeline,
   radar), as `<dir>/<plan>.jsonl`: every frame's text, colors and attributes per cell span. `web` photographs the
   web view of the same demo, on a desktop and a phone, straight to PNG. Give each run its own `MEDIA_ROOT` and the
   three can run at once; it appears in a few frames, so keep it neutral, e.g. `C:/tmp/baton-media`.
   `MEDIA_COLS` / `MEDIA_ROWS` set the size (150 × 44).
2. **Draw.** `bun scripts/media/render.ts <frames.jsonl> <out.html>` turns frames into one HTML page: a
   translucent dark window over `docs/assets/media/backdrop.jpg`, in the site's monospace font.
3. **Photograph.** `bun scripts/media/shoot.ts <out.html> <dir>` saves the named stills at two pixels per CSS pixel
   (`--clear` as the last argument: the text alone, on a transparent background). `--all` saves every frame that way,
   with the empty window as `window.png` and a `frames.txt` for ffmpeg's concat demuxer. Scale the stills to 1600 px
   wide, and lay the frames over the window for the recording:

   ```sh
   cd M/video-clear && ffmpeg -loop 1 -framerate 30 -i window.png -f concat -safe 0 -i frames.txt -filter_complex \
     "[0:v][1:v]overlay=128:116:shortest=1,fps=30,scale=1600:1086:flags=lanczos,format=yuv420p" \
     -c:v libx264 -preset slow -crf 20 -movflags +faststart demo.mp4      # docs/assets/media/demo.mp4
   ```

   `docs/assets/demo.gif` is made from that file (keep it under 4 MB).
4. **Frame the web view.** `bun scripts/media/social.ts <web-desktop.png|web-phone.png> <out.png>` frames
   those shots on plain black.

Look at every picture before you commit it: nothing from your own machine belongs in one.

## The launch film

`film/scene.ts` is the film: a canvas that draws any moment from its time alone. `film/timing.ts` has its
words, and pins the scenes to the hits of the music. It needs ffmpeg and Python. The logos are used as their makers drew them
and always face the viewer; nothing sits behind them, and the frame never shakes.

```sh
# M/video-clear: shoot --all of the recording · M/glass: the stills of both runs, --clear · M/web: the web view
bun scripts/media/film/render.ts M --stills 2.8,8.3,14.6      # look at a few moments
bun scripts/media/film/render.ts M                            # M/out/picture.mp4
python scripts/media/film/sound.py deep-urban.mp3 124.07 15.508 M/out/picture.mp4 docs/assets/media/launch.mp4
```

The music is not in the repository: "Deep Urban" by Eugenio Mininni comes from
[Mixkit](https://mixkit.co/free-stock-music/) (track 623; see `docs/assets/NOTICE.md`). Any track of 121 to 134 beats a minute with a
drop fits: give the script its tempo and the second its drop starts.

## The social card

`bun scripts/media/social.ts card docs/assets/social.png`

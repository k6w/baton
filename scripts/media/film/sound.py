"""The launch film's soundtrack: one piece of music under the picture, on its beat, and nothing else.

    python scripts/media/film/sound.py <track.mp3> <its bpm> <second of its drop> <picture.mp4> <launch.mp4>

The track is brought to the film's 128 beats a minute. The three beats before its drop lead in, the drop meets the two
rows setting off on beat 3, and the hit on beat 35, where the name lands, rings out under it. The beats are those of
timing.ts; the track is named in docs/assets/NOTICE.md. Needs ffmpeg and numpy.
"""

import json
import re
import subprocess
import sys

import numpy as np

RATE = 48000
LENGTH = 18.6
BEAT = 60 / 128
DROP, LANDS = 3, 35
LEAD = 0.012  # a hit starts a moment before its beat


def main(track, bpm, drop, picture, out):
    speed = 128 / float(bpm)
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", track, "-af", f"aresample=192000,asetrate={round(192000 * speed)},aresample={RATE}"]
        + ["-ac", "2", "-f", "f32le", "-"],
        capture_output=True,
        check=True,
    ).stdout
    music = np.frombuffer(raw, np.float32).reshape(-1, 2)
    start = round((float(drop) / speed - DROP * BEAT) * RATE)
    if start < 0:
        sys.exit("the drop comes too early in this track: it needs three beats before it")
    ends = round((LANDS * BEAT - LEAD) * RATE)
    hit = round(0.9 * BEAT * RATE)
    score = np.zeros((round(LENGTH * RATE), 2), np.float32)
    score[: ends + hit] = music[start : start + ends + hit]
    fade = round(0.35 * BEAT * RATE)
    score[ends + hit - fade : ends + hit] *= np.cos(np.linspace(0, np.pi / 2, fade))[:, None] ** 2
    score[: round(0.02 * RATE)] *= np.linspace(0, 1, round(0.02 * RATE))[:, None]

    # the room the last hit rings out in
    size = round(2.4 * RATE)
    t = np.arange(size) / RATE
    room = np.random.default_rng(7).standard_normal((size, 2)) * np.exp(-t * 2.6)[:, None] * np.minimum(1, t / 0.01)[:, None]
    spectrum = np.fft.rfft(room, axis=0)
    f = np.fft.rfftfreq(size, 1 / RATE)[:, None]
    room = np.fft.irfft(spectrum / (1 + (f / 3500) ** 2) * (f > 110), size, axis=0)
    dry = score[ends : ends + hit]
    n = 1 << int(np.ceil(np.log2(size + hit)))
    wet = np.fft.irfft(np.fft.rfft(dry, n, axis=0) * np.fft.rfft(room, n, axis=0), n, axis=0)
    left = len(score) - ends
    wet = wet[:left] * (0.55 * np.sqrt(np.mean(dry**2)) / np.sqrt(np.mean(wet[:hit] ** 2)))
    score[ends:] += wet
    close = round(0.7 * RATE)
    score[-close:] *= np.linspace(1, 0, close)[:, None]

    sound = ["-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "-"]
    data = score.astype(np.float32).tobytes()
    log = subprocess.run(
        ["ffmpeg", "-hide_banner", *sound, "-af", "loudnorm=I=-14:TP=-1.5:print_format=json", "-f", "null", "-"],
        input=data,
        capture_output=True,
    ).stderr
    loudness = float(json.loads(re.findall(rb"\{[^{}]*\}", log)[-1])["input_i"])
    level = f"volume={-14 - loudness:.2f}dB,alimiter=limit=0.80:level=disabled:attack=2:release=60"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", *sound, "-i", picture, "-map", "1:v", "-map", "0:a", "-c:v", "copy", "-af", level]
        + ["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", out],
        input=data,
        check=True,
    )


if __name__ == "__main__":
    if len(sys.argv) != 6:
        sys.exit(__doc__)
    main(*sys.argv[1:])

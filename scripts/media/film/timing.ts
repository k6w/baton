/**
 * When things happen, in beats of the score (128 a minute). The rows set off on the drop, on beat 3; every scene
 * after that starts on a bar or half a bar, and the name lands on beat 35, eight bars after the drop.
 */
export const FPS = 60
export const LENGTH = 18.6
export const b = (beat: number) => (beat * 60) / 128

/** The app scene: [beat it changes, second of the recording it shows]. */
export const RECORDING: [number, number][] = [
  [14, 19.8],
  [15, 20.5],
  [15.9, 21.3],
  [16.9, 24],
  [17.9, 24.8],
]

/** The words, one line at a time: [from beat, to beat, line, beats at which a later word comes in]. */
export const LINES: [number, number, string, Record<number, number>?][] = [
  [-0.3, 2.8, "You already have the agents"],
  [2.95, 5.8, "Run them as one team"],
  [8.6, 10.85, "Give Baton one task"],
  [11, 13.85, "It splits the work"],
  [14, 18.7, "Watch every agent live"],
  [18.9, 22.7, "They ask. You tap. They carry on.", { 2: 20.95, 4: 21.9 }],
  [22.9, 26.7, "Another AI reviews the work"],
  [26.95, 30.6, "Only passing work gets merged"],
  [30.85, 34.5, "Every coding agent. One terminal."],
]

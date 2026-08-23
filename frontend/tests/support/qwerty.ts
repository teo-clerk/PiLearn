/**
 * The computer-keyboard piano mapping, as a test-side mirror.
 *
 * This duplicates `PracticeQwertyService.KEY_TO_SEMITONE` on purpose. That map is a
 * contract with the learner — it is printed on the on-screen keys — so a test that
 * imported it could not catch the map changing out from under the labels. Written out
 * here, a change to either side has to be made deliberately on both.
 */
const SEMITONE_TO_CODE: Readonly<Record<number, string>> = {
  0: 'KeyA',  //  C
  1: 'KeyW',  //  C#
  2: 'KeyS',  //  D
  3: 'KeyE',  //  D#
  4: 'KeyD',  //  E
  5: 'KeyF',  //  F
  6: 'KeyT',  //  F#
  7: 'KeyG',  //  G
  8: 'KeyY',  //  G#
  9: 'KeyH',  //  A
  10: 'KeyU', //  A#
  11: 'KeyJ', //  B
  12: 'KeyK', //  C, next octave
  13: 'KeyO', //  C#
  14: 'KeyL', //  D
  15: 'KeyP', //  D#
  16: 'Semicolon', // E
};

/** Highest semitone the mapping reaches above the octave root. */
const HIGHEST_SEMITONE = 16;

const PITCH_CLASS: Readonly<Record<string, number>> = {
  C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6,
  G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11,
};

/** "C#4" -> 61. Throws rather than guessing: a bad name means the probe is wrong. */
export function nameToMidi(name: string): number {
  const match = /^([A-G]#?)(-?\d+)$/.exec(name.trim());
  if (!match) throw new Error(`not a pitch name: "${name}"`);
  return (Number(match[2]) + 1) * 12 + PITCH_CLASS[match[1]];
}

/** Lowest MIDI note an octave root maps to — the app's `rootMidi`. */
export function rootMidi(octave: number): number {
  return (octave + 1) * 12;
}

/** How many octaves the mapping must shift to bring `midi` into reach, signed. */
export function octaveShiftFor(midi: number, octave: number): number {
  let shift = 0;
  for (let guard = 0; guard < 8; guard += 1) {
    const semitone = midi - rootMidi(octave + shift);
    if (semitone >= 0 && semitone <= HIGHEST_SEMITONE) return shift;
    shift += semitone < 0 ? -1 : 1;
  }
  throw new Error(`no octave within reach maps MIDI ${midi}`);
}

/** The key that sounds `midi` at this octave, or null when it is out of reach. */
export function codeFor(midi: number, octave: number): string | null {
  return SEMITONE_TO_CODE[midi - rootMidi(octave)] ?? null;
}

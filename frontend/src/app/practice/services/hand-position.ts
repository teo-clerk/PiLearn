import type {
  Hand,
  HandMode,
  PracticeMode,
  TimelineStep,
} from '../../core/score/score-document.model';
import { midiToName } from '../components/virtual-keyboard/keyboard-geometry';
import { pitchesForHand } from './expected-notes';

/**
 * Where a hand goes before the first note.
 *
 * Pure functions, no Angular. The keyboard paints the zone, the stage strip says it in
 * words, and both read the same answer.
 */

export interface HandPosition {
  hand: Hand;
  /** Inclusive MIDI range the hand covers to begin with. */
  lowest: number;
  highest: number;
  /** The first notes this hand plays, ascending. */
  firstPitches: readonly number[];
  /** The key under the thumb — only when the score's fingering says so, never guessed. */
  thumbPitch: number | null;
}

export interface HomePosition {
  left: HandPosition | null;
  right: HandPosition | null;
}

export const EMPTY_HOME_POSITION: HomePosition = { left: null, right: null };

export interface HomePositionOptions {
  /** Bars from the chunk's first that count as its opening. Default 1. */
  windowMeasures?: number;
  /**
   * Wider than this and the opening is a run, not a position: the zone collapses to
   * the first notes, which is where the hand actually starts. Default 12.
   */
  maxSpanSemitones?: number;
  /** Finger number for a note id, from the score. Absent, and no thumb is marked. */
  fingerFor?: (noteId: string) => number | null;
}

const THUMB = 1;

/**
 * Where each hand the learner is practising should sit before playing.
 *
 * Read from the chunk's opening bar. A hand that rests through the opening takes its
 * first entry anywhere in the chunk instead — a left hand that comes in at bar 3 still
 * has somewhere to be. A hand that never plays has no position.
 */
export function homePositionFor(
  steps: readonly TimelineStep[],
  handMode: HandMode,
  practiceMode: PracticeMode,
  options: HomePositionOptions = {},
): HomePosition {
  // Any key is the right key on a rhythm stage; a starting position would say otherwise.
  if (practiceMode === 'RHYTHM' || steps.length === 0) return EMPTY_HOME_POSITION;

  const windowMeasures = options.windowMeasures ?? 1;
  const maxSpan = options.maxSpanSemitones ?? 12;
  const fingerFor = options.fingerFor ?? (() => null);

  const firstMeasure = steps[0].measure_index;
  const opening = steps.filter((step) => step.measure_index < firstMeasure + windowMeasures);

  const positionFor = (hand: Hand): HandPosition | null => {
    const plays = (list: readonly TimelineStep[]) =>
      list.filter((step) => pitchesForHand(step, hand).length > 0);

    const inOpening = plays(opening);
    const source = inOpening.length > 0 ? inOpening : plays(steps).slice(0, 1);
    if (source.length === 0) return null;

    const first = source[0];
    const firstPitches = [...pitchesForHand(first, hand)].sort((a, b) => a - b);
    const all = source.flatMap((step) => pitchesForHand(step, hand));
    let lowest = Math.min(...all);
    let highest = Math.max(...all);
    if (highest - lowest > maxSpan) {
      lowest = firstPitches[0];
      highest = firstPitches[firstPitches.length - 1];
    }

    return { hand, lowest, highest, firstPitches, thumbPitch: thumbOf(first, hand, fingerFor) };
  };

  return {
    left: handMode === 'RIGHT' ? null : positionFor('LEFT'),
    right: handMode === 'LEFT' ? null : positionFor('RIGHT'),
  };
}

function thumbOf(
  step: TimelineStep,
  hand: Hand,
  fingerFor: (noteId: string) => number | null,
): number | null {
  const ids = step.note_ids ?? [];
  for (let i = 0; i < ids.length; i++) {
    if (step.hands[i] === hand && fingerFor(ids[i]) === THUMB) return step.pitches[i];
  }
  return null;
}

/** One line for the stage strip: where to start and what the hand covers. */
export function homePositionHint(position: HomePosition): string {
  const { left, right } = position;
  if (left && right) {
    return `Left hand ${zoneOf(left)} · right hand ${zoneOf(right)}`;
  }
  const only = left ?? right;
  if (!only) return '';
  const hand = only.hand === 'RIGHT' ? 'right' : 'left';
  return `Start on ${midiToName(only.firstPitches[0])} · ${hand} hand covers ${zoneOf(only)}`;
}

function zoneOf(position: HandPosition): string {
  if (position.lowest === position.highest) return midiToName(position.lowest);
  return `${midiToName(position.lowest)}–${midiToName(position.highest)}`;
}

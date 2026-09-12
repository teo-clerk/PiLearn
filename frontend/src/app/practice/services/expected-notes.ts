import type { HandMode, PracticeMode, TimelineStep } from '../../core/score/score-document.model';

/**
 * Counting what a passage asks of the learner.
 *
 * Pure functions, no Angular: the session scores with these, the hand-position guide
 * reads them, and both want the same answer to "which of this step's pitches belong to
 * the hand being practised".
 */

/** The pitches of one step that belong to the hand being practised. */
export function pitchesForHand(step: TimelineStep, mode: HandMode): number[] {
  if (mode === 'BOTH') return [...step.pitches];
  return step.pitches.filter((_, i) => step.hands[i] === mode);
}

/**
 * How many notes these steps ask of the hand being practised.
 *
 * A rhythm stage owes one tap per onset, not one per pitch: a three-note chord is a
 * single beat to tap, and counting it as three notes scored every rhythm attempt
 * against notes the learner was told not to worry about.
 */
export function countExpectedNotes(
  steps: readonly TimelineStep[],
  mode: HandMode,
  practiceMode: PracticeMode,
): number {
  let count = 0;
  for (const step of steps) {
    const owed = pitchesForHand(step, mode).length;
    count += practiceMode === 'RHYTHM' ? (owed > 0 ? 1 : 0) : owed;
  }
  return count;
}

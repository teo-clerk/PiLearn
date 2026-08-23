import { Injectable, computed, inject, signal } from '@angular/core';
import type { HandMode } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';

/** What the learner still owes before the cursor moves on. */
export interface WaitGateState {
  /** Pitches expected at this step that have not been played yet. */
  remaining: readonly number[];
  /** Pitches expected at this step that have been played. */
  satisfied: readonly number[];
  /** True once nothing is outstanding. */
  complete: boolean;
}

/**
 * How long a note stays available to the step after the one it was played during.
 *
 * A chord and the note that follows it are frequently adjacent alignment steps a few
 * ticks apart, and nobody's fingers land on a millisecond boundary. Without this, a
 * learner who rolled into the next note had it scored wrong and then demanded again a
 * moment later — the same press punished and ignored at once.
 *
 * 150 ms is longer than any chord a person means to play together and far shorter than
 * the gap between deliberate notes, so it cannot be mistaken for playing ahead.
 */
export const CHORD_WINDOW_MS = 150;

/**
 * The gate that makes "Wait-for-Me" mode work.
 *
 * In `WAIT` mode the transport does not move the cursor — this does, and only once the
 * learner has actually played every note the current step expects. There is no timer and
 * no deadline: a complete beginner hunting for D♭ with one finger is not failing, they
 * are learning where D♭ is, and a cursor that walked away from them mid-search would turn
 * that into a failure.
 *
 * Chords are why this is a set rather than a boolean. A three-note chord is satisfied when
 * all three have sounded, in any order, with any gaps between them — pressing them one at
 * a time is exactly what a beginner does, and is correct.
 *
 * The set alone was not enough, because it only ever looked at the step the cursor was
 * parked on. A chord spread across two steps — which is what a melody note over a held
 * chord usually is — meant one of the notes always arrived while the gate was pointed
 * somewhere else, and was thrown away. {@link CHORD_WINDOW_MS} is the fix: notes are
 * remembered briefly and carried forward to the step that wanted them.
 */
@Injectable({ providedIn: 'root' })
export class WaitGateService {
  private readonly cursor = inject(AlignmentCursorService);

  private readonly satisfiedState = signal<ReadonlySet<number>>(new Set());

  /**
   * Pitches heard recently and not yet spent on a step, by the moment they sounded.
   *
   * Deliberately not a signal: nothing renders from it, and it is written on every
   * keypress. Entries are removed as they are claimed, so one press satisfies exactly
   * one step — a run of repeated notes still has to be played once per note.
   */
  private readonly recentlyPlayed = new Map<number, number>();

  /** The pitches this step wants, already filtered to the stage's hand. */
  private readonly expectedState = signal<readonly number[]>([]);

  /**
   * Whether {@link arm} has pointed the gate at a step yet.
   *
   * Distinguishes "this step is a rest for the practising hand" from "nothing is armed
   * yet". Both have an empty pitch set, and only the first should advance the cursor.
   */
  private readonly armedState = signal(false);

  readonly state = computed<WaitGateState>(() => {
    const expected = this.expectedState();
    const satisfied = this.satisfiedState();
    const remaining = expected.filter((midi) => !satisfied.has(midi));

    return {
      remaining,
      satisfied: expected.filter((midi) => satisfied.has(midi)),
      // A step that expects nothing is not "complete" — it is empty, and treating it as
      // satisfied would run the cursor forward through every rest in the piece.
      complete: expected.length > 0 && remaining.length === 0,
    };
  });

  readonly remaining = computed(() => this.state().remaining);
  readonly isComplete = computed(() => this.state().complete);

  /**
   * True when the gate is armed on a step that expects nothing from this hand.
   *
   * A rest. `complete` deliberately stays false for these — see the note above — so
   * without this the caller had no way to tell a rest from an unstarted gate, and
   * practising a hand that rests through the opening bars hung indefinitely.
   */
  readonly isEmptyStep = computed(
    () => this.armedState() && this.expectedState().length === 0,
  );

  /**
   * Point the gate at the current step. Call on every cursor move.
   *
   * @param nowMs when the move happened, on the same clock as {@link register}. Notes
   *     played within {@link CHORD_WINDOW_MS} of this moment count towards the new step,
   *     which is what lets a chord rolled across a step boundary be played once rather
   *     than once per step.
   */
  arm(handMode: HandMode, nowMs: number = performance.now()): void {
    const expected = this.expectedForHand(handMode);
    this.expectedState.set(expected);
    this.armedState.set(true);
    this.satisfiedState.set(this.claimRecent(expected, nowMs));
  }

  /**
   * Take from the recent buffer whatever this step was waiting for.
   *
   * Claimed pitches are removed, so they cannot also satisfy the step after this one.
   * Everything older than the window is dropped on the way past — the buffer is only
   * ever a handful of entries, so this costs nothing and needs no timer to prune it.
   */
  private claimRecent(expected: readonly number[], nowMs: number): ReadonlySet<number> {
    const claimed = new Set<number>();

    for (const [midi, atMs] of [...this.recentlyPlayed]) {
      if (nowMs - atMs > CHORD_WINDOW_MS) {
        this.recentlyPlayed.delete(midi);
        continue;
      }
      if (expected.includes(midi)) {
        claimed.add(midi);
        this.recentlyPlayed.delete(midi);
      }
    }

    return claimed;
  }

  /**
   * Register a played pitch.
   *
   * @returns true when this note completed the step, so the caller should advance.
   *
   * A wrong note is not an error here and does not reset progress on the chord. It simply
   * does not count — the learner hears it, sees it was not wanted, and tries again. Wiping
   * the two correct notes they already found would be a punishment for exploring.
   */
  register(midi: number, nowMs: number = performance.now()): boolean {
    if (!this.expectedState().includes(midi) || this.satisfiedState().has(midi)) {
      // Not wanted here — but it may be wanted a step or two along, and the learner has
      // already played it. Hold it briefly so the step that does want it is not made to
      // ask for a note that has just sounded.
      this.recentlyPlayed.set(midi, nowMs);
      return false;
    }

    this.satisfiedState.update((current) => new Set(current).add(midi));
    return this.isComplete();
  }

  /**
   * Register any keypress, for rhythm-only stages.
   *
   * @returns true — in `RHYTHM` mode pitch is ignored entirely, so any key completes the
   *     step. Training when to play, without also having to know what to play.
   */
  registerAnyKey(): boolean {
    this.satisfiedState.set(new Set(this.expectedState()));
    return true;
  }

  reset(): void {
    this.expectedState.set([]);
    this.satisfiedState.set(new Set());
    this.armedState.set(false);
    // A new attempt owes every note. Carrying presses across a restart would credit the
    // opening chord of the run to notes played at the end of the last one.
    this.recentlyPlayed.clear();
  }

  private expectedForHand(handMode: HandMode): readonly number[] {
    if (handMode === 'BOTH') {
      return [...this.cursor.expectedPitches()];
    }
    return this.cursor.expectedPitchesForHand(handMode);
  }
}

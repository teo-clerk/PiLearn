import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { midiToName } from '../components/virtual-keyboard/keyboard-geometry';
import type { NoteVerdict } from './practice-session.service';

/** How long a key stays lit after a press, in ms. */
const FLASH_MS = 380;
/** How long the floating verdict stays on screen, in ms. */
const TOAST_MS = 750;

/** Points awarded per verdict. Wrong notes score nothing, but never go negative. */
const POINTS: Readonly<Record<NoteVerdict, number>> = {
  CORRECT: 100,
  EARLY: 50,
  LATE: 50,
  WRONG: 0,
  MISSED: 0,
};

/**
 * Why a press was declined rather than scored.
 *
 * A declined tap must still say something on screen: the alternative — the key sounds,
 * nothing else reacts — reads as a broken instrument, not as "not yet".
 */
export type DiscardReason = 'COUNT_IN' | 'OFF_BEAT' | 'DUPLICATE';

/** One press, as the learner should see it. */
export interface HitFeedback {
  /** Monotonic. Re-pressing the same key must restart the animation, so identity
      cannot be the MIDI number alone. */
  readonly id: number;
  readonly midi: number;
  readonly verdict: NoteVerdict;
  readonly correct: boolean;
  /** Pitch played, e.g. "F#4". */
  readonly playedName: string;
  /** What was expected instead — null unless the note was wrong. */
  readonly expectedName: string | null;
  readonly points: number;
  /** Signed distance from the due beat, ms. Null when nothing was due to measure against. */
  readonly deviationMs: number | null;
  /** Set when the press was declined — it scored nothing and moved nothing. */
  readonly reason: DiscardReason | null;
}

/**
 * Transient visual and scoring feedback for individual key presses.
 *
 * Separate from `PracticeSessionService` because the lifetimes are different:
 * the session accumulates an attempt that lasts minutes, while this holds what
 * happened in the last few hundred milliseconds and then forgets it. Mixing them
 * would mean the attempt record carried presentation timers.
 *
 * Timers are tracked and cleared on destroy — a pending flash that fires after the
 * practice view is gone would write to a signal nothing reads and keep the service
 * alive across navigations.
 */
@Injectable({ providedIn: 'root' })
export class PracticeFeedbackService {
  private nextId = 1;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  private readonly latestState = signal<HitFeedback | null>(null);
  private readonly correctFlashState = signal<readonly number[]>([]);
  private readonly wrongFlashState = signal<readonly number[]>([]);
  private readonly scoreState = signal(0);
  private readonly streakState = signal(0);
  private readonly bestStreakState = signal(0);

  /** The most recent press, or null once its toast has expired. */
  readonly latest = this.latestState.asReadonly();
  readonly correctFlash = this.correctFlashState.asReadonly();
  readonly wrongFlash = this.wrongFlashState.asReadonly();
  readonly score = this.scoreState.asReadonly();
  readonly streak = this.streakState.asReadonly();
  readonly bestStreak = this.bestStreakState.asReadonly();

  /** Shown next to the score once a run of correct notes is worth remarking on. */
  readonly showStreak = computed(() => this.streakState() >= 3);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.dispose());
  }

  /**
   * Record what the learner just played.
   *
   * @param expectedPitches what the cursor was waiting for, used to name the note
   *   they should have played. Empty is fine — the badge then just says "wrong note".
   * @param deviationMs how far from the due beat the press landed, when a beat was due.
   */
  register(
    midi: number,
    verdict: NoteVerdict,
    expectedPitches: readonly number[],
    deviationMs: number | null = null,
  ): void {
    // EARLY and LATE are right-note-wrong-moment. Painting them red would tell a
    // learner who found the correct key that they did not, which is the fastest way
    // to make them stop trusting the colour.
    const correct = verdict !== 'WRONG' && verdict !== 'MISSED';

    const feedback: HitFeedback = {
      id: this.nextId++,
      midi,
      verdict,
      correct,
      playedName: midiToName(midi),
      expectedName: correct ? null : this.nearestExpectedName(midi, expectedPitches),
      points: POINTS[verdict],
      deviationMs,
      reason: null,
    };

    this.latestState.set(feedback);
    this.scoreState.update((total) => total + feedback.points);

    if (correct) {
      this.streakState.update((run) => {
        const next = run + 1;
        if (next > this.bestStreakState()) this.bestStreakState.set(next);
        return next;
      });
    } else {
      this.streakState.set(0);
    }

    this.flash(midi, correct);
    this.expire(feedback.id);
  }

  /**
   * Tell the learner a press was declined, and why.
   *
   * Scores nothing and leaves the streak alone: a tap along with the count-in is
   * correct behaviour, and breaking a run for it would punish exactly the learner who
   * is keeping time. Only the toast fires — no key flash, no points, no cursor effect.
   */
  registerDiscard(
    midi: number,
    verdict: NoteVerdict,
    deviationMs: number | null,
    reason: DiscardReason,
  ): void {
    const feedback: HitFeedback = {
      id: this.nextId++,
      midi,
      verdict,
      correct: false,
      playedName: midiToName(midi),
      expectedName: null,
      points: 0,
      deviationMs,
      reason,
    };

    this.latestState.set(feedback);
    this.expire(feedback.id);
  }

  /** Clear everything for a new attempt. Score and streak restart with it. */
  reset(): void {
    this.clearTimers();
    this.latestState.set(null);
    this.correctFlashState.set([]);
    this.wrongFlashState.set([]);
    this.scoreState.set(0);
    this.streakState.set(0);
  }

  /**
   * Which expected note the learner most likely meant.
   *
   * The nearest by semitone rather than the first: on a chord the useful message is
   * "you were a semitone under the D", not the name of whichever voice happens to be
   * listed first.
   */
  private nearestExpectedName(
    midi: number,
    expectedPitches: readonly number[],
  ): string | null {
    if (expectedPitches.length === 0) return null;

    let best = expectedPitches[0];
    for (const pitch of expectedPitches) {
      if (Math.abs(pitch - midi) < Math.abs(best - midi)) best = pitch;
    }
    return midiToName(best);
  }

  private flash(midi: number, correct: boolean): void {
    const target = correct ? this.correctFlashState : this.wrongFlashState;
    const other = correct ? this.wrongFlashState : this.correctFlashState;

    // A key cannot be both at once: replaying a note correctly after getting it
    // wrong must clear the red, or the key stays red under the green.
    other.update((notes) => notes.filter((n) => n !== midi));
    target.update((notes) => (notes.includes(midi) ? notes : [...notes, midi]));

    this.after(FLASH_MS, () => {
      target.update((notes) => notes.filter((n) => n !== midi));
    });
  }

  /** Drop the toast, unless a newer press has already replaced it. */
  private expire(id: number): void {
    this.after(TOAST_MS, () => {
      if (this.latestState()?.id === id) this.latestState.set(null);
    });
  }

  private after(ms: number, run: () => void): void {
    const handle = setTimeout(() => {
      this.timers.delete(handle);
      run();
    }, ms);
    this.timers.add(handle);
  }

  private clearTimers(): void {
    for (const handle of this.timers) clearTimeout(handle);
    this.timers.clear();
  }

  private dispose(): void {
    this.clearTimers();
  }
}

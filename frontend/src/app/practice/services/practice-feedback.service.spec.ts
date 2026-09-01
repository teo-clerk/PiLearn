import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { PracticeFeedbackService } from './practice-feedback.service';

/**
 * Per-press feedback.
 *
 * What matters to a learner is that the colour and the message tell the truth about
 * what they just did, and that both go away again. A flash that never clears turns the
 * keyboard into a wall of colour within a bar; one that clears too early is gone before
 * they look up from their hands.
 */
describe('PracticeFeedbackService', () => {
  let feedback: PracticeFeedbackService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    feedback = TestBed.inject(PracticeFeedbackService);
  });

  it('flashes a correct note green and scores it', () => {
    feedback.register(60, 'CORRECT', [60]);

    expect(feedback.correctFlash()).toEqual([60]);
    expect(feedback.wrongFlash()).toEqual([]);
    expect(feedback.score()).toBe(100);
    expect(feedback.latest()?.correct).toBeTrue();
  });

  /**
   * Right note, wrong moment is still the right note. Painting it red would tell a
   * learner who found the correct key that they did not.
   */
  it('treats an early or late note as correct, worth fewer points', () => {
    feedback.register(60, 'LATE', [60]);

    expect(feedback.correctFlash()).toEqual([60]);
    expect(feedback.score()).toBe(50);
  });

  it('names the nearest expected note when the wrong key is played', () => {
    // C4 played; the step expects E4 and F#5. E4 is the near miss.
    feedback.register(60, 'WRONG', [64, 78]);

    const hit = feedback.latest();
    expect(hit?.correct).toBeFalse();
    expect(hit?.playedName).toBe('C4');
    expect(hit?.expectedName).toBe('E4');
    expect(feedback.wrongFlash()).toEqual([60]);
  });

  it('says only that it was wrong when nothing was expected', () => {
    feedback.register(60, 'WRONG', []);

    expect(feedback.latest()?.expectedName).toBeNull();
  });

  it('clears the flash and the toast on their own timers', fakeAsync(() => {
    feedback.register(60, 'CORRECT', [60]);

    tick(400);
    expect(feedback.correctFlash()).toEqual([]);
    expect(feedback.latest()).not.toBeNull();

    tick(400);
    expect(feedback.latest()).toBeNull();
  }));

  /** A key must never be lit red and green at once. */
  it('replaces a red flash with green when the note is corrected', () => {
    feedback.register(60, 'WRONG', [64]);
    feedback.register(60, 'CORRECT', [60]);

    expect(feedback.wrongFlash()).toEqual([]);
    expect(feedback.correctFlash()).toEqual([60]);
  });

  it('counts a streak and breaks it on a wrong note', () => {
    feedback.register(60, 'CORRECT', [60]);
    feedback.register(62, 'CORRECT', [62]);
    feedback.register(64, 'CORRECT', [64]);
    expect(feedback.streak()).toBe(3);
    expect(feedback.showStreak()).toBeTrue();

    feedback.register(99, 'WRONG', [65]);
    expect(feedback.streak()).toBe(0);
    expect(feedback.bestStreak()).toBe(3);
  });

  /** Every press gets a new id, or the CSS animation would only ever play once. */
  it('gives each press a distinct id even for the same key', () => {
    feedback.register(60, 'CORRECT', [60]);
    const first = feedback.latest()?.id;
    feedback.register(60, 'CORRECT', [60]);

    expect(feedback.latest()?.id).not.toBe(first!);
  });

  it('carries the measured deviation on a scored press', () => {
    feedback.register(60, 'EARLY', [60], -240);

    expect(feedback.latest()?.deviationMs).toBe(-240);
    expect(feedback.latest()?.reason).toBeNull();
  });

  // ── Declined presses ───────────────────────────────────────────────────────

  it('shows a declined press without scoring it', () => {
    feedback.registerDiscard(60, 'EARLY', -3200, 'COUNT_IN');

    const hit = feedback.latest();
    expect(hit?.reason).toBe('COUNT_IN');
    expect(hit?.points).toBe(0);
    expect(hit?.deviationMs).toBe(-3200);
    expect(feedback.score()).toBe(0);
    // No key flash either: the press did nothing, and lighting the key would say otherwise.
    expect(feedback.correctFlash()).toEqual([]);
    expect(feedback.wrongFlash()).toEqual([]);
  });

  /**
   * A tap along with the count-in is correct behaviour. Breaking a loop-pass streak
   * for it would punish exactly the learner who is keeping time.
   */
  it('leaves the streak alone when a press is declined', () => {
    feedback.register(60, 'CORRECT', [60]);
    feedback.register(62, 'CORRECT', [62]);
    expect(feedback.streak()).toBe(2);

    feedback.registerDiscard(64, 'LATE', 900, 'OFF_BEAT');

    expect(feedback.streak()).toBe(2);
    expect(feedback.score()).toBe(200);
  });

  it('expires a declined press like any other toast', fakeAsync(() => {
    feedback.registerDiscard(60, 'EARLY', null, 'DUPLICATE');
    expect(feedback.latest()).not.toBeNull();

    tick(800);
    expect(feedback.latest()).toBeNull();
  }));

  it('starts from zero again on reset', fakeAsync(() => {
    feedback.register(60, 'CORRECT', [60]);
    feedback.reset();

    expect(feedback.score()).toBe(0);
    expect(feedback.streak()).toBe(0);
    expect(feedback.latest()).toBeNull();
    expect(feedback.correctFlash()).toEqual([]);
    // Pending timers were cancelled, so nothing fires late into the next attempt.
    tick(1000);
    expect(feedback.score()).toBe(0);
  }));
});

import { TestBed } from '@angular/core/testing';
import { AlignmentCursorService } from './alignment-cursor.service';
import { WaitGateService } from './wait-gate.service';

/**
 * Playing a chord, which nobody does on one millisecond.
 *
 * A chord and the note after it are often adjacent alignment steps a few ticks apart,
 * and a learner rolling into that next note — or simply playing a melody note with the
 * chord under it — presses it before the gate has moved. That press used to be thrown
 * away twice over: scored WRONG at the moment it happened, and then demanded again a
 * few milliseconds later when its own step armed. Measured on a real score: 100% → 80%
 * accuracy for a correctly played bar, and a note the learner had already played still
 * highlighted as outstanding.
 *
 * The gate therefore remembers what was played very recently, and credits a step with
 * anything it wanted that has just been heard.
 */
describe('WaitGateService chord tolerance', () => {
  let gate: WaitGateService;

  /** The step the cursor is parked on. Swapped between arms, as a real cursor does. */
  let stepPitches: number[];
  let stepHands: ('LEFT' | 'RIGHT')[];

  beforeEach(() => {
    stepPitches = [60, 64];
    stepHands = ['LEFT', 'RIGHT'];

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            expectedPitches: () => stepPitches,
            expectedPitchesForHand: (hand: 'LEFT' | 'RIGHT') =>
              stepPitches.filter((_, i) => stepHands[i] === hand),
          },
        },
      ],
    });

    gate = TestBed.inject(WaitGateService);
  });

  it('still needs every note of the chord before it opens', () => {
    gate.arm('BOTH', 0);

    expect(gate.register(60, 0)).toBeFalse();
    expect(gate.register(64, 10)).toBeTrue();
  });

  /** The reported failure. */
  it('credits a note that was played just before its step arrived', () => {
    gate.arm('BOTH', 0);
    // 67 belongs to the NEXT step; the learner rolled into it early.
    gate.register(67, 20);

    stepPitches = [67];
    stepHands = ['RIGHT'];
    gate.arm('BOTH', 30);

    expect(gate.remaining()).toEqual([]);
    expect(gate.isComplete()).toBeTrue();
  });

  it('does not credit a note played longer ago than the window', () => {
    gate.arm('BOTH', 0);
    gate.register(67, 0);

    stepPitches = [67];
    stepHands = ['RIGHT'];
    gate.arm('BOTH', 5_000);

    expect(gate.remaining()).toEqual([67]);
    expect(gate.isComplete()).toBeFalse();
  });

  /**
   * One press, one step. A repeated note — extremely common — must still be played
   * once per step, or a single tap would run the cursor through the whole run of them.
   */
  it('spends a carried note on one step only', () => {
    gate.arm('BOTH', 0);
    gate.register(67, 10);

    stepPitches = [67];
    stepHands = ['RIGHT'];
    gate.arm('BOTH', 20);
    expect(gate.isComplete()).toBeTrue();

    gate.arm('BOTH', 30);
    expect(gate.remaining()).toEqual([67]);
  });

  /** A note that was consumed by the step it was played for is not also carried. */
  it('does not carry a note the current step already used', () => {
    gate.arm('BOTH', 0);
    gate.register(60, 0);
    gate.register(64, 10);

    stepPitches = [60, 64];
    stepHands = ['LEFT', 'RIGHT'];
    gate.arm('BOTH', 20);

    expect(gate.remaining()).toEqual([60, 64]);
  });

  /**
   * The hand filter has to survive the carry. Practising the left hand alone, a right
   * hand note played early is not part of this exercise at all, and crediting it would
   * walk the cursor past bars the learner never touched.
   */
  it('carries nothing the practising hand was not asked for', () => {
    stepPitches = [60, 64];
    stepHands = ['LEFT', 'RIGHT'];
    gate.arm('LEFT', 0);
    gate.register(64, 10);

    stepPitches = [64];
    stepHands = ['RIGHT'];
    gate.arm('LEFT', 20);

    // A right-hand-only step is a rest for this exercise, not a satisfied one.
    expect(gate.isEmptyStep()).toBeTrue();
    expect(gate.isComplete()).toBeFalse();
  });

  it('forgets everything on reset, so a new attempt starts owing every note', () => {
    gate.arm('BOTH', 0);
    gate.register(67, 10);
    gate.reset();

    stepPitches = [67];
    stepHands = ['RIGHT'];
    gate.arm('BOTH', 20);

    expect(gate.remaining()).toEqual([67]);
  });
});

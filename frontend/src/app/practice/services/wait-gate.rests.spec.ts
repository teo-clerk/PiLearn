import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlignmentCursorService } from './alignment-cursor.service';
import { WaitGateService } from './wait-gate.service';

/**
 * Rests, when only one hand is practising.
 *
 * Practising the left hand over bars where the left hand is silent used to hang the
 * exercise forever: the gate was armed with an empty pitch set, no key could satisfy
 * it, and the cursor never moved. Live accuracy read 100% the whole time — with no
 * notes played there is nothing to be wrong — so it looked like it was working.
 */
describe('WaitGateService rests', () => {
  let gate: WaitGateService;

  const bothHands = signal<readonly number[]>([]);
  const leftHand = signal<readonly number[]>([]);

  beforeEach(() => {
    bothHands.set([]);
    leftHand.set([]);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            expectedPitches: bothHands.asReadonly(),
            expectedPitchesForHand: (hand: 'LEFT' | 'RIGHT') =>
              hand === 'LEFT' ? [...leftHand()] : [],
          },
        },
      ],
    });
    gate = TestBed.inject(WaitGateService);
  });

  /** The distinction the fix turns on. */
  it('does not call an unarmed gate an empty step', () => {
    expect(gate.isEmptyStep()).toBeFalse();
  });

  it('reports a step with nothing for this hand as an empty step', () => {
    bothHands.set([72]);   // the right hand is playing
    leftHand.set([]);      // the left hand rests

    gate.arm('LEFT');

    expect(gate.isEmptyStep()).toBeTrue();
    // Still not "complete": completing it would be a lie, and the caller advances on
    // `isEmptyStep` instead. This is what keeps the cursor from running through every
    // rest in the piece when nothing is being practised.
    expect(gate.isComplete()).toBeFalse();
  });

  it('reports a step that does have notes for this hand as not empty', () => {
    leftHand.set([48, 52]);

    gate.arm('LEFT');

    expect(gate.isEmptyStep()).toBeFalse();
    expect(gate.remaining()).toEqual([48, 52]);
  });

  it('forgets it was armed on reset', () => {
    leftHand.set([]);
    gate.arm('LEFT');
    expect(gate.isEmptyStep()).toBeTrue();

    gate.reset();

    expect(gate.isEmptyStep()).toBeFalse();
  });

  it('still completes a chord only when every note has sounded', () => {
    leftHand.set([48, 52, 55]);
    gate.arm('LEFT');

    expect(gate.register(48)).toBeFalse();
    expect(gate.register(52)).toBeFalse();
    expect(gate.register(55)).toBeTrue();
    expect(gate.isEmptyStep()).toBeFalse();
  });
});

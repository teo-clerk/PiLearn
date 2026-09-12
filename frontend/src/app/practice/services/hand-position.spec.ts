import type { TimelineStep } from '../../core/score/score-document.model';
import { EMPTY_HOME_POSITION, homePositionFor, homePositionHint } from './hand-position';

/**
 * Where the hand goes before the first note.
 *
 * A learner facing 88 keys and a stage called "Right hand with accompaniment" has no
 * idea where to put their hand. The score knows: it is wherever the first bar sits.
 * No finger numbers are guessed — the documents carry none, and a wrong thumb is worse
 * than no thumb.
 */
describe('homePositionFor', () => {
  type Note = [midi: number, hand: 'RIGHT' | 'LEFT'];

  function step(index: number, measureIndex: number, notes: Note[]): TimelineStep {
    return {
      index,
      measure_index: measureIndex,
      pitches: notes.map(([midi]) => midi),
      hands: notes.map(([, hand]) => hand),
      note_ids: notes.map((_, i) => `n${index}-${i}`),
    } as unknown as TimelineStep;
  }

  /** Bar 1: right hand D5 E5 F5 over a left-hand D3. Bar 2: the right hand climbs to A5. */
  const steps = [
    step(0, 0, [[74, 'RIGHT'], [50, 'LEFT']]),
    step(1, 0, [[76, 'RIGHT']]),
    step(2, 0, [[77, 'RIGHT']]),
    step(3, 1, [[81, 'RIGHT'], [55, 'LEFT']]),
  ];

  it('places the practising hand on its opening bar', () => {
    const home = homePositionFor(steps, 'RIGHT', 'FLOW');

    expect(home.left).toBeNull();
    expect(home.right).toEqual({
      hand: 'RIGHT', lowest: 74, highest: 77, firstPitches: [74], thumbPitch: null,
    });
  });

  it('places both hands on a hands-together stage', () => {
    const home = homePositionFor(steps, 'BOTH', 'WAIT');

    expect(home.left?.lowest).toBe(50);
    expect(home.left?.highest).toBe(50);
    expect(home.right?.lowest).toBe(74);
    expect(home.right?.highest).toBe(77);
  });

  it('shows nothing on a rhythm stage, where any key is the right key', () => {
    expect(homePositionFor(steps, 'BOTH', 'RHYTHM')).toBe(EMPTY_HOME_POSITION);
  });

  it('shows nothing for a chunk with no notes', () => {
    expect(homePositionFor([], 'BOTH', 'FLOW')).toBe(EMPTY_HOME_POSITION);
  });

  it('finds a hand that rests through the opening at its first entry', () => {
    const lateLeft = [
      step(0, 0, [[74, 'RIGHT']]),
      step(1, 1, [[55, 'LEFT'], [76, 'RIGHT']]),
    ];

    const home = homePositionFor(lateLeft, 'BOTH', 'FLOW');

    expect(home.left).toEqual({
      hand: 'LEFT', lowest: 55, highest: 55, firstPitches: [55], thumbPitch: null,
    });
  });

  it('leaves a hand that never plays without a position', () => {
    const rightOnly = [step(0, 0, [[74, 'RIGHT']]), step(1, 1, [[76, 'RIGHT']])];

    expect(homePositionFor(rightOnly, 'BOTH', 'FLOW').left).toBeNull();
  });

  /** An opening bar that spans two octaves is a run; the hand starts where it starts. */
  it('collapses an opening wider than a hand to its first notes', () => {
    const run = [
      step(0, 0, [[60, 'RIGHT'], [64, 'RIGHT']]),
      step(1, 0, [[72, 'RIGHT']]),
      step(2, 0, [[79, 'RIGHT']]),
    ];

    const home = homePositionFor(run, 'RIGHT', 'FLOW');

    expect(home.right?.lowest).toBe(60);
    expect(home.right?.highest).toBe(64);
    expect(home.right?.firstPitches).toEqual([60, 64]);
  });

  it('marks the thumb only when the score says where it is', () => {
    const fingered = homePositionFor(steps, 'RIGHT', 'FLOW', {
      fingerFor: (id) => (id === 'n0-0' ? 1 : null),
    });
    const unfingered = homePositionFor(steps, 'RIGHT', 'FLOW');

    expect(fingered.right?.thumbPitch).toBe(74);
    expect(unfingered.right?.thumbPitch).toBeNull();
  });

  it('describes one hand as where to start and what it covers', () => {
    expect(homePositionHint(homePositionFor(steps, 'RIGHT', 'FLOW'))).toBe(
      'Start on D5 · right hand covers D5–F5',
    );
  });

  it('describes both hands by their zones', () => {
    expect(homePositionHint(homePositionFor(steps, 'BOTH', 'FLOW'))).toBe(
      'Left hand D3 · right hand D5–F5',
    );
  });

  it('says nothing when there is nothing to say', () => {
    expect(homePositionHint(EMPTY_HOME_POSITION)).toBe('');
  });
});

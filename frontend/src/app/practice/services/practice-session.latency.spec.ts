import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import {
  PERFECT_WINDOW_MS,
  RELAXED_PERFECT_WINDOW_MS,
  PracticeSessionService,
} from './practice-session.service';

/**
 * Timing tolerance, by how the learner is playing.
 *
 * A hardware key closes a contact and reports it. A computer keyboard goes through the
 * OS key-repeat filter and the browser event loop first, and a finger on a touchscreen
 * adds another frame or two on top of that. Scoring all three against the same window is
 * not fairness — it is a handicap applied to whoever has no piano. Live testing on QWERTY
 * produced 50-point EARLY and LATE verdicts on presses that sounded, and felt, on the
 * beat, and a 100-point run was effectively unreachable.
 */
describe('PracticeSessionService timing tolerance', () => {
  let session: PracticeSessionService;

  const pitches = signal<readonly number[]>([60]);

  function stage(mode: 'FLOW' | 'RHYTHM'): RoadmapStage {
    return {
      handMode: 'BOTH', tempoBpm: 60, mode, label: mode,
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 2,
      criterion: {
        minPitchAccuracy: 0.9, maxTimingRmsMs: 400,
        consecutiveCleanRuns: 1, maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  function load(mode: 'FLOW' | 'RHYTHM'): void {
    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 1,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 1, estimatedMinutes: 2,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 0, measureCount: 1,
        difficulty: 3, label: 'Bar 1', startTempoBpm: 60, stages: [stage(mode)],
      }],
    } as Roadmap);
    session.startAttempt(0);
  }

  beforeEach(() => {
    pitches.set([60]);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            expectedPitches: pitches.asReadonly(),
            expectedPitchesForHand: () => pitches(),
            currentMeasure: () => 0,
            isPitchExpectedNearby: () => false,
            isAtLastStep: () => true,
            next: () => undefined,
            jumpToMeasure: () => undefined,
          },
        },
      ],
    });
    session = TestBed.inject(PracticeSessionService);
  });

  /** 260 ms out: inside the relaxed window, outside the hardware one. */
  const LATE_BY = 260;

  it('marks a QWERTY press inside the relaxed window as correct', () => {
    load('FLOW');
    session.setInputProfile('QWERTY');
    expect(session.recordNote(60, LATE_BY, 0)).toBe('CORRECT');
  });

  it('marks the identical press on a touchscreen as correct too', () => {
    load('FLOW');
    session.setInputProfile('TOUCH');
    expect(session.recordNote(60, LATE_BY, 0)).toBe('CORRECT');
  });

  /**
   * MIDI keeps the tighter window. Widening it for hardware fixes nothing that was
   * reported and would quietly lower the bar on the one input that can actually measure
   * a performance.
   */
  it('holds hardware MIDI to the tighter window', () => {
    load('FLOW');
    session.setInputProfile('MIDI');
    expect(session.recordNote(60, LATE_BY, 0)).toBe('LATE');
  });

  it('still calls a genuinely late note late, on any input', () => {
    load('FLOW');
    session.setInputProfile('QWERTY');
    expect(session.recordNote(60, RELAXED_PERFECT_WINDOW_MS + 60, 0)).toBe('LATE');
  });

  it('exposes the window it is currently using', () => {
    session.setInputProfile('MIDI');
    expect(session.perfectWindowMs()).toBe(PERFECT_WINDOW_MS);

    session.setInputProfile('QWERTY');
    expect(session.perfectWindowMs()).toBe(RELAXED_PERFECT_WINDOW_MS);
  });

  /**
   * Rhythm is the mode the report was written from: it scores timing alone, so the
   * window is not part of the grade, it IS the grade.
   */
  it('applies the same tolerance to a rhythm tap', () => {
    load('RHYTHM');

    session.setInputProfile('QWERTY');
    expect(session.recordNote(60, LATE_BY, 0)).toBe('CORRECT');

    session.setInputProfile('MIDI');
    expect(session.recordNote(60, LATE_BY, 0)).toBe('LATE');
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { CountInStateService } from './count-in-state.service';
import { PracticeFeedbackService } from './practice-feedback.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * Taps during the count-in.
 *
 * Every press in that window is measured against the chunk's first beat, seconds away,
 * and used to be dropped with no trace: the key sounded, nothing else reacted, and the
 * learner read it as a broken instrument. A declined press now says why. The last
 * GOOD_WINDOW_MS before beat 1 still scores — anticipating the first beat is playing,
 * not jumping the gun.
 */
describe('PracticeSessionService count-in guard', () => {
  let session: PracticeSessionService;
  let feedback: PracticeFeedbackService;
  let countIn: CountInStateService;

  const pitches = signal<readonly number[]>([60]);

  function stage(mode: 'WAIT' | 'FLOW' | 'RHYTHM'): RoadmapStage {
    return {
      handMode: 'BOTH', tempoBpm: 60, mode, label: mode,
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0.95, maxTimingRmsMs: 0, consecutiveCleanRuns: 2,
        maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  function load(mode: 'WAIT' | 'FLOW' | 'RHYTHM'): void {
    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 2,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 1, estimatedMinutes: 5,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 1, measureCount: 2,
        difficulty: 3, label: 'Bars 1-2', startTempoBpm: 60, stages: [stage(mode)],
      }],
    } as Roadmap);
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
    feedback = TestBed.inject(PracticeFeedbackService);
    countIn = TestBed.inject(CountInStateService);
    countIn.setCountingIn(false);
  });

  afterEach(() => countIn.setCountingIn(false));

  it('declines a tap during the count-in, visibly, and records nothing', () => {
    load('RHYTHM');
    session.startAttempt(0);
    countIn.setCountingIn(true);

    // Beat 1 is due at 5000ms; a tap at 200ms is a tap along with the count-in.
    expect(session.recordNote(60, 200, 5000)).toBe('EARLY');

    expect(session.played().length).toBe(0);
    expect(feedback.score()).toBe(0);
    expect(feedback.latest()?.reason).toBe('COUNT_IN');
    expect(feedback.latest()?.points).toBe(0);
  });

  it('lets an anticipation of beat 1 through the guard and scores it once', () => {
    load('RHYTHM');
    session.startAttempt(0);
    countIn.setCountingIn(true);

    // 300ms early: inside GOOD_WINDOW_MS, inside the relaxed perfect window.
    expect(session.recordNote(60, 4700, 5000)).toBe('CORRECT');
    expect(session.played().length).toBe(1);
    expect(feedback.latest()?.reason).toBeNull();

    // Beat 1 is spent; the same beat pressed again after the count-in is a duplicate.
    countIn.setCountingIn(false);
    expect(session.recordNote(60, 5000, 5000)).toBe('CORRECT');
    expect(session.played().length).toBe(1);
    expect(feedback.latest()?.reason).toBe('DUPLICATE');
  });

  it('declines a count-in tap with no due beat at all', () => {
    load('RHYTHM');
    session.startAttempt(0);
    countIn.setCountingIn(true);

    expect(session.recordNote(60, 200, null)).toBe('EARLY');
    expect(session.played().length).toBe(0);
    expect(feedback.latest()?.reason).toBe('COUNT_IN');
  });

  it('never hands out a free CORRECT when a rhythm stage has nothing due', () => {
    load('RHYTHM');
    session.startAttempt(0);

    // No count-in and no onset: the transport is not laid out. Scoring this CORRECT
    // used to award a flat 100% for mashing keys in that window.
    expect(session.recordNote(60, 200, null)).toBe('EARLY');
    expect(session.played().length).toBe(0);
    expect(feedback.score()).toBe(0);
    expect(feedback.latest()?.reason).toBe('COUNT_IN');
  });

  it('guards FLOW attempts through their count-in too', () => {
    load('FLOW');
    session.startAttempt(0);
    countIn.setCountingIn(true);

    expect(session.recordNote(60, 200, 5000)).toBe('EARLY');
    expect(session.played().length).toBe(0);
    expect(feedback.latest()?.reason).toBe('COUNT_IN');

    countIn.setCountingIn(false);
    expect(session.recordNote(60, 5000, 5000)).toBe('CORRECT');
    expect(session.played().length).toBe(1);
    expect(feedback.latest()?.reason).toBeNull();
  });

  it('does not touch the streak when a press is declined', () => {
    load('RHYTHM');
    session.startAttempt(0);

    session.recordNote(60, 1000, 1000);
    expect(feedback.streak()).toBe(1);

    countIn.setCountingIn(true);
    session.recordNote(60, 1200, 8000);

    expect(feedback.latest()?.reason).toBe('COUNT_IN');
    expect(feedback.streak()).toBe(1);
  });
});

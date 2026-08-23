import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * Choosing a hand in the rhythm warm-up.
 *
 * The rhythm stage is generated as `handMode: "BOTH"` because tapping a pulse involves
 * no hands in particular — but the learner reasonably wants to tap the left hand's rhythm
 * on its own, which is a different rhythm. The selector was effectively locked: hand mode
 * came straight off the stage, and pressing "Left" jumped to the chunk's hands-separate
 * WAIT stage instead, leaving rhythm practice altogether.
 *
 * The override is per stage and deliberately not persisted: the next stage's hand mode is
 * a property of the exercise, and inheriting a rhythm choice into it would silently score
 * a hands-together drill against one hand.
 */
describe('PracticeSessionService rhythm hand selection', () => {
  let session: PracticeSessionService;

  const pitches = signal<readonly number[]>([60]);

  function stage(mode: 'RHYTHM' | 'WAIT', handMode: 'BOTH' | 'LEFT' | 'RIGHT'): RoadmapStage {
    return {
      handMode, tempoBpm: 60, mode, label: mode,
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 2,
      criterion: {
        minPitchAccuracy: 0.9, maxTimingRmsMs: 400,
        consecutiveCleanRuns: 1, maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  beforeEach(() => {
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

    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 1,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 3, estimatedMinutes: 6,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 0, measureCount: 1,
        difficulty: 3, label: 'Bar 1', startTempoBpm: 60,
        stages: [stage('RHYTHM', 'BOTH'), stage('WAIT', 'RIGHT'), stage('WAIT', 'BOTH')],
      }],
    } as Roadmap);
  });

  it('starts the rhythm stage on both hands', () => {
    expect(session.practiceMode()).toBe('RHYTHM');
    expect(session.handMode()).toBe('BOTH');
  });

  it('lets the learner tap one hand without leaving the rhythm stage', () => {
    session.setRhythmHand('LEFT');

    expect(session.handMode()).toBe('LEFT');
    expect(session.practiceMode()).toBe('RHYTHM');
    expect(session.currentStage()?.globalIndex).toBe(0);
  });

  it('offers every hand on a rhythm stage, whatever else the chunk contains', () => {
    expect(session.rhythmHandSelectable()).toBeTrue();
  });

  /** A pitched stage still owns its own hand mode — the override must not leak into it. */
  it('does not carry the choice into the next stage', () => {
    session.setRhythmHand('LEFT');
    session.nextStage();

    expect(session.practiceMode()).toBe('WAIT');
    expect(session.handMode()).toBe('RIGHT');
    expect(session.rhythmHandSelectable()).toBeFalse();
  });

  /** Coming back to the rhythm stage starts from both hands again, not from last time. */
  it('resets to both hands when the stage is re-entered', () => {
    session.setRhythmHand('RIGHT');
    session.nextStage();
    session.previousStage();

    expect(session.handMode()).toBe('BOTH');
  });

  it('ignores a hand override on a stage that is not a rhythm stage', () => {
    session.goToStage(2);
    session.setRhythmHand('LEFT');

    expect(session.handMode()).toBe('BOTH');
  });
});

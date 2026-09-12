import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage, TimelineStep } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * What an exercise that asks for nothing is worth.
 *
 * A chunk can be entirely rests for the hand being practised — a left-hand stage over
 * bars the left hand sits out. The wait gate correctly walks straight through it and
 * the stage completes on its own, and the learner was then shown 0% and a RETRY for a
 * passage in which they made no mistake, because the only expected-note count the
 * scorer would accept was at least one. Playing nothing against one imaginary note is
 * zero correct out of one.
 *
 * Nothing asked, nothing wrong: 100%.
 */
describe('PracticeSessionService scoring an empty chunk', () => {
  let session: PracticeSessionService;
  /** What the chunk asks for; empty unless a test says otherwise. */
  let steps: TimelineStep[];

  function stage(): RoadmapStage {
    return {
      handMode: 'LEFT', tempoBpm: 60, mode: 'WAIT', label: 'Left',
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0.95,
        maxTimingRmsMs: 0,
        consecutiveCleanRuns: 2,
        maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  beforeEach(() => {
    steps = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            expectedPitches: () => [],
            expectedPitchesForHand: () => [],
            currentMeasure: () => 0,
            isPitchExpectedNearby: () => false,
            isAtLastStep: () => true,
            next: () => undefined,
            jumpToMeasure: () => undefined,
            reset: () => undefined,
            stepsInRange: () => steps,
          },
        },
      ],
    });

    session = TestBed.inject(PracticeSessionService);
    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 2,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 1, estimatedMinutes: 5,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 1, measureCount: 2,
        difficulty: 3, label: 'Bars 1-2', startTempoBpm: 60, stages: [stage()],
      }],
    } as Roadmap);
  });

  it('scores an attempt with nothing to play as 100%, not 0%', () => {
    session.startAttempt(0);

    const result = session.finishAttempt(1000);

    expect(result.pitchAccuracy).toBe(1);
  });

  /**
   * The consequence that made this worth fixing. A stage the learner cannot fail was
   * being marked RETRY, and at an accuracy far under the criterion it was one rung from
   * STEP_DOWN — dropping the tempo of the next exercise over a passage of rests.
   */
  it('passes that attempt, so an exercise of rests does not block the ladder', () => {
    session.startAttempt(0);

    const result = session.finishAttempt(1000);

    expect(result.verdict).toBe('PASS');
    expect(session.consecutivePasses()).toBe(1);
  });

  /** A real note count still divides by itself; this is not a blanket amnesty. */
  it('still scores a chunk that did ask for notes', () => {
    steps = [48, 50, 52, 53].map(
      (midi, index) =>
        ({ index, measure_index: 0, pitches: [midi], hands: ['LEFT'] }) as unknown as TimelineStep,
    );
    session.startAttempt(0);

    const result = session.finishAttempt(1000);

    expect(result.notesExpected).toBe(4);
    expect(result.pitchAccuracy).toBe(0);
  });
});

import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapChunk, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';
import { WaitGateService } from './wait-gate.service';

/**
 * What happens to an attempt nobody finished.
 *
 * This service is application scoped and outlives the practice screen. Leaving
 * mid-attempt used to strand `isPlaying` at true for the rest of the browser session,
 * and the surface reopened with every control disabled: Play replaced by a Stop for a
 * run that was not running, the hands, the tempo and both chunk arrows all greyed out
 * because each of them is bound to `isPlaying()`.
 */
describe('PracticeSessionService attempt lifecycle', () => {
  let session: PracticeSessionService;
  let gate: WaitGateService;

  function stage(handMode: 'LEFT' | 'RIGHT' | 'BOTH'): RoadmapStage {
    return {
      handMode,
      tempoBpm: 60,
      mode: 'WAIT',
      label: handMode,
      showNoteNames: false,
      guideOpposingHand: false,
      estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0.95,
        maxTimingRmsMs: 0,
        consecutiveCleanRuns: 2,
        maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  const chunk = {
    ordinal: 0,
    startMeasure: 0,
    endMeasure: 1,
    measureCount: 2,
    difficulty: 3,
    label: 'Bars 1-2',
    startTempoBpm: 60,
    stages: [stage('RIGHT'), stage('BOTH')],
  } as RoadmapChunk;

  const roadmap = {
    scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 2,
    targetTempoBpm: 100, globalGrade: 3, totalStages: 2, estimatedMinutes: 10,
    estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
    chunks: [chunk],
  } as Roadmap;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            jumpToMeasure: () => undefined,
            expectedPitches: () => [60],
            expectedPitchesForHand: () => [60],
            currentMeasure: () => 0,
            isPitchExpectedNearby: () => false,
            isAtLastStep: () => false,
            next: () => undefined,
            reset: () => undefined,
            stepsInRange: () => [],
          },
        },
      ],
    });

    session = TestBed.inject(PracticeSessionService);
    gate = TestBed.inject(WaitGateService);
    session.loadRoadmap(roadmap);
  });

  it('reports the attempt as over so the surface reopens with a Play button', () => {
    session.startAttempt(0);
    expect(session.isPlaying()).toBeTrue();

    session.abandonAttempt();

    expect(session.isPlaying()).toBeFalse();
  });

  it('drops the notes played, so they cannot be counted into a later run', () => {
    session.startAttempt(0);
    session.recordNote(60, 100, null);
    expect(session.played().length).toBe(1);

    session.abandonAttempt();

    expect(session.played()).toEqual([]);
  });

  /**
   * Not scored. A learner who navigated away did not complete a run, and writing a
   * result plus a progress checkpoint for it would put a grade they never earned into
   * their history — and, with a bad accuracy, could step their tempo back down.
   */
  it('records no result and no pass', () => {
    session.startAttempt(0);
    session.recordNote(60, 100, null);

    session.abandonAttempt();

    expect(session.lastResult()).toBeNull();
    expect(session.consecutivePasses()).toBe(0);
    expect(session.attemptCount()).toBe(0);
  });

  it('disarms the wait gate, which is otherwise left pointing at a detached cursor', () => {
    session.startAttempt(0);
    expect(gate.remaining().length).toBeGreaterThan(0);

    session.abandonAttempt();

    expect(gate.remaining()).toEqual([]);
    expect(gate.isEmptyStep()).toBeFalse();
  });

  /**
   * The end-of-chunk flag is what fires the summary. Left set, the next mount scored an
   * attempt that had not happened the moment it began playing.
   */
  it('clears the end-of-chunk flag', () => {
    session.startAttempt(0);
    session.abandonAttempt();

    expect(session.waitChunkComplete()).toBeFalse();
  });
});

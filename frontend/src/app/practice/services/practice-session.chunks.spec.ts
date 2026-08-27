import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapChunk, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';
import { WaitGateService } from './wait-gate.service';

/**
 * Moving between exercises.
 *
 * Before this existed the roadmap could only be walked one stage at a time, so a
 * learner on exercise 1 of 6 had no way to look at exercise 4 short of clearing
 * everything in between. What matters is that jumping lands on the FIRST stage of the
 * target chunk — dropping someone into the final tempo rung of bars they have never
 * played is not a shortcut, it is a wall.
 */
describe('PracticeSessionService chunk navigation', () => {
  let session: PracticeSessionService;
  let jumped: number[];

  function stage(tempoBpm: number, handMode: 'LEFT' | 'RIGHT' | 'BOTH'): RoadmapStage {
    return {
      handMode,
      tempoBpm,
      mode: 'FLOW',
      label: `${handMode} ${tempoBpm}`,
      showNoteNames: false,
      guideOpposingHand: false,
      estimatedMinutes: 5,
      criterion: { pitchAccuracy: 0.95, timingAccuracy: 0.9, consecutiveCleanRuns: 2 },
    } as unknown as RoadmapStage;
  }

  function chunk(ordinal: number, startMeasure: number, stages: RoadmapStage[]): RoadmapChunk {
    return {
      ordinal,
      startMeasure,
      endMeasure: startMeasure + 1,
      measureCount: 2,
      difficulty: 3,
      label: `Bars ${startMeasure + 1}-${startMeasure + 2}`,
      startTempoBpm: 60,
      stages,
    };
  }

  const roadmap = {
    scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 6,
    targetTempoBpm: 100, globalGrade: 3, totalStages: 6, estimatedMinutes: 30,
    estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
    chunks: [
      chunk(0, 0, [stage(40, 'RIGHT'), stage(60, 'BOTH')]),
      chunk(1, 2, [stage(40, 'RIGHT'), stage(60, 'BOTH')]),
      chunk(2, 4, [stage(40, 'RIGHT'), stage(60, 'BOTH')]),
    ],
  } as Roadmap;

  beforeEach(() => {
    jumped = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            jumpToMeasure: (m: number) => jumped.push(m),
            expectedPitches: () => [],
            expectedPitchesForHand: () => [],
            currentMeasure: () => 0,
            isPitchExpectedNearby: () => false,
            isAtLastStep: () => false,
            next: () => undefined,
          },
        },
        {
          provide: WaitGateService,
          useValue: {
            arm: () => undefined, reset: () => undefined, register: () => false,
            registerAnyKey: () => false, remaining: () => [],
          },
        },
      ],
    });
    session = TestBed.inject(PracticeSessionService);
    session.loadRoadmap(roadmap);
  });

  it('starts on the first exercise with no previous to go to', () => {
    expect(session.chunkIndex()).toBe(0);
    expect(session.hasPreviousChunk()).toBeFalse();
    expect(session.hasNextChunk()).toBeTrue();
  });

  it('lands on the first stage of the next exercise, not a later one', () => {
    session.nextStage();
    expect(session.stageInChunk()).toBe(2);

    session.nextChunk();

    expect(session.chunkIndex()).toBe(1);
    expect(session.stageInChunk()).toBe(1);
    expect(session.currentStage()?.stage.tempoBpm).toBe(40);
  });

  it('moves the cursor to the bars of the exercise it jumped to', () => {
    jumped.length = 0;

    session.goToChunkIndex(2);

    expect(jumped.at(-1)).toBe(4);
    expect(session.currentChunk()?.ordinal).toBe(2);
  });

  it('reports position within the exercise', () => {
    expect(session.stagesInChunk()).toBe(2);
    expect(session.stageInChunk()).toBe(1);
    session.nextStage();
    expect(session.stageInChunk()).toBe(2);
  });

  it('does nothing at either end rather than wrapping around', () => {
    session.previousChunk();
    expect(session.chunkIndex()).toBe(0);

    session.goToChunkIndex(2);
    session.nextChunk();
    expect(session.chunkIndex()).toBe(2);
    expect(session.hasNextChunk()).toBeFalse();

    session.goToChunkIndex(99);
    expect(session.chunkIndex()).toBe(2);
  });
});

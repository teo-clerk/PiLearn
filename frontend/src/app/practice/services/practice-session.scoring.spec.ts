import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';
import { WaitGateService } from './wait-gate.service';

/**
 * What a note is worth, and when timing is allowed to count against it.
 *
 * These cover a bug that made the app disagree with itself about the same performance:
 * clicking a key scored 100% because the caller passed no expected onset at all, while
 * playing the identical note on the computer keyboard scored 0% because the caller
 * compared a transport clock that was not running against an onset taken from the
 * document's own timeline. Wait-for-Me was worst hit — it has no transport by design,
 * so every correct note was several seconds "early".
 */
describe('PracticeSessionService scoring', () => {
  let session: PracticeSessionService;

  const pitches = signal<readonly number[]>([60]);
  const handPitches = signal<readonly number[]>([60]);

  function stage(mode: 'WAIT' | 'FLOW'): RoadmapStage {
    return {
      handMode: 'BOTH', tempoBpm: 60, mode, label: mode,
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0.95, maxTimingRmsMs: 0, consecutiveCleanRuns: 2, maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  function load(mode: 'WAIT' | 'FLOW'): void {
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
    handPitches.set([60]);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            expectedPitches: pitches.asReadonly(),
            expectedPitchesForHand: () => handPitches(),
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

  /** The reported bug, exactly: a correct pitch, played "late", in Wait-for-Me. */
  it('scores a matching pitch CORRECT in WAIT mode however late it lands', () => {
    load('WAIT');
    session.startAttempt(0);

    // 9 seconds after the notated onset — meaningless in a mode with no transport.
    expect(session.recordNote(60, 9000, 0)).toBe('CORRECT');
    expect(session.liveAccuracy()).toBe(1);
  });

  it('reaches 100% accuracy in WAIT mode regardless of timestamps', () => {
    load('WAIT');
    session.startAttempt(0);

    session.recordNote(60, 0, 4000);
    handPitches.set([62]);
    pitches.set([62]);
    session.recordNote(62, 60_000, 100);

    expect(session.liveAccuracy()).toBe(1);
  });

  /** Same input, same clock: whether it came from a mouse or a keyboard is irrelevant. */
  it('scores identically whether or not an onset is supplied, in WAIT mode', () => {
    load('WAIT');
    session.startAttempt(0);
    const withOnset = session.recordNote(60, 5000, 0);

    session.startAttempt(0);
    const withoutOnset = session.recordNote(60, 5000, null);

    expect(withOnset).toBe(withoutOnset);
    expect(withOnset).toBe('CORRECT');
  });

  it('still judges timing in FLOW mode, where a transport is running', () => {
    load('FLOW');
    session.startAttempt(0);

    expect(session.recordNote(60, 1000, 1000)).toBe('CORRECT');

    session.startAttempt(0);
    expect(session.recordNote(60, 100, 1000)).toBe('EARLY');

    session.startAttempt(0);
    expect(session.recordNote(60, 1900, 1000)).toBe('LATE');
  });

  /** A missing onset means the caller had no clock — that is not a licence to pass. */
  it('does not invent a verdict in FLOW when no onset is available', () => {
    load('FLOW');
    session.startAttempt(0);

    expect(session.recordNote(60, 12_345, null)).toBe('CORRECT');
  });

  it('marks a pitch the step does not want as WRONG', () => {
    load('WAIT');
    session.startAttempt(0);

    expect(session.recordNote(61, 0, 0)).toBe('WRONG');
    expect(session.liveAccuracy()).toBe(0);
  });
});

/**
 * Advancing through bars the practising hand does not play.
 *
 * The end-to-end half of the rest fix: the gate can now say "this step is a rest", and
 * this is the service acting on it. Without it, choosing the left hand over bars where
 * the left hand is silent parked the cursor on the first rest forever.
 */
describe('PracticeSessionService rests', () => {
  let session: PracticeSessionService;

  /** Left hand silent for the first three steps, then a note. */
  const LEFT_BY_STEP: readonly number[][] = [[], [], [], [48]];

  let stepIndex = 0;
  let jumped: number[];

  function stage(): RoadmapStage {
    return {
      handMode: 'LEFT', tempoBpm: 60, mode: 'WAIT', label: 'Left hand',
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0.95, maxTimingRmsMs: 0, consecutiveCleanRuns: 2, maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  beforeEach(() => {
    stepIndex = 0;
    jumped = [];

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            expectedPitches: () => [72],
            expectedPitchesForHand: (hand: 'LEFT' | 'RIGHT') =>
              hand === 'LEFT' ? LEFT_BY_STEP[stepIndex] ?? [] : [72],
            currentMeasure: () => 0,
            isPitchExpectedNearby: () => false,
            isAtLastStep: () => stepIndex >= LEFT_BY_STEP.length - 1,
            next: () => { stepIndex = Math.min(stepIndex + 1, LEFT_BY_STEP.length - 1); },
            jumpToMeasure: (m: number) => { jumped.push(m); stepIndex = 0; },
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

  it('walks past the rests to the first note this hand actually plays', () => {
    session.startAttempt(0);

    // Three empty steps skipped, landing on the one that expects a left-hand note.
    expect(stepIndex).toBe(3);
    expect(TestBed.inject(WaitGateService).remaining()).toEqual([48]);
  });

  it('accepts the note it stopped on, rather than hanging on a rest', () => {
    session.startAttempt(0);

    expect(session.recordNote(48, 0, null)).toBe('CORRECT');
    expect(session.liveAccuracy()).toBe(1);
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage, TimelineStep } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * What a looped drill is worth.
 *
 * Live testing produced a stage summary of ACCURACY 183%, CORRECT 11 / 6, WRONG 1 —
 * titled "Clean run". Loop was on. The transport restarts the chunk without closing the
 * attempt, every pass owes every note again (rightly: that is what drilling is), and the
 * record kept growing while the denominator was one chunk's worth, computed once at
 * Stop. The numbers here are the honest version of that report.
 *
 * The cursor stub is signal-backed because the scorer reads where the transport got to,
 * and the transport is torn down — cursor reset — before some callers can score.
 */
describe('PracticeSessionService scoring across loop passes', () => {
  let session: PracticeSessionService;
  let steps: TimelineStep[];
  const currentStep = signal<TimelineStep | null>(null);

  const ONSET_MS = 500;

  function step(index: number, measureIndex: number, pitches: number[]): TimelineStep {
    return {
      index,
      measure_index: measureIndex,
      start_tick: index * 480,
      pitches,
      hands: pitches.map(() => 'RIGHT'),
    } as unknown as TimelineStep;
  }

  /** Two bars, three onsets each, one right-hand note per onset. */
  function sixNotes(): TimelineStep[] {
    return [60, 62, 64, 65, 67, 69].map((midi, i) => step(i, Math.floor(i / 3), [midi]));
  }

  function stage(mode: 'FLOW' | 'RHYTHM'): RoadmapStage {
    return {
      handMode: 'BOTH', tempoBpm: 60, mode, label: mode, showNoteNames: false,
      guideOpposingHand: false, estimatedMinutes: 2,
      criterion: {
        minPitchAccuracy: 0.9, maxTimingRmsMs: 140, consecutiveCleanRuns: 1, maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  function load(mode: 'FLOW' | 'RHYTHM'): void {
    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 2,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 1, estimatedMinutes: 2,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 1, measureCount: 2, difficulty: 3,
        label: 'Bars 1-2', startTempoBpm: 60, stages: [stage(mode)],
      }],
    } as Roadmap);
  }

  /** The transport reaches a step and the learner plays it on the beat. */
  function playCorrect(index: number): void {
    const target = steps[index];
    currentStep.set(target);
    const onset = ONSET_MS * (index + 1);
    session.recordNote(target.pitches[0], onset, onset);
  }

  function playWrong(index: number): void {
    currentStep.set(steps[index]);
    const onset = ONSET_MS * (index + 1);
    session.recordNote(99, onset, onset);
  }

  /** What `PracticeAudioService.handleChunkEnd` does with loop on: owe the pass, rewind. */
  function loopAround(): void {
    session.completeLoopPass();
    session.rewindToChunkStart();
  }

  beforeEach(() => {
    steps = sixNotes();
    currentStep.set(null);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AlignmentCursorService,
          useValue: {
            currentStep: () => currentStep(),
            currentMeasure: () => currentStep()?.measure_index ?? -1,
            expectedPitches: () => currentStep()?.pitches ?? [],
            expectedPitchesForHand: () => currentStep()?.pitches ?? [],
            isPitchExpectedNearby: () => false,
            isAtLastStep: () => false,
            next: () => undefined,
            jumpToMeasure: () => currentStep.set(steps[0]),
            reset: () => currentStep.set(null),
            stepsInRange: () => steps,
          },
        },
      ],
    });

    session = TestBed.inject(PracticeSessionService);
  });

  /** The report, made honest: 11 right and 1 wrong out of 12 asked, not out of 6. */
  it('owes the chunk again on every pass and scores against all of it', () => {
    load('FLOW');
    session.startAttempt(0);
    for (let i = 0; i < 6; i++) playCorrect(i);
    loopAround();
    for (let i = 0; i < 5; i++) playCorrect(i);
    playWrong(5);

    const result = session.finishAttempt(10_000);

    expect(result.notesExpected).toBe(12);
    expect(result.notesCorrect).toBe(11);
    expect(result.notesWrong).toBe(1);
    expect(result.notesMissed).toBe(1);
    expect(result.pitchAccuracy).toBe(0.9167);
    expect(result.passesCompleted).toBe(1);
    expect(result.verdict).toBe('PASS');
  });

  it('scores a pass stopped halfway against what the transport reached', () => {
    load('FLOW');
    session.startAttempt(0);
    for (let i = 0; i < 6; i++) playCorrect(i);
    loopAround();
    for (let i = 0; i < 3; i++) playCorrect(i);

    const result = session.finishAttempt(10_000);

    expect(result.notesExpected).toBe(9);
    expect(result.notesMissed).toBe(0);
    expect(result.pitchAccuracy).toBe(1);
  });

  /**
   * `PracticeAudioService.stop()` resets the cursor. A caller that tears the transport
   * down before scoring still gets the bars the learner's own notes reached.
   */
  it("falls back to where the learner's notes got to once the transport is gone", () => {
    load('FLOW');
    session.startAttempt(0);
    for (let i = 0; i < 6; i++) playCorrect(i);
    loopAround();
    for (let i = 0; i < 3; i++) playCorrect(i);
    currentStep.set(null);

    const result = session.finishAttempt(10_000);

    expect(result.notesExpected).toBe(9);
    expect(result.pitchAccuracy).toBe(1);
  });

  it('never owes less than one whole chunk', () => {
    load('FLOW');
    session.startAttempt(0);

    const result = session.finishAttempt(1000);

    expect(result.notesExpected).toBe(6);
    expect(result.notesCorrect).toBe(0);
    expect(result.notesMissed).toBe(6);
    expect(result.pitchAccuracy).toBe(0);
    expect(result.verdict).toBe('STEP_DOWN');
  });

  /**
   * A note without an onset is not keyed against its step (`isRepeatHit`), so a key
   * held through the count-in gap can be credited more than once. The denominator is
   * the fix for the report; this is the backstop that keeps any other path under 100%.
   */
  it('clamps at 100% when unkeyed notes slip past the per-step dedupe', () => {
    load('FLOW');
    session.startAttempt(0);
    currentStep.set(steps[0]);
    for (let i = 0; i < 7; i++) session.recordNote(60, 100 + i, null);

    const result = session.finishAttempt(1000);

    expect(result.notesCorrect).toBe(7);
    expect(result.notesExpected).toBe(6);
    expect(result.pitchAccuracy).toBe(1);
    expect(result.notesMissed).toBe(0);
  });

  it('counts a chord as one beat per pass on a rhythm stage', () => {
    steps[2] = step(2, 0, [64, 67, 71]);
    load('RHYTHM');
    session.startAttempt(0);
    loopAround();
    currentStep.set(steps[5]);

    const result = session.finishAttempt(1000);

    expect(result.notesExpected).toBe(12);
  });

  it('starts a new attempt owing one chunk again', () => {
    load('FLOW');
    session.startAttempt(0);
    for (let i = 0; i < 6; i++) playCorrect(i);
    loopAround();

    session.startAttempt(0);
    const result = session.finishAttempt(1000);

    expect(result.passesCompleted).toBe(0);
    expect(result.notesExpected).toBe(6);
    expect(result.notesCorrect).toBe(0);
  });

  it('ignores a pass completion when no attempt is open', () => {
    load('FLOW');
    session.startAttempt(0);
    session.abandonAttempt();

    session.completeLoopPass();

    expect(session.passesCompleted()).toBe(0);
    expect(session.expectedNotesForChunk()).toBe(6);
  });
});

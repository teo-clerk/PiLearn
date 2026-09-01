import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeFeedbackService } from './practice-feedback.service';
import { PracticeSessionService } from './practice-session.service';
import { WaitGateService } from './wait-gate.service';

/**
 * One step, pressed many times.
 *
 * The transport does not move the cursor for a key press, so a learner holding one key
 * down was scored against the same step on every repeat: a 170× streak on the first beat
 * of the piece, 8,650 points, and an accuracy above 100% that passed a stage they had
 * not played. A step is worth its points once per pass. The key still sounds — every
 * input path plays it before asking for a verdict — and the verdict still comes back,
 * so what changes is only what enters the record.
 */
describe('PracticeSessionService repeated presses', () => {
  let session: PracticeSessionService;
  let feedback: PracticeFeedbackService;
  let gate: WaitGateService;

  const pitches = signal<readonly number[]>([60]);
  const handPitches = signal<readonly number[]>([60]);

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
    feedback = TestBed.inject(PracticeFeedbackService);
    gate = TestBed.inject(WaitGateService);
  });

  // ── Rhythm ─────────────────────────────────────────────────────────────────

  it('scores one rhythm tap per beat, whatever key is pressed — and says so', () => {
    load('RHYTHM');
    session.startAttempt(0);

    expect(session.recordNote(60, 1000, 1000)).toBe('CORRECT');
    // Still answered — the caller shows the verdict — but not counted again, and the
    // learner is told why instead of the press vanishing without a trace.
    expect(session.recordNote(64, 1050, 1000)).toBe('CORRECT');
    expect(feedback.latest()?.reason).toBe('DUPLICATE');
    expect(feedback.latest()?.points).toBe(0);

    expect(session.played().length).toBe(1);
    expect(feedback.score()).toBe(100);
    expect(feedback.streak()).toBe(1);
  });

  /**
   * A press seconds from the due beat is not a tap at that beat. During the count-in
   * every press is measured against the chunk's first beat; recording one would spend
   * that beat before the music started and leave the learner's real first tap ignored.
   */
  it('declines a tap that is nowhere near the due beat, and says so', () => {
    load('RHYTHM');
    session.startAttempt(0);

    expect(session.recordNote(60, 100, 1000)).toBe('EARLY');
    expect(session.played().length).toBe(0);
    expect(feedback.score()).toBe(0);
    // Declined, not dropped: the toast names the reason with the measured distance.
    expect(feedback.latest()?.reason).toBe('OFF_BEAT');
    expect(feedback.latest()?.points).toBe(0);
    expect(feedback.latest()?.deviationMs).toBe(-900);

    expect(session.recordNote(60, 1000, 1000)).toBe('CORRECT');
    expect(session.played().length).toBe(1);
  });

  it('owes the next beat', () => {
    load('RHYTHM');
    session.startAttempt(0);

    session.recordNote(60, 1000, 1000);
    session.recordNote(60, 2000, 2000);

    expect(session.played().length).toBe(2);
    expect(feedback.score()).toBe(200);
  });

  /** A loop pass rewinds without a new attempt; every beat is owed again. */
  it('owes every beat again after a rewind', () => {
    load('RHYTHM');
    session.startAttempt(0);
    session.recordNote(60, 1000, 1000);

    session.rewindToChunkStart();
    session.recordNote(60, 1000, 1000);

    expect(session.played().length).toBe(2);
  });

  // ── Wait-for-Me ────────────────────────────────────────────────────────────

  it('does not score the same chord note twice in Wait-for-Me', () => {
    pitches.set([60, 64]);
    handPitches.set([60, 64]);
    load('WAIT');
    session.startAttempt(0);

    expect(session.recordNote(60, 0, null)).toBe('CORRECT');
    expect(session.recordNote(60, 10, null)).toBe('CORRECT');
    expect(session.played().length).toBe(1);
    expect(feedback.score()).toBe(100);

    session.recordNote(64, 20, null);
    expect(session.played().length).toBe(2);
    expect(feedback.score()).toBe(200);
  });

  it('still owes a repeated note on the next step', () => {
    load('WAIT');
    session.startAttempt(0);

    session.recordNote(60, 0, null);
    // The cursor moved on to a step that happens to want the same pitch.
    session.recordNote(60, 1000, null);

    expect(session.played().length).toBe(2);
  });

  it('flags a wrong note every time it is played', () => {
    load('WAIT');
    session.startAttempt(0);

    expect(session.recordNote(62, 0, null)).toBe('WRONG');
    expect(session.recordNote(62, 10, null)).toBe('WRONG');

    expect(session.played().length).toBe(2);
    expect(feedback.score()).toBe(0);
  });

  /**
   * The gate credits a note played within its chord window to the step it arms on. That
   * window must not reach back across Play: a key pressed just before the attempt began
   * was satisfying the first step of a run that had not started.
   */
  it('does not credit a note played just before Play to the new attempt', () => {
    load('WAIT');
    session.startAttempt(0);
    session.recordNote(62, 0, null);

    pitches.set([62]);
    handPitches.set([62]);
    session.startAttempt(50);

    expect(gate.remaining()).toEqual([62]);
  });

  // ── Flow ───────────────────────────────────────────────────────────────────

  it('scores a pitch once per onset in Flow', () => {
    load('FLOW');
    session.startAttempt(0);

    expect(session.recordNote(60, 1000, 1000)).toBe('CORRECT');
    expect(session.recordNote(60, 1100, 1000)).toBe('CORRECT');
    expect(session.played().length).toBe(1);

    session.recordNote(60, 2000, 2000);
    expect(session.played().length).toBe(2);
  });
});

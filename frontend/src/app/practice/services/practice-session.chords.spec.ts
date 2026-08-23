import { TestBed } from '@angular/core/testing';
import type { Roadmap, RoadmapStage, TimelineStep } from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * Rolling a chord across a step boundary.
 *
 * Measured in a real browser on a real score before this was fixed: the step wanted the
 * chord [D3, B3] and the step after it wanted A4. Playing the A4 a fraction early — which
 * is what happens when a melody note sits over a chord — scored it WRONG and dropped a
 * clean bar from 100% to 80%. Finishing the chord then advanced onto A4 and asked for it
 * again, a note the learner had already played and heard.
 *
 * A fake cursor is used because the real one needs OSMD attached. It walks a short
 * timeline exactly as the real one does, which is all this behaviour depends on.
 */
describe('PracticeSessionService rolling a chord', () => {
  let session: PracticeSessionService;
  let cursor: FakeCursor;

  /** Bar 0: a two-note chord, then a single melody note, then another chord. */
  const TIMELINE: Pick<TimelineStep, 'pitches' | 'hands'>[] = [
    { pitches: [50, 59], hands: ['LEFT', 'RIGHT'] },
    { pitches: [69], hands: ['RIGHT'] },
    { pitches: [50, 59], hands: ['LEFT', 'RIGHT'] },
  ];

  class FakeCursor {
    position = 0;

    private step() {
      return TIMELINE[Math.min(this.position, TIMELINE.length - 1)];
    }

    expectedPitches = () => this.step().pitches;
    expectedPitchesForHand = (hand: 'LEFT' | 'RIGHT') =>
      this.step().pitches.filter((_, i) => this.step().hands[i] === hand);
    currentMeasure = () => 0;
    isAtLastStep = () => this.position >= TIMELINE.length - 1;
    next = () => {
      if (this.position < TIMELINE.length - 1) this.position += 1;
    };
    jumpToMeasure = () => {
      this.position = 0;
    };
    reset = () => {
      this.position = 0;
    };
    stepsInRange = () => TIMELINE;
    isPitchExpectedNearby = (pitch: number, lookahead = 2) => {
      const last = Math.min(this.position + lookahead, TIMELINE.length - 1);
      for (let i = this.position; i <= last; i++) {
        if (TIMELINE[i].pitches.includes(pitch)) return true;
      }
      return false;
    };
  }

  function stage(): RoadmapStage {
    return {
      handMode: 'BOTH', tempoBpm: 60, mode: 'WAIT', label: 'Both',
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0.95, maxTimingRmsMs: 0,
        consecutiveCleanRuns: 2, maxErrorsPerMeasure: 2,
      },
    } as unknown as RoadmapStage;
  }

  beforeEach(() => {
    cursor = new FakeCursor();

    TestBed.configureTestingModule({
      providers: [{ provide: AlignmentCursorService, useValue: cursor }],
    });

    session = TestBed.inject(PracticeSessionService);
    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 1,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 1, estimatedMinutes: 5,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 0, measureCount: 1,
        difficulty: 3, label: 'Bar 1', startTempoBpm: 60, stages: [stage()],
      }],
    } as Roadmap);
    session.startAttempt(0);
  });

  it('does not mark the next step’s note wrong for arriving a few milliseconds early', () => {
    const verdict = session.recordNote(69, 10, null);

    expect(verdict).toBe('CORRECT');
  });

  /** The whole point: a correctly played bar reads as correctly played. */
  it('keeps a rolled chord at full accuracy', () => {
    session.recordNote(69, 10, null);   // melody note, rolled early
    session.recordNote(50, 20, null);
    session.recordNote(59, 30, null);

    expect(session.liveAccuracy()).toBe(1);
    expect(session.played().filter((n) => n.verdict === 'WRONG')).toEqual([]);
  });

  it('carries the early note onto its own step instead of demanding it again', () => {
    session.recordNote(69, 10, null);
    session.recordNote(50, 20, null);
    session.recordNote(59, 30, null);

    // Chord satisfied -> step 1 (the A4) -> already satisfied by the early press ->
    // step 2. The learner never has to play A4 twice.
    expect(cursor.position).toBe(2);
  });

  /**
   * Bounded by time, not by lookahead. A learner who plays the next note and then takes
   * a second over the chord has genuinely played ahead; they get the note back, because
   * the alternative is a cursor that skipped a step they never really played in place.
   */
  it('does not carry a note played long before its step', () => {
    session.recordNote(69, 0, null);
    session.recordNote(50, 4_000, null);
    session.recordNote(59, 4_010, null);

    expect(cursor.position).toBe(1);
  });

  it('still calls a note the music never asks for wrong', () => {
    const verdict = session.recordNote(37, 10, null);

    expect(verdict).toBe('WRONG');
    expect(cursor.position).toBe(0);
  });

  /** One press cannot walk the cursor through a run of repeated chords. */
  it('does not run away through repeated steps on a single press', () => {
    session.recordNote(50, 0, null);
    session.recordNote(59, 10, null);

    // Step 0 satisfied. Step 1 wants A4, which has not been played, so it stops there.
    expect(cursor.position).toBe(1);
  });
});

import type { MasteryCriterion } from '../../core/score/score-document.model';
import { stageCriterionText } from './stage-copy';

/**
 * What clears the stage, in one line.
 *
 * The number changes as runs are banked and the tempo changes when the learner
 * overrides it, so the sentence is composed at read time and must stay grammatical
 * for every count.
 */
describe('stageCriterionText', () => {
  function criterion(runs: number): MasteryCriterion {
    return {
      minPitchAccuracy: 0.9, maxTimingRmsMs: 140, consecutiveCleanRuns: runs, maxErrorsPerMeasure: 2,
    };
  }

  it('states the criterion before any run is banked', () => {
    expect(stageCriterionText(criterion(2), 2, 'FLOW', 60)).toBe(
      '2 clean runs at 60 bpm clear this stage.',
    );
  });

  it('counts down once a run is banked', () => {
    expect(stageCriterionText(criterion(2), 1, 'FLOW', 60)).toBe(
      'One more clean run at 60 bpm clears this stage.',
    );
  });

  it('states the whole criterion again once the stage is cleared', () => {
    expect(stageCriterionText(criterion(2), 0, 'FLOW', 60)).toBe(
      '2 clean runs at 60 bpm clear this stage.',
    );
  });

  it('reads naturally for a single run', () => {
    expect(stageCriterionText(criterion(1), 1, 'FLOW', 72)).toBe(
      'One clean run at 72 bpm clears this stage.',
    );
  });

  it('has no tempo to quote in Wait-for-Me', () => {
    expect(stageCriterionText(criterion(2), 2, 'WAIT', 60)).toBe(
      '2 clean runs clear this stage — no clock.',
    );
  });

  it('asks for runs in time, not clean runs, on a rhythm stage', () => {
    expect(stageCriterionText(criterion(1), 1, 'RHYTHM', 60)).toBe(
      'One run in time at 60 bpm clears this stage.',
    );
  });
});

import type { MasteryCriterion, PracticeMode } from '../../core/score/score-document.model';

/**
 * The live half of the stage goal line.
 *
 * What a stage asks for comes from the ladder that generated it (`RoadmapStage.goal`).
 * What clears it — how many runs are still owed, at what tempo — changes as the learner
 * plays and as they override the tempo, so it is composed here, from the session.
 */
export function stageCriterionText(
  criterion: MasteryCriterion,
  runsRemaining: number,
  mode: PracticeMode,
  tempoBpm: number,
): string {
  const total = criterion.consecutiveCleanRuns;
  // "One more" only once something is banked. Before the first run, and once the
  // stage is cleared, the criterion itself is the honest thing to show.
  const countingDown = runsRemaining > 0 && runsRemaining < total;
  const runs = countingDown ? runsRemaining : total;

  const count = runs === 1 ? 'One' : String(runs);
  const more = countingDown ? ' more' : '';
  // A rhythm stage cannot be played "clean" — wrong notes are not a thing there.
  const noun =
    mode === 'RHYTHM'
      ? runs === 1 ? 'run in time' : 'runs in time'
      : runs === 1 ? 'clean run' : 'clean runs';
  const verb = runs === 1 ? 'clears' : 'clear';

  if (mode === 'WAIT') {
    return `${count}${more} ${noun} ${verb} this stage — no clock.`;
  }
  return `${count}${more} ${noun} at ${tempoBpm} bpm ${verb} this stage.`;
}

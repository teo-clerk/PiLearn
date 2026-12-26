import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { AttemptResult } from '../../services/practice-session.service';

/**
 * Post-attempt summary overlay.
 *
 * Extracted from `PracticeSessionViewComponent`: the modal is a self-contained concern
 * with its own sizeable stylesheet, and keeping it inline pushed the orchestrator's
 * styles past the per-component budget.
 *
 * Purely presentational — it receives a result and emits intent, so it can be rendered
 * in isolation and holds no session state.
 */
@Component({
  selector: 'app-attempt-summary',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './attempt-summary.component.html',
  styleUrl: './attempt-summary.component.css',
})
export class AttemptSummaryComponent {
  readonly result = input.required<AttemptResult>();
  /** True when the stage's clean-run requirement is met. */
  readonly stageCleared = input<boolean>(false);
  /** True when that was the last stage of a path piece, so there is no next stage. */
  readonly pieceComplete = input<boolean>(false);
  /** The piece after this one on the path, or null when there is none. */
  readonly nextPieceTitle = input<string | null>(null);
  /** Notation index -> printed bar number. Falls back to index + 1 when absent. */
  readonly measureNumbers = input<ReadonlyMap<number, string>>(new Map());

  readonly retry = output<void>();
  readonly advance = output<void>();
  readonly dismiss = output<void>();
  readonly nextPiece = output<void>();
  readonly backToPath = output<void>();

  /** Wrong or unplayed notes in the run — what "clean" means to a learner. */
  readonly slips = computed(() => this.result().notesWrong + this.result().notesMissed);

  /**
   * "Clean run" means what it says.
   *
   * The mastery criterion tolerates a couple of errors per bar, so a run with one slip
   * still passes — and used to be announced as clean, directly above a list of where it
   * went wrong. A pass is a pass; it is only called clean when nothing went wrong.
   */
  readonly title = computed(() => {
    switch (this.result().verdict) {
      case 'PASS': {
        const slips = this.slips();
        if (slips === 0) return 'Clean run';
        return slips === 1 ? 'Passed, with a slip' : 'Passed, with slips';
      }
      case 'STEP_DOWN': return 'Let us slow down';
      default: return 'Not quite yet';
    }
  });

  /**
   * Advice shown to the learner.
   *
   * Mirrors the adaptation policy in PRODUCT_SPEC §5.3 so the message and the system's
   * actual next move cannot disagree.
   */
  readonly advice = computed(() => {
    const result = this.result();

    if (result.verdict === 'PASS') {
      if (this.slips() === 0) {
        if (this.pieceComplete()) return 'Piece complete — you have cleared every stage.';
        return this.stageCleared()
          ? 'Stage complete — move on when you are ready.'
          : 'One more clean run to clear this stage.';
      }
      const next = this.pieceComplete()
        ? 'that was the last stage of this piece'
        : this.stageCleared()
          ? 'move on when you are ready'
          : 'one more clean run to clear this stage';
      const worst = this.worstMeasures()[0];
      if (worst) {
        return `Bar ${worst.label} slipped, but the run still counts — ${next}.`;
      }
      const missed = result.notesMissed;
      return `${missed} note${missed === 1 ? '' : 's'} went unplayed, but the run still counts — ${next}.`;
    }
    if (result.verdict === 'STEP_DOWN') {
      return 'Drop the tempo a step and rebuild it from there.';
    }

    const worst = this.worstMeasures()[0];
    return worst
      ? `Bar ${worst.label} is costing the most — try it on its own.`
      : 'Run it again and keep the pulse steady.';
  });

  /** Never above 100: the service clamps, and a display should not trust that alone. */
  readonly accuracyPercent = computed(() =>
    Math.min(100, Math.round(this.result().pitchAccuracy * 100)),
  );

  /** "over 3 passes" when the loop ran; nothing for a single run. */
  readonly passesLabel = computed(() => {
    const passes = this.result().passesCompleted;
    return passes > 0 ? `over ${passes + 1} passes` : '';
  });

  readonly timingSummary = computed(() => {
    const { rushBiasMs, timingRmsMs } = this.result();
    const direction = rushBiasMs < -20 ? 'ahead of' : rushBiasMs > 20 ? 'behind' : 'on';
    return `${Math.abs(Math.round(rushBiasMs))} ms ${direction} the beat (RMS ${timingRmsMs} ms)`;
  });

  /** The three bars that cost the most, so the advice points somewhere specific. */
  readonly worstMeasures = computed(() =>
    this.result()
      .measureResults
      // A note recorded with the cursor parked at -1 has no bar to blame.
      .filter((m) => m.measureIndex >= 0)
      .map((m) => ({
        label: this.measureNumbers().get(m.measureIndex) ?? String(m.measureIndex + 1),
        errors: m.wrong + m.missed,
      }))
      .filter((m) => m.errors > 0)
      .sort((a, b) => b.errors - a.errors)
      .slice(0, 3),
  );
}

import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { HandMode } from '../../../core/score/score-document.model';

const HAND_LABELS: Readonly<Record<HandMode, string>> = { RIGHT: 'RH', LEFT: 'LH', BOTH: 'Both' };

/**
 * What the current exercise is asking for, in one line.
 *
 * A status readout, not a control, which is why it is not part of
 * `PracticeControlBarComponent`: everything in that bar does something when you click
 * it, and this does not. It lived there briefly and its three inputs were pure
 * pass-through, which is the usual sign a thing has been put in the wrong place.
 *
 * It matters because a beginner ladder changes what is being ASKED, not just how fast:
 * "tap any key on the beat" and "play the highlighted note" are different exercises on
 * the same bars, and neither is inferable from the transport.
 */
@Component({
  selector: 'app-stage-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stage-strip.component.html',
  styleUrl: './stage-strip.component.css',
})
export class StageStripComponent {
  /** e.g. "RIGHT · 70 bpm". */
  readonly label = input<string>('');
  /**
   * What the stage asks and what clears it, e.g. "Play the right hand in time; the app
   * plays the left. 2 clean runs at 60 bpm clear this stage." Always shown: a stage
   * whose name is all a learner gets is a stage they have to guess at.
   */
  readonly goal = input<string>('');
  /** A line of guidance for whatever is happening right now. Empty in plain playback. */
  readonly hint = input<string>('');
  /** True while the transport is holding for the learner rather than running. */
  readonly waiting = input<boolean>(false);
  /** The order this exercise takes the hands in, e.g. right, left, both. */
  readonly handsPath = input<readonly HandMode[]>([]);
  /** Which of them the current stage is; null on a stage that is not about hands. */
  readonly activeHand = input<HandMode | null>(null);

  readonly hands = computed(() =>
    this.handsPath().map((mode) => ({
      mode,
      label: HAND_LABELS[mode],
      active: mode === this.activeHand(),
    })),
  );
}

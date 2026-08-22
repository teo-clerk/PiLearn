import { ChangeDetectionStrategy, Component, input } from '@angular/core';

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
  /** A line of guidance for whatever mode is running. Empty in plain playback. */
  readonly hint = input<string>('');
  /** True while the transport is holding for the learner rather than running. */
  readonly waiting = input<boolean>(false);
}

import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import {
  type HitFeedback,
  PracticeFeedbackService,
} from '../../services/practice-feedback.service';
import { type TimingReadout, timingOf, timingText } from '../note-hud/note-hud.component';

/**
 * The floating verdict for the note just played.
 *
 * Sits between the score and the keyboard, which is where a learner's eyes already
 * are — a badge in a corner is feedback they have to go and look for, and by the time
 * they have, the note it referred to is two notes ago.
 *
 * Deliberately says what was expected rather than only that something was wrong. "Wrong
 * note" tells a beginner nothing they did not already suspect; "expected D4" tells them
 * where to go next.
 */
@Component({
  selector: 'app-hit-feedback',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="layer" aria-hidden="true">
      <!-- A single-item @for rather than @if, tracked by the press id.
           @if would keep the same DOM node across two different notes and merely
           update its text, so the CSS animation — which only runs on element
           creation — would play once and never again. Tracking by id recreates the
           node per press, which is what makes every note animate. -->
      @for (hit of pending(); track hit.id) {
        <div
          class="toast"
          [class.toast--wrong]="!hit.correct && !hit.reason"
          [class.toast--notice]="hit.reason !== null"
        >
          @if (hit.reason; as reason) {
            <!-- A declined press. Amber, not red: the learner did nothing wrong —
                 the moment did. Says why, so a dropped tap never reads as a broken key. -->
            @if (reason === 'COUNT_IN') {
              <span class="toast__mark">⏳</span>
            }
            <span class="toast__note">{{ noticeText(hit) }}</span>
          } @else if (hit.correct) {
            <span class="toast__mark">✓</span>
            <span class="toast__points">+{{ hit.points }}</span>
            @if (timingFor(hit); as timing) {
              <span class="toast__badge" [class.toast__badge--off]="timing.verdict !== 'CORRECT'">
                {{ label(timing) }}
              </span>
            }
          } @else {
            <span class="toast__mark">✕</span>
            <span class="toast__points">Played {{ hit.playedName }}</span>
            @if (hit.expectedName; as expected) {
              <span>· Expected {{ expected }}</span>
            }
          }
        </div>
      }
    </div>

    <!-- Running totals. Persistent, unlike the toast: this is the reason to keep
         going, and it should not vanish half a second after the last note. -->
    <div class="tally" role="status" aria-live="off">
      <span class="tally__score">{{ score() }}</span>
      @if (showStreak()) {
        <span class="tally__streak">{{ streak() }}× streak</span>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        position: relative;
        height: 0;
      }

      /* Zero-height host with an absolutely positioned layer: the feedback must not
         take vertical space or the score would jump every time a note is played. */
      .layer {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0.25rem;
        display: flex;
        justify-content: center;
        pointer-events: none;
        z-index: 5;
      }

      .toast {
        display: inline-flex;
        align-items: center;
        gap: 0.4375rem;
        padding: 0.3125rem 0.75rem;
        border: 1px solid var(--color-cyan);
        border-radius: 999px;
        background: #062630;
        color: var(--color-cyan-strong);
        font-size: 0.875rem;
        font-weight: 700;
        white-space: nowrap;
        box-shadow: 0 4px 16px rgb(0 0 0 / 45%);
        animation: rise 750ms ease-out forwards;
      }

      .toast--wrong {
        border-color: var(--color-wrong);
        background: #2d1019;
        color: #fda4af;
      }

      .toast--notice {
        border-color: var(--color-warn);
        background: #2a2114;
        color: #fcd34d;
      }

      .toast__mark { font-size: 0.9375rem; }

      .toast__points { font-variant-numeric: tabular-nums; }

      .toast__badge {
        padding: 0 0.4375rem;
        border-radius: 999px;
        background: var(--color-cyan);
        color: var(--color-cyan-contrast);
        font-size: 0.75rem;
        font-variant-numeric: tabular-nums;
      }

      .toast__badge--off {
        background: var(--color-warn);
        color: #1f1300;
      }

      /* Opacity and transform only — both run on the compositor, so a note played
         every 200ms never costs a layout. */
      @keyframes rise {
        0%   { opacity: 0; transform: translateY(6px) scale(0.94); }
        15%  { opacity: 1; transform: translateY(0) scale(1); }
        70%  { opacity: 1; transform: translateY(-6px) scale(1); }
        100% { opacity: 0; transform: translateY(-14px) scale(0.98); }
      }

      .tally {
        position: absolute;
        right: 0.75rem;
        bottom: 0.25rem;
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
        /* A dark chip of its own: it floats over the edge of the white score. */
        padding: 0.0625rem 0.5rem;
        border-radius: 999px;
        background: var(--color-surface);
        pointer-events: none;
        z-index: 5;
      }

      .tally__score {
        font-size: 0.9375rem;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--color-text-muted);
      }

      .tally__streak {
        padding: 0.0625rem 0.4375rem;
        border-radius: 999px;
        background: #062630;
        color: var(--color-cyan-strong);
        font-size: 0.6875rem;
        font-weight: 700;
      }

      @media (prefers-reduced-motion: reduce) {
        .toast { animation: fade 750ms ease-out forwards; }
        @keyframes fade {
          0% { opacity: 0; }
          15%, 70% { opacity: 1; }
          100% { opacity: 0; }
        }
      }
    `,
  ],
})
export class HitFeedbackComponent {
  private readonly feedback = inject(PracticeFeedbackService);

  /** Wait-for-Me pacing, which the scorer does not measure; the host does. */
  readonly waitPace = input<TimingReadout | null>(null);
  readonly label = timingText;

  readonly score = this.feedback.score;
  readonly streak = this.feedback.streak;
  readonly showStreak = this.feedback.showStreak;

  /** The latest press as a zero-or-one list, so `@for` can track it by id. */
  readonly pending = computed<readonly HitFeedback[]>(() => {
    const hit = this.feedback.latest();
    return hit ? [hit] : [];
  });

  /** The beat's own measurement where there is one, else the Wait-for-Me pacing. */
  timingFor(hit: HitFeedback): TimingReadout | null {
    return timingOf(hit) ?? this.waitPace();
  }

  /** What a declined press says. Names the reason, and the distance when one was measured. */
  noticeText(hit: HitFeedback): string {
    switch (hit.reason) {
      case 'COUNT_IN':
        return 'Wait for the count-in…';
      case 'DUPLICATE':
        return 'Already counted';
      case 'OFF_BEAT': {
        const direction = hit.verdict === 'EARLY' ? 'early' : 'late';
        const distance =
          hit.deviationMs === null ? '' : ` · ${Math.round(Math.abs(hit.deviationMs))} ms`;
        return `Off the beat — ${direction}${distance}`;
      }
      default:
        return '';
    }
  }
}

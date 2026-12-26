import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { DemoCatalogEntry } from '../../../core/score/demo-score.service';

/**
 * One step on the ordered zero-to-songs piano path.
 *
 * Designed as a crisp, dense HUD track item rather than a generic marketing card:
 * step number, status indicator, piece title & honest provenance tag, hands
 * progression (`RH only` or `RH → LH → Both`), tempo, what it teaches, local
 * progress bar, and a single direct action.
 */
@Component({
  selector: 'app-demo-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article
      class="row"
      [class.row--next]="isRecommended()"
      [class.row--done]="completed()"
    >
      <div class="row__step" aria-hidden="true">
        @if (completed()) {
          <span class="step-badge step-badge--done">✓</span>
        } @else {
          <span class="step-badge" [class.step-badge--next]="isRecommended()">
            {{ demo().order }}
          </span>
        }
      </div>

      <div class="row__body">
        <div class="row__top">
          <span class="row__level">{{ demo().levelLabel }}</span>
          <span class="chip chip--hands">{{ demo().handsPath }}</span>
          <span class="chip" [class.chip--exercise]="demo().kind === 'exercise'">
            {{ demo().kind === 'exercise' ? 'Exercise' : 'Public domain' }}
          </span>
        </div>

        <h3 class="row__title">
          {{ demo().title }}
          <span class="row__composer">· {{ demo().composer }}</span>
        </h3>

        <p class="row__teaches">{{ demo().teaches }}</p>

        <div class="row__meta">
          <span>{{ demo().measures }} bars</span>
          <span>{{ demo().keySignature }}</span>
          <span>{{ demo().tempoBpm }} bpm</span>
          <span>~{{ demo().estimatedMinutes }} min</span>
          @if (bestAccuracyPercent(); as best) {
            <span class="meta-acc">Best {{ best }}%</span>
          }
        </div>
      </div>

      <div class="row__action">
        @if (progressPercent() > 0 && !completed()) {
          <div class="mini-progress" [attr.aria-label]="progressPercent() + '% complete'">
            <div class="mini-progress__track">
              <div class="mini-progress__fill" [style.width.%]="progressPercent()"></div>
            </div>
            <span class="mini-progress__val">{{ progressPercent() }}%</span>
          </div>
        } @else if (completed()) {
          <span class="done-label">Completed</span>
        }

        <button
          type="button"
          class="cta"
          [class.cta--primary]="isRecommended()"
          (click)="practice.emit(demo().slug)"
        >
          {{ ctaLabel() }}
        </button>
      </div>
    </article>
  `,
  styles: [
    `
      :host { display: block; }

      .row {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 1rem 1.15rem;
        padding: 1rem 1.2rem;
        border: 1px solid var(--color-border, #232b3d);
        border-radius: 14px;
        background: var(--color-surface, #0e121b);
        transition: border-color 140ms ease, background-color 140ms ease;
      }

      .row:hover {
        border-color: var(--color-border-strong, #37435e);
        background: var(--color-surface-raised, #161c2a);
      }

      .row--next {
        border-color: color-mix(in srgb, var(--color-accent, #8b5cf6) 65%, var(--color-border, #232b3d));
        box-shadow: inset 3px 0 0 var(--color-cyan, #22d3ee);
      }

      .row--done {
        border-color: color-mix(in srgb, var(--color-cyan, #22d3ee) 35%, var(--color-border, #232b3d));
      }

      .step-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 2rem;
        height: 2rem;
        border-radius: 10px;
        border: 1px solid var(--color-border, #232b3d);
        background: var(--color-surface-sunken, #07090f);
        color: var(--color-text-muted, #94a3b8);
        font-family: var(--font-mono, monospace);
        font-size: 0.82rem;
        font-weight: 700;
      }

      .step-badge--next {
        border-color: var(--color-accent, #8b5cf6);
        background: rgb(139 92 246 / 18%);
        color: var(--color-accent-strong, #a78bfa);
      }

      .step-badge--done {
        border-color: var(--color-cyan, #22d3ee);
        background: rgb(34 211 238 / 14%);
        color: var(--color-cyan-strong, #67e8f9);
      }

      .row__body {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        min-width: 0;
      }

      .row__top {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.4rem;
      }

      .row__level {
        font-family: var(--font-mono, monospace);
        font-size: 0.68rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--color-cyan, #22d3ee);
      }

      .chip {
        padding: 0.1rem 0.48rem;
        border-radius: 999px;
        border: 1px solid var(--color-border, #232b3d);
        background: var(--color-surface-sunken, #07090f);
        color: var(--color-text-muted, #94a3b8);
        font-size: 0.67rem;
        font-weight: 600;
      }

      .chip--hands {
        border-color: color-mix(in srgb, var(--color-accent, #8b5cf6) 45%, transparent);
        color: var(--color-accent-strong, #a78bfa);
      }

      .chip--exercise {
        color: var(--color-cyan-strong, #67e8f9);
      }

      .row__title {
        margin: 0;
        font-size: 1.02rem;
        font-weight: 650;
        color: var(--color-text, #f1f5f9);
        line-height: 1.3;
      }

      .row__composer {
        font-weight: 400;
        font-size: 0.84rem;
        color: var(--color-text-faint, #64748b);
      }

      .row__teaches {
        margin: 0;
        font-size: 0.82rem;
        line-height: 1.45;
        color: var(--color-text-muted, #94a3b8);
      }

      .row__meta {
        display: flex;
        flex-wrap: wrap;
        gap: 0.35rem 0.9rem;
        margin-top: 0.15rem;
        font-family: var(--font-mono, monospace);
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
        color: var(--color-text-faint, #64748b);
      }

      .meta-acc {
        color: var(--color-cyan-strong, #67e8f9);
      }

      .row__action {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 0.45rem;
        flex: none;
      }

      .mini-progress {
        display: inline-flex;
        align-items: center;
        gap: 0.45rem;
      }

      .mini-progress__track {
        width: 4.5rem;
        height: 4px;
        border-radius: 999px;
        background: var(--color-surface-sunken, #07090f);
        overflow: hidden;
      }

      .mini-progress__fill {
        height: 100%;
        border-radius: 999px;
        background: var(--color-cyan, #22d3ee);
      }

      .mini-progress__val,
      .done-label {
        font-family: var(--font-mono, monospace);
        font-size: 0.7rem;
        font-weight: 600;
        color: var(--color-cyan-strong, #67e8f9);
      }

      .cta {
        padding: 0.52rem 1rem;
        border: 1px solid var(--color-border-strong, #37435e);
        border-radius: 9px;
        background: var(--color-surface-raised, #161c2a);
        color: var(--color-text, #f1f5f9);
        font-size: 0.82rem;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
        transition: border-color 140ms ease, background-color 140ms ease;
      }

      .cta:hover {
        border-color: var(--color-cyan, #22d3ee);
        color: var(--color-cyan-strong, #67e8f9);
      }

      .cta--primary {
        border-color: var(--color-accent, #8b5cf6);
        background: var(--color-accent, #8b5cf6);
        color: #fff;
      }

      .cta--primary:hover {
        background: var(--color-accent-strong, #a78bfa);
        border-color: var(--color-accent-strong, #a78bfa);
        color: var(--color-accent-contrast, #090612);
      }

      .cta:focus-visible {
        outline: 2px solid var(--color-cyan, #22d3ee);
        outline-offset: 2px;
      }

      @media (max-width: 760px) {
        .row {
          grid-template-columns: auto minmax(0, 1fr);
        }
        .row__action {
          grid-column: 1 / -1;
          flex-direction: row;
          justify-content: space-between;
          align-items: center;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .row, .cta { transition: none; }
      }
    `,
  ],
})
export class DemoCardComponent {
  readonly demo = input.required<DemoCatalogEntry>();
  readonly progressPercent = input<number>(0);
  readonly completed = input<boolean>(false);
  readonly bestAccuracy = input<number | null>(null);
  readonly isRecommended = input<boolean>(false);

  readonly practice = output<string>();

  readonly bestAccuracyPercent = computed(() => {
    const acc = this.bestAccuracy();
    return acc === null ? null : Math.round(acc * 100);
  });

  readonly ctaLabel = computed(() => {
    if (this.completed()) return 'Replay';
    if (this.progressPercent() > 0) return 'Resume';
    return this.isRecommended() ? 'Start now →' : 'Practice';
  });
}

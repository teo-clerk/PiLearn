import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

/** How the learner is playing. */
export type InputSource = 'MIDI' | 'QWERTY' | 'TOUCH';

interface SourceOption {
  source: InputSource;
  icon: string;
  label: string;
  hint: string;
}

const SOURCES: readonly SourceOption[] = [
  { source: 'MIDI', icon: '🎹', label: 'MIDI keyboard', hint: 'USB or Bluetooth piano' },
  { source: 'QWERTY', icon: '⌨️', label: 'Computer keyboard', hint: 'A S D F… to play' },
  { source: 'TOUCH', icon: '🖱️', label: 'Click / touch', hint: 'Play the on-screen keys' },
];

/**
 * Input mode selector.
 *
 * Practising with no MIDI hardware is the common case, not an edge case — most people
 * meet this app before they own a keyboard. Making the alternatives visible and
 * selectable up front is the difference between "this needs hardware I don't have" and
 * "I can start now".
 *
 * MIDI is shown as unavailable rather than hidden when no device is connected, so the
 * option is discoverable once someone does plug one in.
 */
@Component({
  selector: 'app-input-source-selector',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="selector" role="group" aria-label="Input source">
      @for (option of sources; track option.source) {
        <button
          type="button"
          class="option"
          [class.option--active]="active() === option.source"
          [class.option--unavailable]="!isAvailable(option.source)"
          [attr.aria-pressed]="active() === option.source"
          [disabled]="!isAvailable(option.source)"
          [title]="titleFor(option) + ' — ' + hintFor(option)"
          (click)="select.emit(option.source)"
        >
          <span class="option__icon" aria-hidden="true">{{ option.icon }}</span>
          <span class="option__label">{{ option.label }}</span>
        </button>
      }

      @if (active() === 'QWERTY') {
        <div class="octave" role="group" aria-label="Octave">
          <button
            type="button"
            class="octave__btn"
            (click)="octaveDown.emit()"
            title="Octave down (Z)"
            aria-label="Octave down"
          >−</button>
          <span class="octave__value">C{{ octave() }}</span>
          <button
            type="button"
            class="octave__btn"
            (click)="octaveUp.emit()"
            title="Octave up (X)"
            aria-label="Octave up"
          >+</button>
        </div>
      }
    </div>
  `,
  styles: [
    `
      /* Colours come from the app tokens, unconditionally.
         This previously used \`var(--pl-border, #e2e5ea)\` and friends — tokens that
         are defined nowhere, so every one fell back to its LIGHT value. Inside the
         dark practice bar the labels rendered near-black on near-black and were
         simply invisible unless the visitor's OS happened to be set to dark mode,
         which flipped a media query at the bottom of the file. */
      :host { display: block; }

      .selector {
        display: flex;
        align-items: center;
        gap: 0.25rem;
      }

      /* One line, not two. The second line of explanatory text made this component
         about 3rem tall, which forced it onto a row of its own in the control bar and
         cost more vertical space than the sheet music could spare. The explanation
         now lives in the title attribute. */
      .option {
        display: inline-flex;
        align-items: center;
        gap: 0.3125rem;
        flex: none;
        padding: 0.3125rem 0.5625rem;
        border: 1px solid var(--color-border, #35353b);
        border-radius: 0.4375rem;
        background: var(--color-surface-raised, #232327);
        color: var(--color-text-muted, #a1a1aa);
        font-size: 0.75rem;
        line-height: 1.2;
        white-space: nowrap;
        cursor: pointer;
        transition: border-color 0.15s ease, color 0.15s ease;
      }

      .option:hover:not(:disabled) {
        border-color: var(--color-border-strong, #4b4b53);
        color: var(--color-text, #f4f4f5);
      }

      .option--active {
        border-color: var(--color-accent, #10b981);
        background: #10281f;
        color: var(--color-accent-strong, #34d399);
      }

      .option:disabled { opacity: 0.4; cursor: not-allowed; }

      .option__icon { font-size: 0.875rem; line-height: 1; }
      .option__label { font-weight: 600; }

      .octave {
        display: inline-flex;
        align-items: center;
        gap: 0.1875rem;
        margin-left: 0.25rem;
        padding-left: 0.375rem;
        border-left: 1px solid var(--color-border, #35353b);
      }

      .octave__btn {
        width: 1.25rem;
        height: 1.25rem;
        border: 1px solid var(--color-border, #35353b);
        border-radius: 0.3125rem;
        background: var(--color-surface-raised, #232327);
        color: var(--color-text-muted, #a1a1aa);
        font-size: 0.8125rem;
        line-height: 1;
        cursor: pointer;
      }

      .octave__btn:hover {
        border-color: var(--color-border-strong, #4b4b53);
        color: var(--color-text, #f4f4f5);
      }

      .octave__value {
        min-width: 1.5rem;
        text-align: center;
        font-size: 0.6875rem;
        font-variant-numeric: tabular-nums;
        color: var(--color-text-faint, #71717a);
      }

      :is(.option, .octave__btn):focus-visible {
        outline: 2px solid var(--color-accent, #10b981);
        outline-offset: 2px;
      }

      /* Below this the bar is tight; the icon plus the title attribute still
         identify each option. */
      @media (max-width: 900px) {
        .option__label { display: none; }
      }

      @media (prefers-reduced-motion: reduce) { .option { transition: none; } }
    `,
  ],
})
export class InputSourceSelectorComponent {
  readonly active = input.required<InputSource>();
  /** False when no MIDI device is connected, or the browser has no WebMIDI. */
  readonly midiAvailable = input<boolean>(false);
  /** False on Firefox and Safari, which do not implement WebMIDI at all. */
  readonly midiSupported = input<boolean>(true);
  /** True when the visitor has blocked MIDI for this site — a setting, not a cable. */
  readonly midiBlocked = input<boolean>(false);
  readonly octave = input<number>(4);

  readonly select = output<InputSource>();
  readonly octaveUp = output<void>();
  readonly octaveDown = output<void>();

  readonly sources = SOURCES;

  isAvailable(source: InputSource): boolean {
    return source === 'MIDI' ? this.midiAvailable() : true;
  }

  hintFor(option: SourceOption): string {
    if (option.source !== 'MIDI') return option.hint;
    if (!this.midiSupported()) return 'Not supported in this browser';
    if (this.midiBlocked()) return 'Blocked in browser site settings';
    return this.midiAvailable() ? 'Connected' : 'No device detected';
  }

  titleFor(option: SourceOption): string {
    if (option.source === 'MIDI' && !this.midiSupported()) {
      return 'WebMIDI is only available in Chromium-based browsers';
    }
    if (option.source === 'MIDI' && this.midiBlocked()) {
      return 'Allow MIDI for this site (address-bar icon → Site settings → MIDI), then reload';
    }
    if (option.source === 'MIDI' && !this.midiAvailable()) {
      // No reload: the port list is watched, so the option unlocks on its own.
      return 'Connect a MIDI keyboard and switch it on — it will appear here';
    }
    return `${option.label} — ${option.hint}`;
  }
}

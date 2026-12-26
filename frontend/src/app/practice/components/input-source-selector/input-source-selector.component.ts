import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { MidiAccessState } from '../../../shared/services/midi-service.service';

/** How the learner is playing. */
export type InputSource = 'MIDI' | 'QWERTY' | 'TOUCH';

interface SourceOption {
  source: InputSource;
  icon: string;
  label: string;
  hint: string;
}

/** The inputs that are always there. MIDI has its own status pill instead. */
const SOURCES: readonly SourceOption[] = [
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
 * MIDI is a status pill rather than a plain button: it says whether the browser is
 * still looking, has a piano (and hears it), or was refused. It stays clickable in
 * every state, and the host decides what a click means.
 */
@Component({
  selector: 'app-input-source-selector',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="selector" role="group" aria-label="Input source">
      <button
        type="button"
        [class]="'midi midi--' + midiState()"
        [class.midi--active]="active() === 'MIDI'"
        [attr.aria-pressed]="active() === 'MIDI'"
        [title]="midiTitle()"
        (click)="midiStatus.emit()"
      >
        <span class="midi__dot" aria-hidden="true"></span>
        <span class="midi__name" aria-live="polite">{{ midiText() }}</span>
        @if (midiState() === 'connected') {
          @if (lastKeyName(); as key) {
            <!-- Tracked by the press count, so the same key twice flashes twice. -->
            @for (stamp of [lastKeyStamp()]; track stamp) {
              <span class="midi__key">MIDI live: {{ key }}</span>
            }
          } @else {
            <span class="midi__key midi__key--idle">Play any key</span>
          }
        }
      </button>

      @for (option of sources; track option.source) {
        <button
          type="button"
          class="option"
          [class.option--active]="active() === option.source"
          [attr.aria-pressed]="active() === option.source"
          [title]="option.label + ' — ' + option.hint"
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
      .option,
      .midi {
        display: inline-flex;
        align-items: center;
        gap: 0.3125rem;
        flex: none;
        padding: 0.3125rem 0.5625rem;
        border: 1px solid var(--color-border);
        border-radius: 0.4375rem;
        background: var(--color-surface-raised);
        color: var(--color-text-muted);
        font-size: 0.75rem;
        line-height: 1.2;
        white-space: nowrap;
        cursor: pointer;
        transition: border-color 0.15s ease, color 0.15s ease;
      }

      .option:hover,
      .midi:hover {
        border-color: var(--color-border-strong);
        color: var(--color-text);
      }

      .option--active,
      .midi--active {
        border-color: var(--color-cyan);
        background: #062630;
        color: var(--color-cyan-strong);
      }

      .option__icon { font-size: 0.875rem; line-height: 1; }
      .option__label,
      .midi__name { font-weight: 600; }

      .midi__name {
        max-width: 10rem;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .midi__dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background: var(--color-text-faint);
      }

      .midi--searching .midi__dot {
        background: var(--color-accent-strong);
        animation: searching 1s ease-in-out infinite alternate;
      }

      .midi--connected { color: var(--color-text); }

      .midi--connected .midi__dot {
        background: var(--color-cyan);
        box-shadow: 0 0 6px 1px var(--color-cyan);
      }

      .midi--blocked { border-color: var(--color-wrong); color: #fda4af; }
      .midi--blocked .midi__dot { background: var(--color-wrong); }

      .midi__key {
        padding: 0 0.375rem;
        border-radius: 999px;
        background: var(--color-cyan);
        color: var(--color-cyan-contrast);
        font-size: 0.6875rem;
        font-weight: 700;
        animation: key-flash 0.3s ease-out;
      }

      .midi__key--idle {
        background: var(--color-surface-sunken);
        color: var(--color-text-muted);
        animation: none;
      }

      @keyframes searching { to { opacity: 0.25; } }
      @keyframes key-flash { from { transform: scale(1.25); filter: brightness(1.4); } }

      .octave {
        display: inline-flex;
        align-items: center;
        gap: 0.1875rem;
        margin-left: 0.25rem;
        padding-left: 0.375rem;
        border-left: 1px solid var(--color-border);
      }

      .octave__btn {
        width: 1.25rem;
        height: 1.25rem;
        border: 1px solid var(--color-border);
        border-radius: 0.3125rem;
        background: var(--color-surface-raised);
        color: var(--color-text-muted);
        font-size: 0.8125rem;
        line-height: 1;
        cursor: pointer;
      }

      .octave__btn:hover {
        border-color: var(--color-border-strong);
        color: var(--color-text);
      }

      .octave__value {
        min-width: 1.5rem;
        text-align: center;
        font-size: 0.6875rem;
        font-variant-numeric: tabular-nums;
        color: var(--color-text-faint);
      }

      :is(.midi, .option, .octave__btn):focus-visible {
        outline: 2px solid var(--color-cyan);
        outline-offset: 2px;
      }

      /* Below this the bar is tight; the icon plus the title attribute still
         identify each option. */
      /* The piece title shares this row; give it the room on laptop widths. */
      @media (max-width: 1366px) {
        .midi__name { max-width: 6.5rem; }
      }

      @media (max-width: 1100px) {
        .midi__key--idle { display: none; }
      }

      @media (max-width: 900px) {
        .option__label { display: none; }
      }

      @media (prefers-reduced-motion: reduce) {
        .option, .midi { transition: none; }
        .midi__dot, .midi__key { animation: none !important; }
      }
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
  readonly midiAccess = input<MidiAccessState>('idle');
  readonly deviceName = input<string | null>(null);
  /** Last key pressed on the piano, and a count of presses. */
  readonly lastKeyName = input<string | null>(null);
  readonly lastKeyStamp = input<number>(0);
  readonly octave = input<number>(4);

  readonly select = output<InputSource>();
  /** The MIDI pill was clicked. */
  readonly midiStatus = output<void>();
  readonly octaveUp = output<void>();
  readonly octaveDown = output<void>();

  readonly sources = SOURCES;

  readonly midiState = computed(() => {
    if (!this.midiSupported() || this.midiAccess() === 'unsupported') return 'unsupported';
    if (this.midiBlocked()) return 'blocked';
    if (this.midiAvailable()) return 'connected';
    return this.midiAccess() === 'requesting' ? 'searching' : 'none';
  });

  readonly midiText = computed(() => {
    switch (this.midiState()) {
      case 'unsupported':
        return 'Chrome needed for MIDI';
      case 'blocked':
        return 'MIDI blocked';
      case 'connected':
        return this.deviceName() ?? 'MIDI keyboard';
      case 'searching':
        return 'Searching MIDI…';
      default:
        return 'No USB MIDI';
    }
  });

  readonly midiTitle = computed(() => {
    switch (this.midiState()) {
      case 'unsupported':
        return 'WebMIDI is only available in Chromium-based browsers. Click to switch between computer keys and touch.';
      case 'blocked':
        return 'MIDI is blocked for this site. Click to see how to allow it.';
      case 'connected':
        return `${this.midiText()} is connected — play any key to test it.`;
      case 'searching':
        return 'Asking the browser for MIDI devices…';
      default:
        // No reload: the port list is watched, so the piano appears on its own.
        return 'Plug in a USB piano and switch it on — it will appear here. Click to switch between computer keys and touch.';
    }
  });
}

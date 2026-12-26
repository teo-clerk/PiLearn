import { isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { midiToName } from '../../../practice/components/virtual-keyboard/keyboard-geometry';
import { MidiServiceService } from '../../services/midi-service.service';

interface TestKey {
  midi: number;
  label: string;
  isBlack: boolean;
}

const TEST_KEYS: readonly TestKey[] = [
  { midi: 60, label: 'C4', isBlack: false },
  { midi: 61, label: 'C#4', isBlack: true },
  { midi: 62, label: 'D4', isBlack: false },
  { midi: 63, label: 'D#4', isBlack: true },
  { midi: 64, label: 'E4', isBlack: false },
  { midi: 65, label: 'F4', isBlack: false },
  { midi: 66, label: 'F#4', isBlack: true },
  { midi: 67, label: 'G4', isBlack: false },
  { midi: 68, label: 'G#4', isBlack: true },
  { midi: 69, label: 'A4', isBlack: false },
  { midi: 70, label: 'A#4', isBlack: true },
  { midi: 71, label: 'B4', isBlack: false },
  { midi: 72, label: 'C5', isBlack: false },
];

/**
 * Persistent USB MIDI status + "play any key" live test strip.
 *
 * Gives a solo learner immediate hardware confirmation on the home workspace:
 * plug in the USB piano, press Middle C, see the exact device name and note
 * light up in cyan — or see clear Chrome/Chromium localhost permission guidance
 * and graceful QWERTY/touch fallback.
 */
@Component({
  selector: 'app-midi-tester',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="midi-hud" aria-label="USB MIDI connection status">
      <div class="midi-hud__head">
        <div
          class="status-pill"
          [class.status-pill--connected]="statusKind() === 'connected'"
          [class.status-pill--searching]="statusKind() === 'searching'"
          [class.status-pill--blocked]="statusKind() === 'blocked'"
          [class.status-pill--unsupported]="statusKind() === 'unsupported'"
          role="status"
          aria-live="polite"
        >
          <span class="status-pill__dot" aria-hidden="true"></span>
          <span class="status-pill__label">{{ statusLabel() }}</span>
        </div>

        @if (inputs().length > 1) {
          <label class="device-select">
            <span class="sr-only">Select MIDI input</span>
            <select (change)="onDeviceChange($event)">
              @for (dev of inputs(); track dev.id) {
                <option [value]="dev.id" [selected]="isEnabled(dev)">
                  {{ dev.name || dev.manufacturer || 'USB MIDI' }}
                </option>
              }
            </select>
          </label>
        }

        <div class="last-note" [class.last-note--lit]="lastNoteName() !== null" aria-live="polite">
          @if (lastNoteName(); as note) {
            <span class="last-note__tag">{{ lastSource() }}</span>
            <strong class="last-note__pitch">{{ note }}</strong>
          } @else {
            <span class="last-note__idle">Play any key to test</span>
          }
        </div>
      </div>

      <div class="mini-keys" role="group" aria-label="Play any key test strip">
        @for (key of whiteKeys; track key.midi) {
          <button
            type="button"
            class="mkey mkey--white"
            [class.mkey--lit]="isKeyLit(key.midi)"
            [attr.aria-label]="'Test ' + key.label"
            (pointerdown)="onTestKeyDown(key.midi)"
            (pointerup)="onTestKeyUp(key.midi)"
            (pointerleave)="onTestKeyUp(key.midi)"
          >
            <span class="mkey__lbl">{{ key.label }}</span>
          </button>
        }
        <div class="mini-keys__blacks" aria-hidden="true">
          @for (bk of blackKeys; track bk.midi) {
            <button
              type="button"
              tabindex="-1"
              class="mkey mkey--black"
              [style.grid-column]="bk.col + ' / span 2'"
              [class.mkey--lit]="isKeyLit(bk.midi)"
              (pointerdown)="onTestKeyDown(bk.midi)"
              (pointerup)="onTestKeyUp(bk.midi)"
              (pointerleave)="onTestKeyUp(bk.midi)"
            ></button>
          }
        </div>
      </div>

      @if (statusKind() === 'blocked') {
        <p class="midi-hud__help midi-hud__help--warn" role="alert">
          <strong>MIDI access is blocked.</strong> In Chrome or Chromium on
          <code>localhost</code>, click the site settings icon left of the address bar →
          <strong>MIDI devices → Allow</strong>, then reload. QWERTY and on-screen keys work now.
        </p>
      } @else if (statusKind() === 'unsupported') {
        <p class="midi-hud__help">
          WebMIDI requires <strong>Chrome, Chromium, or Brave</strong> on
          <code>localhost</code>. You can still practise with your computer keyboard or touch.
        </p>
      } @else if (statusKind() === 'none') {
        <p class="midi-hud__help">
          Plug in your USB MIDI piano and switch it on — it connects automatically without
          reloading. No keyboard handy? QWERTY and click/touch work immediately.
        </p>
      } @else if (statusKind() === 'connected') {
        <p class="midi-hud__help midi-hud__help--ok">
          Hot-plug active. Press any key on <strong>{{ deviceName() }}</strong> to verify
          signal, then launch your next lesson.
        </p>
      }
    </section>
  `,
  styles: [
    `
      :host { display: block; }

      .midi-hud {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 1rem 1.1rem;
        border: 1px solid var(--color-border, #232b3d);
        border-radius: 14px;
        background: var(--color-surface, #0e121b);
      }

      .midi-hud__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.6rem;
        flex-wrap: wrap;
      }

      .status-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.45rem;
        padding: 0.3rem 0.7rem;
        border: 1px solid var(--color-border, #232b3d);
        border-radius: 999px;
        background: var(--color-surface-sunken, #07090f);
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--color-text-muted, #94a3b8);
      }

      .status-pill__dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--color-text-faint, #64748b);
        flex: none;
      }

      .status-pill--connected {
        border-color: color-mix(in srgb, var(--color-cyan, #22d3ee) 55%, transparent);
        color: var(--color-cyan-strong, #67e8f9);
      }
      .status-pill--connected .status-pill__dot {
        background: var(--color-cyan, #22d3ee);
        box-shadow: 0 0 0 3px rgb(34 211 238 / 22%);
      }

      .status-pill--searching {
        border-color: color-mix(in srgb, var(--color-accent, #8b5cf6) 50%, transparent);
        color: var(--color-accent-strong, #a78bfa);
      }
      .status-pill--searching .status-pill__dot {
        background: var(--color-accent, #8b5cf6);
        animation: midi-pulse 1.2s ease-in-out infinite;
      }

      .status-pill--blocked {
        border-color: color-mix(in srgb, var(--color-warn, #f59e0b) 55%, transparent);
        color: #fcd34d;
      }
      .status-pill--blocked .status-pill__dot {
        background: var(--color-warn, #f59e0b);
      }

      .status-pill--unsupported {
        opacity: 0.85;
      }

      @keyframes midi-pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.4; transform: scale(0.85); }
      }

      .device-select select {
        padding: 0.25rem 0.55rem;
        border: 1px solid var(--color-border, #232b3d);
        border-radius: 8px;
        background: var(--color-surface-raised, #161c2a);
        color: var(--color-text, #f1f5f9);
        font-size: 0.75rem;
      }

      .last-note {
        display: inline-flex;
        align-items: center;
        gap: 0.4rem;
        padding: 0.25rem 0.65rem;
        border: 1px solid var(--color-border, #232b3d);
        border-radius: 8px;
        background: var(--color-surface-sunken, #07090f);
        font-size: 0.74rem;
        font-family: var(--font-mono, monospace);
        color: var(--color-text-faint, #64748b);
        transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
      }

      .last-note--lit {
        border-color: var(--color-cyan, #22d3ee);
        background: rgb(34 211 238 / 12%);
        color: var(--color-cyan-strong, #67e8f9);
      }

      .last-note__tag {
        font-size: 0.65rem;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        opacity: 0.8;
      }

      .last-note__pitch {
        font-size: 0.82rem;
        font-weight: 700;
      }

      .mini-keys {
        position: relative;
        display: grid;
        grid-template-columns: repeat(8, minmax(0, 1fr));
        gap: 2px;
        height: 3.1rem;
        padding: 3px;
        border-radius: 9px;
        background: var(--color-surface-sunken, #07090f);
        border: 1px solid var(--color-border, #232b3d);
        user-select: none;
      }

      .mkey {
        border: 0;
        cursor: pointer;
        transition: background-color 80ms ease, box-shadow 80ms ease;
      }

      .mkey--white {
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding-bottom: 0.22rem;
        border-radius: 4px;
        background: #e2e8f0;
        color: #475569;
        font-size: 0.62rem;
        font-family: var(--font-mono, monospace);
        font-weight: 600;
      }

      .mkey--white:hover { background: #f8fafc; }

      .mkey--white.mkey--lit {
        background: var(--color-cyan, #22d3ee);
        color: var(--color-cyan-contrast, #041d24);
        box-shadow: 0 0 12px rgb(34 211 238 / 55%);
      }

      .mini-keys__blacks {
        position: absolute;
        inset: 3px 3px auto 3px;
        height: 58%;
        display: grid;
        grid-template-columns: repeat(16, minmax(0, 1fr));
        pointer-events: none;
      }

      .mkey--black {
        margin: 0 22%;
        border-radius: 0 0 4px 4px;
        background: #0f172a;
        border: 1px solid #334155;
        pointer-events: auto;
      }

      .mkey--black.mkey--lit {
        background: var(--color-cyan, #22d3ee);
        border-color: var(--color-cyan-strong, #67e8f9);
        box-shadow: 0 0 10px rgb(34 211 238 / 65%);
      }

      .mkey:focus-visible,
      .device-select select:focus-visible {
        outline: 2px solid var(--color-cyan, #22d3ee);
        outline-offset: 2px;
      }

      .midi-hud__help {
        margin: 0;
        font-size: 0.76rem;
        line-height: 1.45;
        color: var(--color-text-muted, #94a3b8);
      }

      .midi-hud__help code {
        padding: 0.08rem 0.3rem;
        border-radius: 4px;
        background: var(--color-surface-raised, #161c2a);
        color: var(--color-text, #f1f5f9);
        font-family: var(--font-mono, monospace);
        font-size: 0.72rem;
      }

      .midi-hud__help--warn {
        padding: 0.55rem 0.7rem;
        border-radius: 8px;
        border: 1px solid color-mix(in srgb, var(--color-warn, #f59e0b) 45%, transparent);
        background: rgb(245 158 11 / 10%);
        color: #fde68a;
      }

      .midi-hud__help--ok {
        color: var(--color-text-muted, #94a3b8);
      }
      .midi-hud__help--ok strong {
        color: var(--color-cyan-strong, #67e8f9);
      }

      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }

      @media (prefers-reduced-motion: reduce) {
        .status-pill--searching .status-pill__dot { animation: none; }
        .mkey, .last-note { transition: none; }
      }
    `,
  ],
})
export class MidiTesterComponent {
  private readonly midi = inject(MidiServiceService);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly destroyRef = inject(DestroyRef);

  private clearTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly heldState = signal<readonly number[]>([]);
  readonly lastNoteName = signal<string | null>(null);
  readonly lastSource = signal<'MIDI' | 'TEST'>('MIDI');

  readonly whiteKeys = TEST_KEYS.filter((k) => !k.isBlack);
  readonly blackKeys: readonly { midi: number; col: number }[] = [
    { midi: 61, col: 2 },
    { midi: 63, col: 4 },
    { midi: 66, col: 8 },
    { midi: 68, col: 10 },
    { midi: 70, col: 12 },
  ];

  readonly inputs = this.midi.connectedInputs;
  readonly deviceName = this.midi.activeInputName;

  readonly statusKind = computed<'searching' | 'connected' | 'blocked' | 'unsupported' | 'none'>(() => {
    const state = this.midi.midiAccessState();
    if (state === 'requesting') return 'searching';
    if (state === 'denied') return 'blocked';
    if (state === 'unsupported') return 'unsupported';
    if (this.midi.hasConnectedInput()) return 'connected';
    return 'none';
  });

  readonly statusLabel = computed(() => {
    switch (this.statusKind()) {
      case 'searching':
        return 'Searching for USB MIDI…';
      case 'connected':
        return `Connected · ${this.deviceName() ?? 'USB MIDI'}`;
      case 'blocked':
        return 'MIDI permission blocked';
      case 'unsupported':
        return 'WebMIDI unavailable';
      default:
        return 'No USB MIDI device';
    }
  });

  constructor() {
    if (this.isBrowser) {
      void this.midi.ensureMidiAccess();
      this.midi.midiEvents$
        .pipe(takeUntilDestroyed())
        .subscribe((ev) => {
          if (ev.type === 'down') {
            this.lightNote(ev.note, 'MIDI');
          } else {
            this.unlightNote(ev.note);
          }
        });
    }

    this.destroyRef.onDestroy(() => {
      if (this.clearTimer) clearTimeout(this.clearTimer);
    });
  }

  isKeyLit(midi: number): boolean {
    return this.heldState().some((n) => n === midi || (n % 12 === midi % 12 && (n < 60 || n > 72)));
  }

  isEnabled(device: MIDIInput): boolean {
    return this.midi.isInputMidiDeviceEnabled(device);
  }

  onDeviceChange(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const found = this.inputs().find((d) => d.id === id);
    if (found) this.midi.setInputDeviceEnabled(found, true);
  }

  onTestKeyDown(midi: number): void {
    this.lightNote(midi, 'TEST');
  }

  onTestKeyUp(midi: number): void {
    this.unlightNote(midi);
  }

  private lightNote(midi: number, source: 'MIDI' | 'TEST'): void {
    this.heldState.update((notes) => (notes.includes(midi) ? notes : [...notes, midi]));
    this.lastSource.set(source);
    this.lastNoteName.set(midiToName(midi));
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTimer = setTimeout(() => {
      if (this.heldState().length === 0) {
        this.lastNoteName.set(null);
      }
    }, 1800);
  }

  private unlightNote(midi: number): void {
    this.heldState.update((notes) => notes.filter((n) => n !== midi));
  }
}

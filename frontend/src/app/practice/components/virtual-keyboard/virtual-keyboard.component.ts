import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  MIDI_A0,
  MIDI_C8,
  buildKeyboardLayout,
  nameToMidi,
  type KeyLayout,
} from './keyboard-geometry';

/** Visual state of a key, in precedence order (highest wins). */
export type KeyState = 'error' | 'correct' | 'active' | 'expected' | 'home' | 'idle';

export interface KeyPressEvent {
  midi: number;
  name: string;
}

/**
 * Native SVG piano keyboard.
 *
 * Replaces `@jesperdj/pianokeys`, which was pulled from an unpinned GitHub fork
 * (`github:piano-ml/pianokeys`). That dependency made builds unreproducible and broke
 * `npm install` anywhere git-protocol fetches are disabled — which is most CI sandboxes.
 * The whole API used from it was one constructor plus `fillKey`/`clearKey`.
 *
 * Rendering is SVG rather than canvas because the keyboard is a static shape with a
 * handful of colour changes per second. SVG gets hit-testing, focus and accessibility
 * from the browser; canvas would mean reimplementing all three.
 */
@Component({
  selector: 'app-virtual-keyboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      class="virtual-keyboard"
      [attr.viewBox]="viewBox()"
      [attr.height]="keyHeight()"
      preserveAspectRatio="xMidYMid meet"
      role="group"
      [attr.aria-label]="ariaLabel()"
    >
      @for (key of layout().keys; track key.midi) {
        <rect
          [attr.x]="key.x"
          [attr.y]="0"
          [attr.width]="key.width"
          [attr.height]="key.height"
          [attr.rx]="key.isBlack ? 2 : 3"
          [attr.class]="cssClassFor(key)"
          [attr.fill]="fillFor(key)"
          [attr.tabindex]="interactive() ? 0 : -1"
          role="button"
          [attr.aria-label]="labelFor(key)"
          [attr.aria-pressed]="stateFor(key.midi) === 'active'"
          (pointerdown)="onPointerDown($event, key)"
          (pointerenter)="onPointerEnter(key)"
          (pointerleave)="onPointerLeave(key)"
          (pointerup)="onPointerUp(key)"
          (pointercancel)="onPointerUp(key)"
          (keydown.enter)="onPointerDown($event, key)"
          (keydown.space)="onPointerDown($event, key)"
          (keyup.enter)="onPointerUp(key)"
          (keyup.space)="onPointerUp(key)"
        />
      }

      <!-- Pitch names, for learners who cannot yet read notation. Drawn near the top
           of the key so they never collide with the QWERTY hints at the bottom: a
           beginner on a computer keyboard needs BOTH — which note, and which key. -->
      @if (showNoteLabels()) {
        @for (key of layout().keys; track key.midi) {
          @if (noteLabels().get(key.midi); as name) {
            <text
              [attr.x]="key.x + key.width / 2"
              [attr.y]="key.isBlack ? 18 : 20"
              [attr.class]="key.isBlack ? 'note-name note-name--black' : 'note-name'"
            >{{ name }}</text>
          }
        }
      }

      <!-- QWERTY hint labels. Rendered after the keys so they paint on top;
           pointer-events are off so they never swallow a press. -->
      @if (showKeyHints()) {
        @for (key of layout().keys; track key.midi) {
          @if (keyHints().get(key.midi); as hint) {
            <text
              [attr.x]="key.x + key.width / 2"
              [attr.y]="key.height - (key.isBlack ? 6 : 8)"
              [attr.class]="key.isBlack ? 'hint hint--black' : 'hint hint--white'"
            >{{ hint }}</text>
          }
        }
      }
    </svg>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        line-height: 0;
      }

      .virtual-keyboard {
        display: block;
        width: 100%;
        touch-action: none;
        user-select: none;
      }

      .key {
        stroke: #33333355;
        stroke-width: 0.5;
        /* Only paint transitions animate: geometry never changes at runtime, and
           animating it would force layout on every MIDI event. */
        transition: fill 60ms ease-out;
      }

      .key--white {
        fill: #fdfdfd;
      }

      .key--black {
        fill: #1b1b1b;
        stroke: #00000088;
      }

      /* Violet is the note to play, cyan a right or sounding one, rose a wrong one. */
      .key--expected.key--white {
        fill: #ddd6fe;
        stroke: #8b5cf6;
      }
      .key--expected.key--black {
        fill: #5b21b6;
        stroke: #a78bfa;
      }

      /* Where the hand starts, shown before a run. Paler than "expected" and off its
         hue, so it never reads as the note to play now, nor as a verdict. */
      .key--home.key--white {
        fill: #e2e8f0;
      }
      .key--home.key--black {
        fill: #334155;
      }

      .key--active.key--white {
        fill: #38bdf8;
      }
      .key--active.key--black {
        fill: #0284c7;
      }

      /* Verdict flashes. Both animate rather than simply recolouring: a static
         colour change at 60ms is easy to miss mid-phrase, whereas a brief overshoot
         in brightness and stroke reads as a reaction to what you just did. The host
         removes the class after the animation, so the next press replays it. */
      .key--correct.key--white,
      .key--correct.key--black {
        fill: #22d3ee;
        stroke: #a5f3fc;
        stroke-width: 1.5;
        animation: key-correct 380ms ease-out;
      }

      .key--error.key--white,
      .key--error.key--black {
        fill: #f43f5e;
        stroke: #fecdd3;
        stroke-width: 1.5;
        animation: key-wrong 380ms ease-out;
      }

      @keyframes key-correct {
        0%   { fill: #67e8f9; stroke-width: 3; }
        45%  { fill: #22d3ee; stroke-width: 2; }
        100% { fill: #22d3ee; stroke-width: 1.5; }
      }

      /* A lateral nudge rather than a colour ramp: "shake" is the conventional
         signal for rejection and it does not rely on the learner distinguishing two
         shades of red. Translation only, so it never triggers layout. */
      @keyframes key-wrong {
        0%   { fill: #fda4af; transform: translateX(0); }
        20%  { transform: translateX(-1.5px); }
        45%  { fill: #f43f5e; transform: translateX(1.5px); }
        70%  { transform: translateX(-1px); }
        100% { fill: #f43f5e; transform: translateX(0); }
      }

      .key:focus-visible {
        outline: none;
        stroke: var(--color-cyan, #22d3ee);
        stroke-width: 2;
      }

      .hint {
        font-size: 7px;
        font-weight: 600;
        text-anchor: middle;
        pointer-events: none;
        user-select: none;
      }

      .hint--white { fill: #8a8f98; }

      /* Larger and darker than the QWERTY hints: this is what a beginner is actually
         reading, whereas the hint is a lookup they consult once. */
      .note-name {
        font-size: 9px;
        font-weight: 700;
        text-anchor: middle;
        pointer-events: none;
        user-select: none;
        fill: #1e293b;
      }

      .note-name--black { fill: #f1f5f9; }
      .hint--black { fill: #cfd4dc; }

      @media (prefers-reduced-motion: reduce) {
        .key {
          transition: none;
        }
        /* The colours still carry the verdict; only the motion is dropped. */
        .key--correct.key--white,
        .key--correct.key--black,
        .key--error.key--white,
        .key--error.key--black {
          animation: none;
        }
      }
    `,
  ],
})
export class VirtualKeyboardComponent {
  /** Lowest sounding key. Defaults to A0 (a full 88-key piano). */
  readonly lowestMidi = input<number>(MIDI_A0);
  readonly highestMidi = input<number>(MIDI_C8);
  readonly keyHeight = input<number>(120);

  /** Keys currently held down, from WebMIDI input. */
  readonly activeMidiNotes = input<readonly number[]>([]);
  /** Keys the current practice step expects. */
  readonly expectedNotes = input<readonly number[]>([]);
  /** Keys played that should not have been — instant visual feedback. */
  readonly errorNotes = input<readonly number[]>([]);
  /** Keys just played correctly. Transient: the host clears these after a beat. */
  readonly correctNotes = input<readonly number[]>([]);
  /** Keys under the hand's starting position, shown before a run begins. */
  readonly homeNotes = input<readonly number[]>([]);

  /** Whether clicking or keyboard-focusing a key emits events. */
  readonly interactive = input<boolean>(true);

  /** MIDI note -> QWERTY key label, shown on the keys in computer-keyboard mode. */
  readonly keyHints = input<ReadonlyMap<number, string>>(new Map());
  readonly showKeyHints = input<boolean>(false);

  /** MIDI note -> pitch name ("C4"), for learners still finding the keys. */
  readonly noteLabels = input<ReadonlyMap<number, string>>(new Map());
  readonly showNoteLabels = input<boolean>(false);

  readonly keyDown = output<KeyPressEvent>();
  readonly keyUp = output<KeyPressEvent>();
  /** Emitted when a drag ends off-keyboard; the host should clear every held note. */
  readonly releaseAll = output<void>();

  /**
   * Imperative colour overrides, for the legacy `PlayerKeyboardService` facade.
   *
   * The declarative inputs above are the intended API. This exists so the existing
   * velocity-graded highlighting keeps working during the migration without a rewrite
   * of the player services.
   */
  private readonly overrides = signal<ReadonlyMap<number, string>>(new Map());

  /**
   * Whether a pointer is currently down anywhere on the keyboard.
   *
   * Enables glissando: dragging across keys should sound each one in turn. Tracked on
   * the component rather than per-key because `pointerenter` fires on the key being
   * entered, which has no idea a drag is in progress.
   */
  private pointerIsDown = false;

  /**
   * Keys this component has emitted `keyDown` for and not yet released.
   *
   * Tracked because a glissando presses keys the host never asked about: dragging
   * across the keyboard fired `keyDown` on every key entered and `keyUp` on none of
   * them, so every key crossed stayed lit and sounding for the rest of the session.
   * Nothing can release a note it does not know is held.
   */
  private readonly held = new Set<number>();

  private readonly activeSet = computed(() => new Set(this.activeMidiNotes()));
  private readonly expectedSet = computed(() => new Set(this.expectedNotes()));
  private readonly errorSet = computed(() => new Set(this.errorNotes()));
  private readonly correctSet = computed(() => new Set(this.correctNotes()));
  private readonly homeSet = computed(() => new Set(this.homeNotes()));

  readonly layout = computed(() =>
    // Fixed white-key width in viewBox units; the SVG scales it to the host width, so
    // the keyboard is responsive without recomputing geometry on resize.
    buildKeyboardLayout(this.lowestMidi(), this.highestMidi(), 24, this.keyHeight()),
  );

  readonly viewBox = computed(() => {
    const { width, height } = this.layout();
    return `0 0 ${width} ${height}`;
  });

  readonly ariaLabel = computed(() => {
    const { whiteKeyCount } = this.layout();
    return `Piano keyboard, ${whiteKeyCount} white keys`;
  });

  stateFor(midi: number): KeyState {
    // Precedence matters: a wrong note must read as wrong even while it is held, and
    // even if it happens to also be expected later in the bar. A confirmed-correct
    // note outranks merely being held, so the learner sees the verdict rather than
    // the mechanical fact that a key is down.
    if (this.errorSet().has(midi)) return 'error';
    if (this.correctSet().has(midi)) return 'correct';
    if (this.activeSet().has(midi)) return 'active';
    if (this.expectedSet().has(midi)) return 'expected';
    // Below "expected": once the run wants a key, that outranks where the hand rested.
    if (this.homeSet().has(midi)) return 'home';
    return 'idle';
  }

  cssClassFor(key: KeyLayout): string {
    const state = this.stateFor(key.midi);
    const colour = key.isBlack ? 'key--black' : 'key--white';
    return state === 'idle' ? `key ${colour}` : `key ${colour} key--${state}`;
  }

  /** An imperative override wins; otherwise CSS drives the colour. */
  fillFor(key: KeyLayout): string | null {
    return this.overrides().get(key.midi) ?? null;
  }

  labelFor(key: KeyLayout): string {
    const state = this.stateFor(key.midi);
    const described =
      state === 'active' ? 'pressed' : state === 'home' ? 'starting position' : state;
    const suffix = state === 'idle' ? '' : `, ${described}`;

    return `${key.name}${suffix}`;
  }

  onPointerDown(event: Event, key: KeyLayout): void {
    if (!this.interactive()) return;
    event.preventDefault();

    // No pointer capture: capturing would route every subsequent pointerenter to the
    // origin key and defeat glissando. Releases outside the keyboard are handled by
    // the window-level pointerup below.
    this.pointerIsDown = true;
    this.press(key);
  }

  /** Glissando: entering a key with the pointer held sounds it. */
  onPointerEnter(key: KeyLayout): void {
    if (!this.interactive() || !this.pointerIsDown) return;
    this.press(key);
  }

  /**
   * Leaving a key mid-drag releases it.
   *
   * The other half of glissando, and the half that was missing. Without it every key
   * the pointer crossed stayed held: a single drag across two octaves left two dozen
   * keys lit yellow and two dozen notes sounding, with no way to stop them.
   */
  onPointerLeave(key: KeyLayout): void {
    if (!this.interactive() || !this.pointerIsDown) return;
    this.release(key);
  }

  onPointerUp(key: KeyLayout): void {
    if (!this.interactive()) return;
    this.pointerIsDown = false;
    this.release(key);
  }

  /**
   * Release everything when the pointer is lifted anywhere.
   *
   * A drag frequently ends off the keyboard entirely — over the score, outside the
   * window. Every key still held is released individually so the host stops each note,
   * and `releaseAll` follows as a belt-and-braces sweep of any state the host holds
   * that this component does not know about.
   */
  @HostListener('window:pointerup')
  @HostListener('window:pointercancel')
  @HostListener('window:blur')
  onWindowPointerUp(): void {
    if (!this.pointerIsDown && this.held.size === 0) return;
    this.pointerIsDown = false;

    for (const midi of [...this.held]) {
      const key = this.layout().keys.find((candidate) => candidate.midi === midi);
      if (key) this.keyUp.emit({ midi: key.midi, name: key.name });
    }
    this.held.clear();
    this.releaseAll.emit();
  }

  /** Sound a key, unless it is already sounding — re-entering must not re-trigger. */
  private press(key: KeyLayout): void {
    if (this.held.has(key.midi)) return;
    this.held.add(key.midi);
    this.keyDown.emit({ midi: key.midi, name: key.name });
  }

  private release(key: KeyLayout): void {
    if (!this.held.delete(key.midi)) return;
    this.keyUp.emit({ midi: key.midi, name: key.name });
  }

  // ── Imperative facade (pianokeys compatibility) ────────────────────────────

  /** Paint a key. `name` is scientific pitch notation, e.g. "C#4". */
  fillKey(name: string, colour = '#ffe600'): void {
    const midi = nameToMidi(name);
    if (midi === null) return;
    this.overrides.update((current) => new Map(current).set(midi, colour));
  }

  /** Clear an imperative override, returning the key to its declarative state. */
  clearKey(name: string): void {
    const midi = nameToMidi(name);
    if (midi === null) return;
    this.overrides.update((current) => {
      if (!current.has(midi)) return current;
      const next = new Map(current);
      next.delete(midi);
      return next;
    });
  }

  clearAllKeys(): void {
    if (this.overrides().size === 0) return;
    this.overrides.set(new Map());
  }
}

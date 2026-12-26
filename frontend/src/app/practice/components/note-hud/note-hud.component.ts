import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { NoteVerdict } from '../../services/practice-session.service';

/** Note names for display. Sharps only — matches how the keys are labelled. */
const PITCH_NAMES = [
  'C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B',
] as const;

/** How far from the target beat, as a fraction of it, still reads "On time" in Wait mode. */
const PACE_TOLERANCE = 0.2;

export interface HudNote {
  midi: number;
  /** Beats, so "half note" can be named rather than shown in seconds. */
  durationBeats: number;
}

/** When a right note landed, relative to when it was due. Negative ms is early. */
export interface TimingReadout {
  verdict: 'CORRECT' | 'EARLY' | 'LATE';
  deltaMs: number;
}

/** The timing of a scored press, or null when nothing was due to measure it against. */
export function timingOf(
  hit: { verdict: NoteVerdict; deviationMs: number | null } | null,
): TimingReadout | null {
  if (!hit || hit.deviationMs === null) return null;
  const { verdict, deviationMs } = hit;
  if (verdict !== 'CORRECT' && verdict !== 'EARLY' && verdict !== 'LATE') return null;
  return { verdict, deltaMs: Math.round(deviationMs) };
}

/**
 * Pacing between two Wait-for-Me notes, against the beats that separate them in the score.
 *
 * For display only: Wait-for-Me has no clock and nothing here is scored.
 */
export function paceTiming(elapsedMs: number, beats: number, bpm: number): TimingReadout | null {
  if (beats <= 0 || bpm <= 0) return null;
  const targetMs = (beats * 60_000) / bpm;
  const deltaMs = Math.round(elapsedMs - targetMs);
  if (Math.abs(deltaMs) <= targetMs * PACE_TOLERANCE) return { verdict: 'CORRECT', deltaMs };
  return { verdict: deltaMs < 0 ? 'EARLY' : 'LATE', deltaMs };
}

export function timingText({ verdict, deltaMs }: TimingReadout): string {
  if (verdict === 'CORRECT') return 'On time';
  const word = verdict === 'EARLY' ? 'Early' : 'Late';
  const ms = Math.abs(Math.round(deltaMs));
  return ms > 0 ? `${word} · ${ms} ms` : word;
}

interface Pill {
  text: string;
  tone: 'good' | 'timing' | 'bad';
}

/**
 * Floating HUD showing what to play next and how the last note went.
 *
 * Sits beside the cursor rather than in the header: a learner reading the score is
 * looking at the staff, and feedback three hundred pixels away in a toolbar is feedback
 * they will not see.
 */
@Component({
  selector: 'app-note-hud',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="hud" [class.hud--idle]="targetNotes().length === 0">
      <div class="hud__section">
        <span class="hud__label">Next</span>
        @if (targetNotes().length > 0) {
          @if (anyKey()) {
            <!-- A rhythm stage scores timing alone. Naming a pitch here told the
                 learner the exact opposite of "any key counts"; the duration stays,
                 because the beat's length is the one thing they are being asked for. -->
            <span class="hud__notes">
              <span class="note-chip note-chip--any">ANY KEY</span>
            </span>
          } @else {
            <span class="hud__notes">
              @for (note of targetNotes(); track note.midi) {
                <span class="note-chip" [class.note-chip--sharp]="isSharp(note.midi)">
                  {{ noteName(note.midi) }}
                </span>
              }
            </span>
          }
          @if (durationLabel(); as label) {
            <span class="hud__duration">{{ label }}</span>
          }
        } @else {
          <span class="hud__notes hud__notes--empty">—</span>
        }
      </div>

      @if (pill(); as result) {
        <div
          class="pill"
          [class.pill--good]="result.tone === 'good'"
          [class.pill--timing]="result.tone === 'timing'"
          [class.pill--bad]="result.tone === 'bad'"
          role="status"
          aria-live="polite"
        >{{ result.text }}</div>
      }
    </div>
  `,
  styles: [
    `
      /* inline-block, not block. As a block child of the shrink-to-fit
         \`.hud-anchor\` (absolutely positioned with only \`right\` set) it took the
         full available width back to the score's left edge, so the pill inside it
         laid out from the far right and ran off the screen. */
      :host { display: inline-block; pointer-events: none; }

      .hud {
        display: inline-flex; align-items: center; gap: 0.7rem;
        padding: 0.4rem 0.7rem;
        border: 1px solid var(--color-border-strong);
        border-radius: 999px;
        background: var(--color-surface);
        color: var(--color-text);
        box-shadow: 0 4px 16px rgb(0 0 0 / 30%);
        font-size: 0.78rem;
      }
      .hud--idle { opacity: 0.6; }

      .hud__section { display: flex; align-items: center; gap: 0.4rem; }
      .hud__label {
        font-size: 0.6rem; text-transform: uppercase; letter-spacing: 0.05em;
        color: var(--color-text-muted);
      }
      .hud__notes { display: inline-flex; gap: 0.2rem; }
      .hud__notes--empty { color: var(--color-text-faint); }
      .hud__duration { font-size: 0.68rem; color: var(--color-text-muted); }

      /* Violet is "the note to play", here and on the keys. */
      .note-chip {
        display: inline-block; min-width: 1.9rem; text-align: center;
        padding: 0.1rem 0.3rem; border: 1px solid var(--color-accent); border-radius: 5px;
        background: #2a1a5e; color: #ede9fe;
        font-weight: 600; font-variant-numeric: tabular-nums;
      }
      .note-chip--sharp { background: #5b21b6; }
      .note-chip--any { letter-spacing: 0.04em; font-size: 0.62rem; }

      .pill {
        padding: 0.15rem 0.6rem; border: 1px solid; border-radius: 999px;
        font-size: 0.74rem; font-weight: 700; white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .pill--good { background: #062630; border-color: var(--color-cyan); color: var(--color-cyan-strong); }
      .pill--timing { background: #2b1d07; border-color: var(--color-warn); color: #fcd34d; }
      .pill--bad { background: #2d1019; border-color: var(--color-wrong); color: #fda4af; }

      @media (max-width: 640px) {
        .hud__label, .hud__duration { display: none; }
      }
    `,
  ],
})
export class NoteHudComponent {
  readonly targetNotes = input<readonly HudNote[]>([]);
  /** True on a rhythm stage: show "ANY KEY" instead of pitches — pitch is not scored. */
  readonly anyKey = input<boolean>(false);
  readonly lastVerdict = input<NoteVerdict | null>(null);
  /** Timing of the last right note; null when none was measured. */
  readonly timing = input<TimingReadout | null>(null);
  readonly lastPlayedName = input<string | null>(null);
  readonly lastExpectedName = input<string | null>(null);

  readonly pill = computed<Pill | null>(() => {
    const verdict = this.lastVerdict();
    if (!verdict) return null;
    if (verdict === 'MISSED') return { text: 'Missed', tone: 'bad' };
    if (verdict === 'WRONG') return { text: this.wrongText(), tone: 'bad' };

    const timing = this.timing();
    if (timing) {
      return { text: timingText(timing), tone: timing.verdict === 'CORRECT' ? 'good' : 'timing' };
    }
    if (verdict === 'CORRECT') return { text: 'Correct', tone: 'good' };
    return { text: verdict === 'EARLY' ? 'Early' : 'Late', tone: 'timing' };
  });

  isSharp(midi: number): boolean {
    return PITCH_NAMES[midi % 12].includes('♯');
  }

  /** MIDI number to scientific pitch notation, e.g. 61 → C♯4. */
  noteName(midi: number): string {
    return `${PITCH_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
  }

  /**
   * Name the note value rather than printing seconds.
   *
   * "Half note" is something a learner can act on; "1.04 s" is not. Dotted values are
   * detected by the 1.5× relationship so they are named correctly.
   */
  readonly durationLabel = computed(() => {
    const notes = this.targetNotes();
    if (notes.length === 0) return '';

    const beats = notes[0].durationBeats;
    const names: [number, string][] = [
      [4, 'whole'],
      [3, 'dotted half'],
      [2, 'half'],
      [1.5, 'dotted quarter'],
      [1, 'quarter'],
      [0.75, 'dotted eighth'],
      [0.5, 'eighth'],
      [0.25, 'sixteenth'],
    ];

    for (const [value, name] of names) {
      if (Math.abs(beats - value) < 0.05) return name;
    }
    return '';
  });

  private wrongText(): string {
    const played = this.lastPlayedName();
    if (!played) return 'Wrong note';
    const expected = this.lastExpectedName();
    return expected ? `Played ${played} · Expected ${expected}` : `Wrong · Played ${played}`;
  }
}

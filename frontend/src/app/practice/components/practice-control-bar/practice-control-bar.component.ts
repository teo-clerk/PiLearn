import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { HandMode } from '../../../core/score/score-document.model';
import type { MidiAccessState } from '../../../shared/services/midi-service.service';
import { PracticeAudioService } from '../../services/practice-audio.service';
import {
  type CountInBars,
  PracticeSessionService,
} from '../../services/practice-session.service';
import {
  type InputSource,
  InputSourceSelectorComponent,
} from '../input-source-selector/input-source-selector.component';

/**
 * The single control surface for the practice screen.
 *
 * Replaces `practice-header` plus the bottom transport bar plus three stacked banners.
 * Those six elements had grown to about 40% of the viewport, which left the sheet
 * music — the thing the learner is actually reading — in a strip. Everything a learner
 * touches during a session now lives in one bar of three dense rows:
 *
 *   1. identity: where they are, how far through, how they are playing, and the way out
 *   2. exercise: which chunk, and moving between chunks
 *   3. transport: play, tempo, metronome, hands
 *
 * What the current exercise ASKS for is `StageStripComponent`, rendered just below by
 * the host — it is a status readout, and everything in this bar is a control.
 *
 * Injects the session and audio services directly rather than taking thirty inputs.
 * Only the three actions the host genuinely owns — the ones that coordinate audio,
 * MIDI and session together — are emitted upward.
 */
@Component({
  selector: 'app-practice-control-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InputSourceSelectorComponent, RouterLink],
  templateUrl: './practice-control-bar.component.html',
  styleUrl: './practice-control-bar.component.css',
})
export class PracticeControlBarComponent {
  private readonly session = inject(PracticeSessionService);
  private readonly audio = inject(PracticeAudioService);

  // ── Host-owned state ───────────────────────────────────────────────────────
  readonly beatPulse = input<number>(0);
  readonly isCountingIn = input<boolean>(false);
  readonly inputSource = input<InputSource>('TOUCH');
  readonly qwertyOctave = input<number>(4);
  readonly midiAvailable = input<boolean>(false);
  readonly midiSupported = input<boolean>(false);
  readonly midiBlocked = input<boolean>(false);
  readonly midiAccess = input<MidiAccessState>('idle');
  readonly midiDeviceName = input<string | null>(null);
  readonly midiLastKey = input<string | null>(null);
  readonly midiKeyStamp = input<number>(0);
  /** A built-in path piece: the way out leads back to the path, not the library. */
  readonly isStarterPiece = input<boolean>(false);
  readonly isGuest = input<boolean>(false);

  // ── Actions the host owns ──────────────────────────────────────────────────
  readonly play = output<void>();
  readonly stopPlaying = output<void>();
  readonly listen = output<void>();
  readonly stopListening = output<void>();
  readonly restart = output<void>();
  readonly help = output<void>();
  readonly leave = output<void>();
  readonly selectInput = output<InputSource>();
  readonly midiStatus = output<void>();
  readonly octaveUp = output<void>();
  readonly octaveDown = output<void>();

  // ── Session state ──────────────────────────────────────────────────────────
  readonly roadmap = this.session.roadmap;
  readonly isPlaying = this.session.isPlaying;
  readonly loopEnabled = this.session.loopEnabled;
  readonly metronomeEnabled = this.session.metronomeEnabled;
  readonly countInBars = this.session.countInBars;
  readonly tempoPercent = this.session.tempoPercent;
  readonly targetTempoBpm = this.session.targetTempoBpm;
  readonly handMode = this.session.handMode;
  readonly practiceMode = this.session.practiceMode;

  /**
   * True on a rhythm stage, where the hand buttons pick what to tap rather than which
   * stage to open. All three are offered there whatever else the chunk contains — the
   * rhythm of one hand is a real exercise, and it does not need a stage of its own.
   */
  readonly rhythmHandSelectable = this.session.rhythmHandSelectable;

  readonly chunkIndex = this.session.chunkIndex;
  readonly hasPreviousChunk = this.session.hasPreviousChunk;
  readonly hasNextChunk = this.session.hasNextChunk;
  readonly stageInChunk = this.session.stageInChunk;
  readonly stagesInChunk = this.session.stagesInChunk;

  readonly guideTrackEnabled = this.audio.guideTrackEnabled;
  readonly isListening = this.audio.isListening;
  readonly guideVolumePercent = computed(() => Math.round(this.audio.guideVolume() * 100));
  readonly metronomeVolumePercent = computed(
    () => Math.round(this.audio.metronomeVolume() * 100),
  );

  readonly handModes: readonly HandMode[] = ['LEFT', 'BOTH', 'RIGHT'];
  readonly countInOptions: readonly CountInBars[] = [0, 1, 2];

  readonly chunkCount = computed(() => this.session.chunks().length);
  readonly progressPercent = computed(() =>
    Math.round(this.session.stageProgress() * 100),
  );
  /** "—" until the first scored note: a percentage of nothing is not 100. */
  readonly accuracyLabel = computed(() => {
    const accuracy = this.session.liveAccuracy();
    return accuracy === null ? '—' : `${Math.round(accuracy * 100)}%`;
  });

  /**
   * Which bars the current exercise covers, in the numbering printed on the score.
   *
   * Measure indices are zero-based internally; a learner counting bars on the page
   * starts at one, and showing them "measure 0" would be wrong in the only place it
   * matters — when they look from the screen to the paper.
   */
  readonly chunkRangeLabel = computed(() => {
    const chunk = this.session.currentChunk();
    if (!chunk) return '';
    const from = chunk.startMeasure + 1;
    const to = chunk.endMeasure + 1;
    return from === to ? `Bar ${from}` : `Bars ${from}–${to}`;
  });

  readonly chunkPositionLabel = computed(() => {
    const total = this.chunkCount();
    if (total === 0) return '';
    return `Exercise ${this.chunkIndex() + 1} of ${total}`;
  });

  /**
   * Accuracy colour band.
   *
   * Thresholds match the mastery criteria the roadmap actually uses, so green means
   * "this run would pass", not an arbitrary aesthetic cutoff. A rhythm stage passes on
   * timing alone (its `minPitchAccuracy` is 0), so it gets timing-quality bands — the
   * pitch thresholds painted a passing rhythm run "poor".
   */
  readonly accuracyBand = computed<'good' | 'fair' | 'poor' | 'idle'>(() => {
    const accuracy = this.session.liveAccuracy();
    if (accuracy === null) return 'idle';
    if (this.session.practiceMode() === 'RHYTHM') {
      if (accuracy >= 0.8) return 'good';
      if (accuracy >= 0.5) return 'fair';
      return 'poor';
    }
    if (accuracy >= 0.95) return 'good';
    if (accuracy >= 0.85) return 'fair';
    return 'poor';
  });

  readonly timingLabel = computed(() => {
    if (this.session.isRushing()) return 'Rushing';
    if (this.session.isDragging()) return 'Dragging';
    return 'In time';
  });

  /** Only hands-separate stages have an opposing hand for the guide track to play. */
  readonly guideAvailable = computed(() => this.session.handMode() !== 'BOTH');

  onTempoInput(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) this.session.setTempoPercent(value);
  }

  onGuideVolumeInput(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) this.audio.setGuideVolume(value / 100);
  }

  onMetronomeVolumeInput(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) this.audio.setMetronomeVolume(value / 100);
  }

  toggleMetronome(): void {
    this.session.setMetronome(!this.metronomeEnabled());
  }

  toggleLoop(): void {
    this.session.setLoop(!this.loopEnabled());
  }

  toggleGuideTrack(): void {
    this.audio.setGuideTrackEnabled(!this.guideTrackEnabled());
  }

  setCountIn(bars: CountInBars): void {
    this.session.setCountInBars(bars);
  }

  countInLabel(bars: CountInBars): string {
    return bars === 0 ? 'Off' : `${bars}`;
  }

  handLabel(mode: HandMode): string {
    return mode === 'LEFT' ? 'Left' : mode === 'RIGHT' ? 'Right' : 'Both';
  }

  previousChunk(): void {
    this.session.previousChunk();
  }

  nextChunk(): void {
    this.session.nextChunk();
  }

  /**
   * Hand mode is a property of the stage, so switching means moving to the stage in
   * this chunk that uses it. Overriding it in place would silently diverge from the
   * criterion the attempt is scored against.
   */
  selectHandMode(mode: HandMode): void {
    // On a rhythm stage the choice is what to tap, not where to go. Jumping to the
    // chunk's hands-separate stage — which is what used to happen — took the learner out
    // of rhythm practice entirely, which is why the selector read as locked to "Both".
    if (this.rhythmHandSelectable()) {
      this.session.setRhythmHand(mode);
      return;
    }

    const chunk = this.session.currentChunk();
    if (!chunk) return;

    const target = this.session
      .allStages()
      .find((s) => s.chunk.ordinal === chunk.ordinal && s.stage.handMode === mode);

    if (target) this.session.goToStage(target.globalIndex);
  }

  isHandModeAvailable(mode: HandMode): boolean {
    if (this.rhythmHandSelectable()) return true;

    const chunk = this.session.currentChunk();
    if (!chunk) return false;
    return chunk.stages.some((stage) => stage.handMode === mode);
  }

  /** What the hand buttons will do, said plainly, because it differs by stage. */
  handTitle(mode: HandMode): string {
    return this.rhythmHandSelectable()
      ? `Tap the ${this.handLabel(mode).toLowerCase()} hand's rhythm`
      : `${this.handLabel(mode)} hand`;
  }
}

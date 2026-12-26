import { isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  PLATFORM_ID,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { HostListener } from '@angular/core';
import { Router } from '@angular/router';
import { Subscription, catchError, of } from 'rxjs';
import { AuthService } from '../../../account/services/auth.service';
import { ScoreDocumentService, ScoreNotFoundError } from '../../../core/score/score-document.service';
import { DemoScoreService } from '../../../core/score/demo-score.service';
import { StarterProgressService } from '../../../core/score/starter-progress.service';
import type { HandMode, TimelineStep } from '../../../core/score/score-document.model';
import { AlignmentCursorService } from '../../services/alignment-cursor.service';
import { PracticeAudioService } from '../../services/practice-audio.service';
import { PracticeQwertyService } from '../../services/practice-qwerty.service';
import { PracticeMidiService } from '../../services/practice-midi.service';
import { PracticeSessionService } from '../../services/practice-session.service';
import { WaitGateService } from '../../services/wait-gate.service';
import { PracticeFeedbackService } from '../../services/practice-feedback.service';
import { UserProfileService } from '../../../core/profile/user-profile.service';
import { MyScoresService } from '../../../library/services/my-scores.service';
import { wantsNoteNames } from '../../../core/profile/user-profile.model';
import { PracticeControlBarComponent } from '../practice-control-bar/practice-control-bar.component';
import { StageStripComponent } from '../stage-strip/stage-strip.component';
import {
  type ChunkRange,
  ScoreViewerComponent,
} from '../score-viewer/score-viewer.component';
import { AttemptSummaryComponent } from '../attempt-summary/attempt-summary.component';
import type { InputSource } from '../input-source-selector/input-source-selector.component';
import {
  type HudNote,
  NoteHudComponent,
  type TimingReadout,
  paceTiming,
  timingOf,
} from '../note-hud/note-hud.component';
import { HitFeedbackComponent } from '../hit-feedback/hit-feedback.component';
import { PracticeTutorialComponent } from '../practice-tutorial/practice-tutorial.component';
import { VirtualKeyboardComponent } from '../virtual-keyboard/virtual-keyboard.component';
import { midiToName } from '../virtual-keyboard/keyboard-geometry';
import {
  EMPTY_HOME_POSITION,
  type HomePosition,
  homePositionFor,
  homePositionHint,
} from '../../services/hand-position';
import { stageCriterionText } from '../../services/stage-copy';

/**
 * The practice surface.
 *
 * Replaces `desktop/components/workbench/workbench.component.ts` (1,009 lines), which
 * held routing, storage, MIDI, sliders, fullscreen, a guided tour, playback and
 * telemetry in one class. Here the component composes three children and delegates all
 * state to `PracticeSessionService` — it owns only what is genuinely view-local
 * (whether the summary overlay is showing).
 */
@Component({
  selector: 'app-practice-session-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PracticeControlBarComponent,
    StageStripComponent,
    ScoreViewerComponent,
    VirtualKeyboardComponent,
    AttemptSummaryComponent,
    NoteHudComponent,
    HitFeedbackComponent,
    PracticeTutorialComponent,
  ],
  templateUrl: './practice-session-view.component.html',
  styleUrl: './practice-session-view.component.css',
})
export class PracticeSessionViewComponent {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly scoreService = inject(ScoreDocumentService);
  private readonly cursor = inject(AlignmentCursorService);
  private readonly audio = inject(PracticeAudioService);
  private readonly midi = inject(PracticeMidiService);
  private readonly qwerty = inject(PracticeQwertyService);
  readonly session = inject(PracticeSessionService);
  private readonly waitGate = inject(WaitGateService);
  private readonly feedback = inject(PracticeFeedbackService);
  private readonly profileService = inject(UserProfileService);
  private readonly myScores = inject(MyScoresService);
  private readonly demoService = inject(DemoScoreService);
  private readonly starterProgress = inject(StarterProgressService);
  private readonly injector = inject(Injector);

  /** Bound from the route: `/practice/:scoreId`. */
  readonly scoreId = input.required<string>();
  readonly revision = input<number | undefined>(undefined);

  readonly musicXml = signal<string | null>(null);
  readonly isBootstrapping = signal(true);
  readonly bootstrapError = signal<string | null>(null);
  readonly showSummary = signal(false);

  // ── Starter path ───────────────────────────────────────────────────────────

  readonly isStarterPiece = computed(() => DemoScoreService.isDemo(this.scoreId()));

  /** The piece after this one on the path; null off the path and at its end. */
  readonly nextPiece = signal<{ slug: string; title: string } | null>(null);

  /** The last stage of a path piece has been cleared: offer the next piece, not stage. */
  readonly pieceCleared = computed(() => {
    const current = this.session.currentStage();
    return (
      this.isStarterPiece() &&
      this.session.stageCleared() &&
      current !== null &&
      current.globalIndex === this.session.allStages().length - 1
    );
  });

  /** The score currently open, and what is still loading for it. */
  private openedScoreId: string | null = null;
  private loads = new Subscription();

  /**
   * Whether to nudge an anonymous visitor towards an account.
   *
   * Shown only once the score has loaded and only until dismissed: the banner exists to
   * explain what a guest loses (saved progress), not to gate practice on signing up.
   */
  private readonly isSignedIn = toSignal(inject(AuthService).isLoggedIn, {
    initialValue: false,
  });
  readonly isGuest = computed(() => !this.isSignedIn());

  /**
   * The on-demand tutorial.
   *
   * Replaces the first-run guided tour that opened by itself. A panel that appears
   * over the surface before the learner has done anything is one more thing to
   * dismiss; the same content behind a "How to play" button is there when it is
   * wanted and absent when it is not.
   */
  readonly showTutorial = signal(false);
  readonly beatPulse = this.audio.beatPulse;

  readonly document = this.scoreService.document;
  readonly requiresReview = this.scoreService.requiresReview;
  readonly alignmentIndex = computed(() => this.document()?.alignment ?? null);

  /** Notation index -> printed bar number, so the summary says "Bar 12a", not "Bar 13". */
  readonly measureNumbers = computed<ReadonlyMap<number, string>>(
    () => new Map(this.scoreService.measures().map((m) => [m.index, m.number] as const)),
  );

  readonly activeChunk = computed<ChunkRange | null>(() => {
    const chunk = this.session.currentChunk();
    return chunk
      ? { startMeasure: chunk.startMeasure, endMeasure: chunk.endMeasure }
      : null;
  });

  /** Pitches the current step expects, filtered by the stage's hand mode. */
  readonly expectedNotes = computed<number[]>(() => {
    // A rhythm stage highlights nothing: any key is the right key, and painting
    // specific keys blue told the learner the exact opposite of the instruction on
    // screen. The keys still sound and still flash on scored taps.
    if (this.session.practiceMode() === 'RHYTHM') return [];

    const mode = this.session.handMode();
    if (mode === 'BOTH') return [...this.cursor.expectedPitches()];
    return this.cursor.expectedPitchesForHand(mode === 'RIGHT' ? 'RIGHT' : 'LEFT');
  });

  /** Keys pressed on the on-screen keyboard (mouse/touch/keyboard). */
  private readonly virtualNotes = signal<readonly number[]>([]);

  /**
   * Keys currently held — real MIDI input and on-screen presses merged.
   *
   * Both are legitimate ways to play, and the keyboard should light the same either
   * way rather than privileging hardware.
   */
  readonly activeNotes = computed<readonly number[]>(() => {
    const merged = new Set([
      ...this.midi.heldNotes(),
      ...this.qwerty.heldNotes(),
      ...this.virtualNotes(),
    ]);
    return [...merged];
  });

  /**
   * Keys flashing red or green right now.
   *
   * Time-bounded by `PracticeFeedbackService` rather than "the last eight notes".
   * The rolling-window version left a mistake lit until eight more notes had been
   * played, which at a beginner's tempo is most of a bar — long enough that the red
   * key no longer referred to anything the learner could remember doing.
   */
  readonly errorNotes = this.feedback.wrongFlash;
  readonly correctNotes = this.feedback.correctFlash;

  readonly lastResult = this.session.lastResult;
  readonly isPlaying = this.session.isPlaying;
  readonly stageCleared = this.session.stageCleared;
  readonly loopEnabled = this.session.loopEnabled;
  readonly handMode = this.session.handMode;

  /**
   * Active input mode.
   *
   * Defaults to TOUCH so a first-time visitor with no hardware can play immediately;
   * it upgrades to MIDI automatically once a device appears.
   */
  readonly inputSource = signal<InputSource>('TOUCH');

  /**
   * Whether the learner has picked an input themselves.
   *
   * Once they have, we stop second-guessing them. The auto-upgrade below used to fire
   * on every change to `inputSource`, so choosing "Click / touch" with a MIDI device
   * connected was reverted to MIDI within the same tick — the pill looked dead because
   * its effect was undone before it could render.
   */
  private readonly inputChosenByLearner = signal(false);

  readonly midiSupported = signal(
    typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator,
  );
  readonly midiAvailable = this.midi.hasDevice;
  readonly midiBlocked = this.midi.isBlocked;
  readonly midiAccess = this.midi.accessState;
  readonly midiDeviceName = this.midi.deviceName;
  readonly midiLastKey = this.midi.lastKeyName;
  readonly midiKeyStamp = this.midi.lastKeyStamp;

  private readonly midiHelpDismissed = signal(false);
  readonly showMidiHelp = computed(() => this.midiBlocked() && !this.midiHelpDismissed());
  readonly qwertyOctave = this.qwerty.octave;

  readonly showKeyHints = computed(() => this.inputSource() === 'QWERTY');
  readonly keyHints = computed(() =>
    this.showKeyHints() ? this.qwerty.keyLabels() : new Map<number, string>(),
  );

  readonly stagePhase = this.session.stagePhase;

  readonly runsRemaining = computed(() => {
    const criterion = this.session.criterion();
    if (!criterion) return 0;
    return Math.max(0, criterion.consecutiveCleanRuns - this.session.consecutivePasses());
  });

  /** Notes the cursor expects next, for the HUD. */
  readonly hudNotes = computed<HudNote[]>(() => {
    const step = this.cursor.currentStep();
    if (!step) return [];

    const ppq = this.document()?.meta.ppq ?? 480;
    const durationBeats = ppq > 0 ? step.duration_ticks / ppq : 1;
    const mode = this.session.handMode();

    return step.pitches
      .filter((_, i) => mode === 'BOTH' || step.hands[i] === mode)
      .map((midi) => ({ midi, durationBeats }));
  });

  /**
   * The HUD pill's verdict, from the feedback service rather than the MIDI service:
   * the feedback channel hears every input path, while `midi.lastEvent` is written
   * only by hardware MIDI — on QWERTY and the on-screen keyboard the pill never
   * rendered at all. Declines with their own toast (count-in, duplicate) stay off the
   * pill; an off-beat press still shows, with its measured distance.
   */
  readonly lastVerdict = computed(() => {
    const hit = this.feedback.latest();
    if (!hit || hit.reason === 'COUNT_IN' || hit.reason === 'DUPLICATE') return null;
    return hit.verdict;
  });
  readonly lastPlayedName = computed(() => this.feedback.latest()?.playedName ?? null);
  readonly lastExpectedName = computed(() => this.feedback.latest()?.expectedName ?? null);

  // ── Wait-for-Me pacing (display only) ──────────────────────────────────────

  /**
   * How the last step's arrival compared with the score's spacing. Never scored.
   * Empties itself on a change of stage: another stage is another rhythm.
   */
  readonly waitTiming = linkedSignal<TimingReadout | null>(() => {
    this.session.currentStage();
    return null;
  });
  /** The step the learner is being asked for now. */
  private paceStep: TimelineStep | null = null;
  /** The last step that was answered, and when. */
  private paceAnchor: { step: TimelineStep; atMs: number } | null = null;

  /** The clock's measurement where there is one, else the Wait-for-Me pacing. */
  readonly hudTiming = computed(() => timingOf(this.feedback.latest()) ?? this.waitTiming());

  // ── Hands progression ──────────────────────────────────────────────────────

  /** The order this exercise takes the hands in, from its own stage ladder. */
  readonly handsPath = computed<readonly HandMode[]>(() => {
    const stages = this.session.currentChunk()?.stages ?? [];
    const pitched = stages.filter((stage) => stage.mode !== 'RHYTHM');
    return [...new Set(pitched.map((stage) => stage.handMode))];
  });

  readonly activeHand = computed<HandMode | null>(() => {
    const stage = this.session.currentStage()?.stage;
    return !stage || stage.mode === 'RHYTHM' ? null : stage.handMode;
  });

  /**
   * Whether the browser is refusing to make sound.
   *
   * Shown as a banner rather than left to be discovered: a silent instrument reads as
   * broken software, and the learner has no way to guess that the fix is one click.
   */
  readonly audioBlocked = this.audio.audioBlocked;

  readonly guideTrackEnabled = this.audio.guideTrackEnabled;
  readonly isCountingIn = this.audio.isCountingIn;

  /** True while the engine is demonstrating the exercise rather than grading one. */
  readonly isListening = this.audio.isListening;

  /**
   * Whether a guide track is meaningful right now.
   *
   * Only hands-separate stages have an opposing hand to play, so the control is
   * disabled rather than hidden in both-hands stages — a control that vanishes is
   * harder to learn than one that greys out.
   */
  readonly guideAvailable = computed(() => this.session.handMode() !== 'BOTH');

  // ── Beginner aids ──────────────────────────────────────────────────────────

  readonly practiceMode = this.session.practiceMode;

  /** True while the transport is holding for the learner rather than running. */
  readonly isWaitingForLearner = computed(
    () => this.practiceMode() === 'WAIT' && this.isPlaying(),
  );

  /** True on a rhythm stage, where any key counts and pitch is ignored. */
  readonly isRhythmStage = computed(() => this.practiceMode() === 'RHYTHM');

  /** Notes the learner still owes before the cursor moves, in WAIT mode. */
  readonly awaitedNotes = this.waitGate.remaining;

  /**
   * Whether to draw pitch names on the keys.
   *
   * Either the stage asks for them, or the learner told us they cannot read notation.
   * The stage wins on the final run of a beginner ladder, where the labels come off
   * deliberately — that is the point of the stage.
   */
  readonly showNoteNames = computed(() => {
    const stage = this.session.currentStage()?.stage;
    if (stage?.showNoteNames) return true;
    if (stage && !stage.showNoteNames && this.session.roadmap()) return false;
    return wantsNoteNames(this.profileService.profile());
  });

  /**
   * Pitch names for the keys, when the learner needs them.
   *
   * Only the keys the current step expects are named. Labelling all 88 turns the
   * keyboard into a wall of text and buries the one key they are looking for — the
   * labels exist to answer "where is this note", not "what is every note".
   */
  readonly noteLabels = computed<ReadonlyMap<number, string>>(() => {
    if (!this.showNoteNames()) return new Map<number, string>();

    const labels = new Map<number, string>();
    for (const midi of this.expectedNotes()) {
      labels.set(midi, midiToName(midi));
    }
    // The key each hand starts on, named the same way, while the position is shown.
    for (const hand of [this.homePosition().left, this.homePosition().right]) {
      const start = hand?.firstPitches[0];
      if (start !== undefined) labels.set(start, midiToName(start));
    }
    return labels;
  });

  /** What this stage asks for, in the learner's words. */
  readonly stageLabel = computed(() => this.session.currentStage()?.stage.label ?? '');

  /** What to do and what the app does meanwhile, from the ladder that built the stage. */
  readonly stageGoalText = computed(() => this.session.currentStage()?.stage.goal ?? '');

  /** What clears the stage, as of now: runs still owed, at the tempo in force. */
  readonly criterionLine = computed(() => {
    const criterion = this.session.criterion();
    if (!criterion) return '';
    return stageCriterionText(
      criterion,
      this.runsRemaining(),
      this.practiceMode(),
      this.session.targetTempoBpm(),
    );
  });

  /**
   * The strip's standing line: goal, then criterion.
   *
   * A stage called "Right hand with accompaniment" and nothing else told the learner
   * neither that the app would play the left hand nor that they were not meant to.
   */
  readonly stageGoalLine = computed(() =>
    `${this.stageGoalText()} ${this.criterionLine()}`.trim(),
  );

  /** A line of guidance for whatever mode is running. */
  readonly modeHint = computed(() => {
    if (this.isRhythmStage()) {
      return 'Tap any key on the beat — the notes come later.';
    }
    if (this.practiceMode() === 'WAIT') {
      const remaining = this.awaitedNotes().length;
      return remaining > 1
        ? 'Play all ' + remaining + ' notes — take as long as you need.'
        : 'Play the highlighted note — take as long as you need.';
    }
    return '';
  });

  // ── Starting position ──────────────────────────────────────────────────────

  /**
   * Whether to show where the hands go.
   *
   * While idle and through the count-in: the moments a learner is looking at the keys
   * and wondering. Gone the instant the run is on — in FLOW the first bar takes over,
   * in WAIT the gate arms and the blue expected key says the rest — and never during a
   * demonstration, which is the app playing, not them.
   */
  readonly showHomePosition = computed(
    () => !this.isListening() && (!this.isPlaying() || this.isCountingIn()),
  );

  readonly homePosition = computed<HomePosition>(() => {
    if (!this.showHomePosition()) return EMPTY_HOME_POSITION;
    const chunk = this.session.currentChunk();
    if (!chunk) return EMPTY_HOME_POSITION;
    return homePositionFor(
      this.cursor.stepsInRange(chunk.startMeasure, chunk.endMeasure),
      this.session.handMode(),
      this.session.practiceMode(),
    );
  });

  /** Every key inside each hand's starting zone, for the keyboard to tint. */
  readonly homeKeys = computed<number[]>(() => {
    const keys: number[] = [];
    for (const hand of [this.homePosition().left, this.homePosition().right]) {
      if (!hand) continue;
      for (let midi = hand.lowest; midi <= hand.highest; midi++) keys.push(midi);
    }
    return keys;
  });

  /**
   * The strip's guidance line: where to put the hands until the run is on, then
   * whatever the mode has to say. The two never compete for the line — the mode hint is
   * empty before Play in every mode, which is exactly when the position is shown.
   */
  readonly stripHint = computed(() => {
    const home = this.homePosition();
    return home.left || home.right ? homePositionHint(home) : this.modeHint();
  });

  constructor() {
    // Load whenever the route input changes, not only on creation: "Next piece"
    // navigates from one `/practice/:scoreId` to another, and the router keeps this
    // component. The platform check keeps loading out of the SSR path.
    if (isPlatformBrowser(this.platformId)) {
      effect(() => {
        const id = this.scoreId();
        this.revision();
        untracked(() => this.openScore(id));
      });
    }

    // Prefer real hardware the moment it appears — someone who plugs in a keyboard
    // should not have to find a setting. But only until the learner expresses a
    // preference: an explicit choice outranks our guess, and `untracked` keeps the
    // effect from re-running on its own write.
    effect(() => {
      const hasDevice = this.midi.hasDevice();
      untracked(() => {
        if (hasDevice && !this.inputChosenByLearner() && this.inputSource() === 'TOUCH') {
          this.applyInputSource('MIDI');
        }
      });
    });

    // Sound the miss.
    //
    // Driven from the feedback signal rather than from the three input handlers, for
    // the same reason the visual flash is: every input path already funnels through
    // `recordNote`, and a copy per handler is a copy that drifts. Reading `latest()`
    // is enough to make this effect depend on it — each press carries a new id, so a
    // wrong note repeated twice fires twice.
    effect(() => {
      const hit = this.feedback.latest();
      if (hit && !hit.correct) {
        this.audio.playErrorCue();
      }
    });

    // Pace each right note in Wait-for-Me. Listening to the feedback signal covers all
    // three input paths without touching the scorer.
    effect(() => {
      const hit = this.feedback.latest();
      if (hit?.correct && hit.reason === null) {
        untracked(() => this.measureWaitPace());
      }
    });

    // WAIT mode has no transport, so nothing else would ever score the attempt.
    effect(() => {
      if (this.session.waitChunkComplete() && this.session.isPlaying()) {
        this.onChunkComplete();
      }
    });

    this.destroyRef.onDestroy(() => {
      this.qwerty.disable();
      this.closeScore();
    });
  }

  private closeScore(): void {
    this.loads.unsubscribe();
    this.audio.stop();
    this.midi.stop();
    // Before the cursor is detached: the session is application scoped and survives
    // this component, so an attempt left open here is still open the next time the
    // surface mounts. That reopened the screen with every control disabled and a
    // Stop button for a run that was not running — see `abandonAttempt`.
    this.session.abandonAttempt();
    this.cursor.detach();
    this.scoreService.clear();
  }

  private openScore(id: string): void {
    if (this.openedScoreId !== null) this.closeScore();
    this.openedScoreId = id;
    this.loads = new Subscription();

    this.isBootstrapping.set(true);
    this.bootstrapError.set(null);
    this.musicXml.set(null);
    this.showSummary.set(false);
    this.showTutorial.set(false);
    this.nextPiece.set(null);
    this.virtualNotes.set([]);

    // After the loading state has rendered, so that the next piece gets a fresh score
    // viewer even when its bundle is already cached and arrives synchronously.
    afterNextRender(
      () => {
        if (id === this.openedScoreId) this.bootstrap(id);
      },
      { injector: this.injector },
    );
  }

  private bootstrap(id: string): void {
    if (!id) {
      this.bootstrapError.set('No score was specified.');
      this.isBootstrapping.set(false);
      return;
    }

    if (DemoScoreService.isDemo(id)) this.loadNextPiece(id);

    const load = this.scoreService
      .loadForPractice(id, this.revision())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ roadmap, musicXml }) => {
          this.musicXml.set(musicXml);
          // Fetching several MB of soundfont on the first Play would stall it; warm
          // it while the learner is still reading the plan.
          void this.audio.prepare();
          if (roadmap) {
            this.session.loadRoadmap(roadmap);
            this.resumeStarterPiece(id);
          } else {
            // The score is playable; only the practice plan is missing.
            this.bootstrapError.set(
              'This score has no practice roadmap yet. You can still play through it.',
            );
          }
          this.isBootstrapping.set(false);
        },
        error: (cause: unknown) => {
          if (cause instanceof ScoreNotFoundError) {
            this.leaveGhostScore(cause.scoreId);
            return;
          }
          this.bootstrapError.set(
            cause instanceof Error ? cause.message : 'The score could not be loaded.',
          );
          this.isBootstrapping.set(false);
        },
      });
    this.loads.add(load);
  }

  private loadNextPiece(id: string): void {
    const lookup = this.demoService
      .catalog()
      // Without the catalog there is no "Next piece" button; "Back to path" still works.
      .pipe(catchError(() => of([])), takeUntilDestroyed(this.destroyRef))
      .subscribe((entries) => {
        const nextSlug = entries.find((entry) => entry.slug === id)?.nextSlug;
        const next = entries.find((entry) => entry.slug === nextSlug);
        this.nextPiece.set(next ? { slug: next.slug, title: next.title } : null);
      });
    this.loads.add(lookup);
  }

  /** Put a returning learner back on the stage they had reached. */
  private resumeStarterPiece(id: string): void {
    if (!DemoScoreService.isDemo(id)) return;
    const saved = this.starterProgress.forSlug(id);
    if (saved && !saved.completed && saved.stageIndex > 0) {
      this.session.goToStage(saved.stageIndex);
    }
  }

  /**
   * The score is gone. Take the learner back to their library, forget it, and say so.
   *
   * No error panel: one on a score that does not exist offers a retry that cannot
   * succeed, on a screen whose only exit is the back button — which returns to a library
   * still listing the same dead entry, ready to be clicked again. So the row is dropped
   * and the learner is moved somewhere they can act.
   *
   * The move itself used to be silent. That was wrong in a way only visible from the
   * learner's side: they click a score, the screen changes to a different page, and
   * nothing anywhere says why. A sentence on the library they land on costs nothing and
   * is the difference between "that piece is gone" and "this app just did something
   * strange". It is a notice rather than an error because there is nothing to retry.
   *
   * The library holds its list for the browser session, so dropping the row here is what
   * stops the loop; the next real load will re-fetch from the backend either way.
   */
  private leaveGhostScore(scoreId: string): void {
    this.isBootstrapping.set(false);
    this.myScores.forget(scoreId);
    this.myScores.announce('That score is no longer available, so it was removed from your library.');
    void this.router.navigate(['/library/my-scores'], { replaceUrl: true });
  }

  // ── Transport ──────────────────────────────────────────────────────────────

  /** Enable audio from an explicit click, and start playing straight away. */
  enableAudio(): void {
    void this.audio.unlock();
  }

  /**
   * Play the exercise through, so the learner can hear what they are about to attempt.
   *
   * No attempt is opened, so nothing is recorded and nothing is scored: every input path
   * checks `session.isPlaying()` before it records, and it stays false throughout. The
   * cursor still moves and the keys still light, which is the point — this is what the
   * bar looks like when it is played correctly.
   */
  listen(): void {
    if (this.session.isPlaying()) return;
    this.showSummary.set(false);
    // A click is a gesture; take it as permission, exactly as Play does.
    void this.audio.unlock();
    this.audio.startListening(() => undefined).catch(() => this.audio.stop());
  }

  stopListening(): void {
    this.audio.stop();
    this.session.rewindToChunkStart();
  }

  start(): void {
    this.showSummary.set(false);
    // Every attempt begins from a stopped, rewound, empty transport, however the learner
    // arrived here — a demonstration still running, a hand toggle, the summary's "Try
    // again", a start still waiting on the audio context. Stopping unconditionally is
    // what `restartChunk` already did; the conditional version left whatever was not
    // "listening" to be discovered by the next attempt.
    this.audio.stop();
    // Play is a user gesture; take it as permission rather than starting a transport
    // into a suspended context and producing silence.
    void this.audio.unlock();
    this.session.startAttempt();
    this.resetWaitPace();
    this.paceStep = this.cursor.currentStep();
    this.midi.start();
    this.audio.startChunk(() => this.onChunkComplete()).catch(() => {
      // A failed start must not leave `isPlaying` true behind a dead Stop button —
      // the audio service has already torn its own state down before rethrowing.
      this.audio.stop();
      this.midi.stop();
      this.session.abandonAttempt();
    });
  }

  /**
   * Stop and score the attempt.
   *
   * Scored before the transport is torn down: `audio.stop()` resets the cursor, and
   * the scorer reads it to learn how far the current loop pass got. The other order
   * would count every pass in progress as never started.
   */
  stop(): void {
    if (!this.session.isPlaying()) return;
    const result = this.session.finishAttempt();
    this.audio.stop();
    this.midi.stop();
    this.showSummary.set(true);
    // A looped run only ever ends here, so without this a path piece played with Loop
    // on could be cleared and never marked so.
    if (this.isStarterPiece()) this.checkpoint(result.pitchAccuracy);
  }

  /**
   * The chunk played to its end.
   *
   * Only reached when looping is off — `PracticeAudioService` restarts silently while
   * loop is enabled, because firing the summary on every pass would make looping
   * unusable as a drill.
   */
  private onChunkComplete(): void {
    if (!this.session.isPlaying()) return;
    this.midi.stop();
    const result = this.session.finishAttempt();
    this.showSummary.set(true);
    this.checkpoint(result.pitchAccuracy);
  }

  /**
   * Record where the learner got to: in this browser for the built-in path pieces, on
   * the backend for everything else.
   *
   * Fire-and-forget. A path piece is never posted — its slug is not a real score id,
   * and posting progress against it would 404 on every attempt.
   *
   * Called on attempt end and stage change rather than continuously: those are the
   * moments the answer actually changes, and a checkpoint per note would be a request
   * per keystroke.
   */
  private checkpoint(masteryScore?: number): void {
    const scoreId = this.scoreId();
    if (!scoreId) return;

    const stages = this.session.allStages();
    if (stages.length === 0) return;

    if (DemoScoreService.isDemo(scoreId)) {
      const index = this.session.currentStage()?.globalIndex ?? 0;
      const cleared = this.session.stageCleared();
      this.starterProgress.record(scoreId, {
        // A cleared stage resumes on the one after it; the store clamps at the last.
        stageIndex: cleared ? index + 1 : index,
        stagesCompleted: cleared ? index + 1 : undefined,
        totalStages: stages.length,
        accuracy: masteryScore,
      });
      return;
    }

    this.myScores.recordProgress(scoreId, {
      stageIndex: this.session.currentStage()?.globalIndex ?? 0,
      chunkOrdinal: this.session.currentChunk()?.ordinal ?? 0,
      // What they have passed, not where they are standing — the backend keeps the
      // higher of the two, so a learner revisiting an early bar never loses ground.
      stagesCompleted: this.session.stageCleared()
        ? (this.session.currentStage()?.globalIndex ?? 0) + 1
        : undefined,
      totalStages: stages.length,
      tempoPercent: this.session.tempoPercent(),
      masteryScore,
    });
  }

  restartChunk(): void {
    this.audio.stop();
    this.showSummary.set(false);
    // No cursor placement here: `start()` runs `startAttempt`, which rewinds the cursor
    // and re-arms the gate together. Doing half of it here as well is how the two came
    // apart in the first place.
    this.start();
  }

  selectInputSource(source: InputSource): void {
    this.inputChosenByLearner.set(true);
    this.applyInputSource(source);
  }

  /** Switch input, wiring the computer keyboard up or down to match. */
  private applyInputSource(source: InputSource): void {
    this.inputSource.set(source);
    // The scorer needs to know too. A computer keyboard and a touchscreen add latency
    // between the learner's finger and the timestamp that reaches the session, and
    // holding them to the hardware window scored that latency as bad playing.
    this.session.setInputProfile(source);
    if (source === 'QWERTY') {
      this.qwerty.enable();
    } else {
      this.qwerty.disable();
    }
  }

  shiftOctave(delta: number): void {
    this.qwerty.shiftOctave(delta);
  }

  openTutorial(): void {
    this.showTutorial.set(true);
  }

  closeTutorial(): void {
    this.showTutorial.set(false);
  }

  /** A drag that ended off the keyboard — clear every on-screen held note. */
  onVirtualReleaseAll(): void {
    for (const midi of this.virtualNotes()) {
      this.audio.stopLearnerNote(midi);
    }
    this.virtualNotes.set([]);
  }

  toggleGuideTrack(): void {
    this.audio.setGuideTrackEnabled(!this.guideTrackEnabled());
  }

  /**
   * Transport keyboard shortcuts.
   *
   * Ignored while a text field has focus, so typing a search term does not restart the
   * chunk. Space is intercepted to stop the page scrolling under the surface.
   *
   * `L` and `G` are also piano keys (D and G) in the QWERTY mapping, so they are bound
   * with Shift. Without it, a learner using the computer keyboard as their instrument
   * could never toggle loop or the guide track — the note would swallow the keystroke,
   * silently. Space and R are unambiguous because neither is a piano key.
   */
  @HostListener('document:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (this.isBootstrapping()) return;

    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;

    // Escape is checked before anything else, including the summary guard: it is the
    // way out of an overlay, so it cannot be gated on no overlay being open.
    if (event.key === 'Escape') {
      if (this.showTutorial()) {
        event.preventDefault();
        this.closeTutorial();
      }
      return;
    }

    if (this.showTutorial() || this.showSummary()) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    // "?" needs Shift on most layouts, so it never collides with a piano key.
    if (event.key === '?') {
      event.preventDefault();
      this.openTutorial();
      return;
    }

    // Shift means "this is a command, not a note", which is what lets L and G stay
    // bound to loop and guide even though both are piano keys.
    if (!event.shiftKey && this.qwerty.handleKeyDown(event)) {
      event.preventDefault();
      return;
    }

    switch (event.code) {
      case 'Space':
        event.preventDefault();
        this.isPlaying() ? this.stop() : this.start();
        break;
      case 'KeyR':
        event.preventDefault();
        this.restartChunk();
        break;
      case 'KeyL':
        if (!event.shiftKey && this.qwerty.isEnabled()) break;
        event.preventDefault();
        this.toggleLoop();
        break;
      case 'KeyG':
        if (!event.shiftKey && this.qwerty.isEnabled()) break;
        if (this.guideAvailable()) {
          event.preventDefault();
          this.toggleGuideTrack();
        }
        break;
      default:
        break;
    }
  }

  @HostListener('document:keyup', ['$event'])
  onKeyup(event: KeyboardEvent): void {
    this.qwerty.handleKeyUp(event);
  }

  toggleLoop(): void {
    this.session.setLoop(!this.loopEnabled());
  }

  // ── Summary overlay ────────────────────────────────────────────────────────

  dismissSummary(): void {
    this.showSummary.set(false);
  }

  advanceStage(): void {
    this.showSummary.set(false);
    this.session.nextStage();
    this.checkpoint();
  }

  retryStage(): void {
    this.showSummary.set(false);
    this.restartChunk();
  }

  /** The way out: the starter path for its pieces, the library for everything else. */
  backToLibrary(): void {
    void this.router.navigate([this.isStarterPiece() ? '/' : '/library']);
  }

  openNextPiece(): void {
    const next = this.nextPiece();
    if (!next) return;
    this.showSummary.set(false);
    void this.router.navigate(['/practice', next.slug]);
  }

  // ── MIDI status ────────────────────────────────────────────────────────────

  dismissMidiHelp(): void {
    this.midiHelpDismissed.set(true);
  }

  onMidiStatus(): void {
    if (this.midiBlocked()) {
      this.midiHelpDismissed.set(false);
    } else if (this.midiAvailable()) {
      this.selectInputSource('MIDI');
    } else if (this.midiAccess() !== 'requesting') {
      // No piano to choose, so switch between the fallbacks. Not recorded as the
      // learner's choice of input: a piano plugged in later should still be offered.
      this.applyInputSource(this.inputSource() === 'QWERTY' ? 'TOUCH' : 'QWERTY');
    }
  }

  // ── Wait-for-Me pacing ─────────────────────────────────────────────────────

  private resetWaitPace(): void {
    this.paceAnchor = null;
    this.waitTiming.set(null);
  }

  /**
   * Compare the gap between two answered steps with the gap the score writes.
   *
   * Runs after the scorer has moved the cursor, so the step that was just answered is
   * the one remembered from last time.
   */
  private measureWaitPace(): void {
    const answered = this.paceStep;
    this.paceStep = this.cursor.currentStep();
    if (this.practiceMode() !== 'WAIT' || !answered) return;

    const previous = this.paceAnchor;
    // Another note of the same chord: the step was already timed by its first one.
    if (previous?.step.index === answered.index) return;

    const atMs = performance.now();
    this.paceAnchor = { step: answered, atMs };
    if (!previous) return;

    const ticks = answered.start_tick - previous.step.start_tick;
    const beats =
      (ticks > 0 ? ticks : previous.step.duration_ticks) / (this.document()?.meta.ppq ?? 480);
    this.waitTiming.set(
      paceTiming(atMs - previous.atMs, beats, this.session.targetTempoBpm()),
    );
  }

  // ── Keyboard interaction ───────────────────────────────────────────────────

  onVirtualKeyDown(event: { midi: number }): void {
    // Already sounding? A glissando re-enters keys; re-triggering would stutter.
    if (this.virtualNotes().includes(event.midi)) return;

    this.virtualNotes.update((notes) => [...notes, event.midi]);
    this.audio.playLearnerNote(event.midi);

    if (this.session.isPlaying()) {
      // The same clock and the same expectation as QWERTY and hardware MIDI. Passing
      // `null` here, as this used to, made every click score CORRECT regardless of when
      // it landed — a flat 100% that measured nothing, and which disagreed with the
      // other two inputs on the identical performance.
      const onsetSec = this.audio.expectedOnsetSeconds();
      this.session.recordNote(
        event.midi,
        this.audio.currentSeconds() * 1000,
        onsetSec === null ? null : onsetSec * 1000,
      );
    }
  }

  onVirtualKeyUp(event: { midi: number }): void {
    this.virtualNotes.update((notes) => notes.filter((midi) => midi !== event.midi));
    this.audio.stopLearnerNote(event.midi);
  }
}

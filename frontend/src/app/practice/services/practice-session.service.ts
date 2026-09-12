import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  Hand,
  HandMode,
  MasteryCriterion,
  PracticeMode,
  ResolvedStage,
  Roadmap,
  RoadmapChunk,
  RoadmapStage,
  TimelineStep,
} from '../../core/score/score-document.model';
import { AlignmentCursorService } from './alignment-cursor.service';
import { countExpectedNotes } from './expected-notes';
import { CountInStateService } from './count-in-state.service';
import { PracticeFeedbackService } from './practice-feedback.service';
import { WaitGateService } from './wait-gate.service';

/**
 * The practice phases a learner navigates between.
 *
 * `RHYTHM_TAP` opens a beginner's drill: the pulse of these bars, on any key, before
 * pitch is asked for. It has its own phase rather than borrowing another because the
 * phase is what selects the on-screen explainer, and every other phase's text tells the
 * learner to play the right notes — advice that is actively wrong here.
 */
export type StagePhase =
  | 'RHYTHM_TAP'
  | 'HANDS_SEPARATE'
  | 'CHUNK_DRILL'
  | 'TEMPO_RAMP'
  | 'FULL_FLUENCY';

/** Bars of count-in before an attempt starts. 0 disables it. */
export type CountInBars = 0 | 1 | 2;

/** How a played note related to what was expected. */
export type NoteVerdict = 'CORRECT' | 'EARLY' | 'LATE' | 'WRONG' | 'MISSED';

/**
 * How the learner is playing. Drives the timing tolerance, and nothing else.
 *
 * Mirrors the practice surface's input selector rather than being derived from it, so a
 * test can set it without a component.
 */
export type InputProfile = 'MIDI' | 'QWERTY' | 'TOUCH';

/**
 * Timing window for hardware MIDI, carried over from `player-assess.service.ts`.
 *
 * A key on an instrument closes a contact and reports it. What lands here is close to
 * what the learner played.
 */
export const PERFECT_WINDOW_MS = 200;

/**
 * Timing window for a computer keyboard or a touchscreen.
 *
 * Everything between the learner's finger and this number is slower on those: the OS
 * key-repeat filter, the browser event loop, a laptop's scan matrix, a touch digitiser
 * sampling at screen rate. None of it is the learner's playing, and all of it was being
 * scored as if it were — live testing on QWERTY produced a 50-point EARLY or LATE on
 * almost every press, which made a 100-point run unreachable without an instrument.
 *
 * The extra 120 ms is tolerance, not blindness: past it the verdict is still EARLY or
 * LATE, and {@link GOOD_WINDOW_MS} is unchanged.
 */
export const RELAXED_PERFECT_WINDOW_MS = 320;

/**
 * Most consecutive rest steps to walk past in one go.
 *
 * A chunk of a few bars cannot legitimately contain more than this many rests for one
 * hand; hitting the bound means something is wrong, and stopping is better than a
 * frozen tab.
 */
const MAX_REST_SKIP = 512;

/**
 * How many steps one burst of playing may carry the cursor through.
 *
 * The chord window holds only what was played in the last few milliseconds, so this is a
 * safety net rather than a policy — but without it a document with a run of identical
 * steps could spin here.
 */
const MAX_CHORD_CARRY = 8;

/**
 * How far ahead a note may be "part of this chord".
 *
 * One step. Two is playing ahead rather than playing together, and forgiving it would
 * mean the learner could run the cursor forward by guessing what comes next.
 */
const CHORD_LOOKAHEAD_STEPS = 1;

/**
 * How far from the due beat a rhythm tap can land and still be a tap AT that beat.
 *
 * Beyond this a press is not late for the beat the cursor is on — it is simply not a tap
 * at it, and is left unrecorded. Load-bearing for the one-tap-per-beat rule below: the
 * first press at a step claims it, so a learner tapping along with the count-in (whose
 * presses are all measured against the chunk's first beat, seconds away) must not spend
 * that beat before the music has started.
 */
export const GOOD_WINDOW_MS = 600;

export interface PlayedNote {
  midi: number;
  atMs: number;
  verdict: NoteVerdict;
  deviationMs: number;
  measureIndex: number;
}

export interface MeasureTally {
  measureIndex: number;
  /** Notes recorded in this bar — what was played, not what the score asked for. */
  expected: number;
  correct: number;
  wrong: number;
  /**
   * Always 0 today. A miss is only known at the end of the attempt, as the remainder of
   * what was asked, and is deliberately not spread back over bars: the per-bar error
   * tolerance in the mastery criterion was set against wrong notes alone, and charging
   * unplayed notes to bars would tighten every FLOW stage without anyone deciding to.
   */
  missed: number;
  timingRmsMs: number;
}

export interface AttemptResult {
  verdict: 'PASS' | 'RETRY' | 'STEP_DOWN';
  pitchAccuracy: number;
  notesExpected: number;
  notesCorrect: number;
  notesWrong: number;
  /** What was asked for and never played on pitch: expected minus on-pitch notes. */
  notesMissed: number;
  timingMeanMs: number;
  timingRmsMs: number;
  /** Signed: negative means rushing. */
  rushBiasMs: number;
  measureResults: MeasureTally[];
  durationMs: number;
  /** Full loop passes played before this result was taken; 0 for an un-looped run. */
  passesCompleted: number;
}

/**
 * State for one practice session.
 *
 * Replaces the practice state scattered through `workbench.component.ts` (1,009 lines)
 * and the mutable public fields of `player-state.service.ts`. Everything here is a
 * signal; state is replaced, never mutated in place, so `computed` values stay correct
 * and nothing can write through a shared reference.
 */
@Injectable({ providedIn: 'root' })
export class PracticeSessionService {
  private readonly cursor = inject(AlignmentCursorService);
  private readonly waitGate = inject(WaitGateService);
  private readonly feedback = inject(PracticeFeedbackService);
  // The leaf state service, not `PracticeAudioService` — that injects this one back.
  private readonly countInState = inject(CountInStateService);

  // ── Session ────────────────────────────────────────────────────────────────
  private readonly roadmapState = signal<Roadmap | null>(null);
  private readonly stageIndexState = signal(0);
  private readonly isPlayingState = signal(false);
  private readonly tempoOverrideState = signal<number | null>(null);
  private readonly inputProfileState = signal<InputProfile>('TOUCH');

  /**
   * Which hand the learner has chosen to tap, on a rhythm stage only.
   *
   * A rhythm stage is generated as BOTH because a pulse has no hands — but the left
   * hand's rhythm and the right hand's rhythm are different rhythms, and isolating one is
   * a reasonable thing to want. Reset on every stage change: on a pitched stage the hand
   * is a property of the exercise and its mastery criterion, and inheriting a choice into
   * one would score a hands-together drill against a single hand.
   */
  private readonly rhythmHandState = signal<HandMode>('BOTH');

  // ── Live attempt ───────────────────────────────────────────────────────────
  private readonly playedState = signal<readonly PlayedNote[]>([]);
  private readonly attemptStartMs = signal(0);
  private readonly attemptCountState = signal(0);
  private readonly consecutivePassesState = signal(0);
  private readonly lastResultState = signal<AttemptResult | null>(null);

  /**
   * Set when a WAIT-mode chunk has been played to its end.
   *
   * WAIT mode has no transport, so nothing schedules an end callback the way FLOW does.
   * The learner's last note is the end, and without this the attempt would never score
   * and the summary would never appear — the stage would simply stop responding.
   */
  private readonly waitChunkCompleteState = signal(false);

  /**
   * Hits already scored on this pass through the chunk.
   *
   * The due onset for a rhythm tap, `onset:midi` for a pitched note. A step is worth its
   * points once: the transport does not move the cursor for a press, so without this a
   * learner holding one key down scored the same step on every repeat — a 170× streak
   * on the first beat of the piece, and an accuracy above 100% that passed a stage they
   * had not played. The key still sounds; the callers play it before asking here.
   *
   * Deliberately not a signal, for the same reason as `WaitGateService.recentlyPlayed`:
   * nothing renders from it, and it is written on every keypress. Cleared by
   * {@link rewindToChunkStart}, which every pass goes through.
   */
  private readonly scoredThisPass = new Set<string>();

  /**
   * Loop bookkeeping: how much the learner has been asked for so far.
   *
   * A loop pass re-enters the chunk without closing the attempt. The record keeps
   * growing across passes — rightly, every pass owes every note — but until this
   * existed the denominator was one chunk's worth, taken at Stop. Two passes over six
   * notes with one slip were shown as 11 / 6 and 183%. Every completed pass adds the
   * chunk's notes here; the pass in progress is counted at Stop by how far it got.
   */
  private readonly passesCompletedState = signal(0);
  private readonly expectedInCompletedPassesState = signal(0);

  /**
   * Furthest bar a note of the current pass landed in; -1 before the first.
   *
   * A plain field for the same reason `scoredThisPass` is: written on every keypress
   * and rendered by nothing. It is the fallback position for scoring after the
   * transport has been torn down and the cursor reset with it.
   */
  private furthestMeasureThisPass = -1;

  readonly roadmap = this.roadmapState.asReadonly();
  readonly isPlaying = this.isPlayingState.asReadonly();
  readonly played = this.playedState.asReadonly();
  readonly attemptCount = this.attemptCountState.asReadonly();
  readonly consecutivePasses = this.consecutivePassesState.asReadonly();
  readonly lastResult = this.lastResultState.asReadonly();
  readonly waitChunkComplete = this.waitChunkCompleteState.asReadonly();
  readonly passesCompleted = this.passesCompletedState.asReadonly();

  /** Every stage across every chunk, flattened into practice order. */
  readonly allStages = computed<ResolvedStage[]>(() => {
    const roadmap = this.roadmapState();
    if (!roadmap) return [];

    const resolved: ResolvedStage[] = [];
    let globalIndex = 0;
    for (const chunk of roadmap.chunks) {
      for (const stage of chunk.stages) {
        resolved.push({ chunk, stage, globalIndex: globalIndex++ });
      }
    }
    return resolved;
  });

  readonly currentStage = computed<ResolvedStage | null>(() => {
    const stages = this.allStages();
    const index = this.stageIndexState();
    return index >= 0 && index < stages.length ? stages[index] : null;
  });

  readonly currentChunk = computed<RoadmapChunk | null>(
    () => this.currentStage()?.chunk ?? null,
  );

  readonly handMode = computed<HandMode>(() => {
    const stage = this.currentStage()?.stage;
    if (!stage) return 'BOTH';
    return stage.mode === 'RHYTHM' ? this.rhythmHandState() : stage.handMode;
  });

  /** True while the hand buttons choose what to tap rather than which stage to open. */
  readonly rhythmHandSelectable = computed(
    () => this.currentStage()?.stage.mode === 'RHYTHM',
  );

  readonly inputProfile = this.inputProfileState.asReadonly();

  /**
   * The window inside which a note counts as on time, for the input in use.
   *
   * Read here rather than at each call site so the two modes that score timing — FLOW and
   * RHYTHM — cannot drift apart, which is how one of them ended up forgiving on a
   * touchscreen and the other not.
   */
  readonly perfectWindowMs = computed(() =>
    this.inputProfileState() === 'MIDI' ? PERFECT_WINDOW_MS : RELAXED_PERFECT_WINDOW_MS,
  );

  readonly practiceMode = computed<PracticeMode>(
    () => this.currentStage()?.stage.mode ?? 'FLOW',
  );

  /** A user override wins over the stage default until the stage changes. */
  readonly targetTempoBpm = computed(
    () => this.tempoOverrideState() ?? this.currentStage()?.stage.tempoBpm ?? 60,
  );

  readonly criterion = computed<MasteryCriterion | null>(
    () => this.currentStage()?.stage.criterion ?? null,
  );

  readonly stageProgress = computed(() => {
    const total = this.allStages().length;
    return total === 0 ? 0 : (this.stageIndexState() + 1) / total;
  });

  /**
   * Live accuracy during an attempt, for the HUD. Null until something is scored.
   *
   * Null, not 1: a header reading 100% while every tap was being declined told the
   * learner things were fine as the score sat frozen — the display renders it as "—".
   * EARLY and LATE earn half credit, matching their half points: they are the right
   * action at nearly the right moment, and counting them as zero wedged the readout at
   * 0% for a learner whose every tap was landing just outside the perfect window. The
   * mastery criterion is unaffected — {@link finishAttempt} still counts CORRECT alone.
   */
  readonly liveAccuracy = computed<number | null>(() => {
    const notes = this.playedState();
    if (notes.length === 0) return null;
    const credit = notes.reduce(
      (sum, n) =>
        sum +
        (n.verdict === 'CORRECT' ? 1 : n.verdict === 'EARLY' || n.verdict === 'LATE' ? 0.5 : 0),
      0,
    );
    return credit / notes.length;
  });

  /**
   * Signed rolling timing bias in ms. Negative is rushing.
   *
   * Only CORRECT notes contribute: a wrong note's timing says nothing about tempo, and
   * including it would make the meter swing on note errors rather than timing ones.
   */
  readonly rushBiasMs = computed(() => {
    const timed = this.playedState().filter((n) => n.verdict === 'CORRECT');
    if (timed.length === 0) return 0;
    return timed.reduce((sum, n) => sum + n.deviationMs, 0) / timed.length;
  });

  readonly isRushing = computed(() => this.rushBiasMs() < -60);
  readonly isDragging = computed(() => this.rushBiasMs() > 60);

  // ── Transport preferences ──────────────────────────────────────────────────
  private readonly metronomeState = signal(true);
  private readonly countInBarsState = signal<CountInBars>(1);
  private readonly loopState = signal(true);

  readonly metronomeEnabled = this.metronomeState.asReadonly();
  readonly countInBars = this.countInBarsState.asReadonly();
  readonly loopEnabled = this.loopState.asReadonly();

  /**
   * Which of the four practice phases the current stage belongs to.
   *
   * The stage ladder is a flat list; the header groups it into phases a learner can
   * reason about. Derived rather than stored so it cannot fall out of step with the
   * ladder the roadmap actually generated.
   */
  readonly stagePhase = computed<StagePhase>(() => {
    const resolved = this.currentStage();
    if (!resolved) return 'HANDS_SEPARATE';

    const { stage, chunk } = resolved;
    // Before the hand check: a rhythm stage is nominally BOTH hands, but which hands are
    // involved is not what it is about.
    if (stage.mode === 'RHYTHM') return 'RHYTHM_TAP';
    if (stage.handMode !== 'BOTH') return 'HANDS_SEPARATE';
    if (stage.mode === 'WAIT') return 'CHUNK_DRILL';

    const target = Math.max(...chunk.stages.map((s) => s.tempoBpm));
    return stage.tempoBpm >= target ? 'FULL_FLUENCY' : 'TEMPO_RAMP';
  });

  /** First stage index of each phase, for the header tabs. -1 when a phase is absent. */
  readonly phaseEntryPoints = computed<Record<StagePhase, number>>(() => {
    const entries: Record<StagePhase, number> = {
      RHYTHM_TAP: -1, HANDS_SEPARATE: -1, CHUNK_DRILL: -1, TEMPO_RAMP: -1, FULL_FLUENCY: -1,
    };
    const chunk = this.currentChunk();
    if (!chunk) return entries;

    const stages = this.allStages();
    const target = Math.max(...chunk.stages.map((s) => s.tempoBpm));

    for (const resolved of stages) {
      if (resolved.chunk.ordinal !== chunk.ordinal) continue;
      const { stage } = resolved;
      const phase: StagePhase =
        stage.mode === 'RHYTHM' ? 'RHYTHM_TAP'
          : stage.handMode !== 'BOTH' ? 'HANDS_SEPARATE'
            : stage.mode === 'WAIT' ? 'CHUNK_DRILL'
              : stage.tempoBpm >= target ? 'FULL_FLUENCY' : 'TEMPO_RAMP';
      if (entries[phase] === -1) entries[phase] = resolved.globalIndex;
    }
    return entries;
  });

  /** Target tempo as a percentage of the piece's printed tempo, for the slider. */
  readonly tempoPercent = computed(() => {
    const roadmap = this.roadmapState();
    if (!roadmap || roadmap.targetTempoBpm <= 0) return 100;
    return Math.round((this.targetTempoBpm() / roadmap.targetTempoBpm) * 100);
  });

  setMetronome(enabled: boolean): void {
    this.metronomeState.set(enabled);
  }

  setCountInBars(bars: CountInBars): void {
    this.countInBarsState.set(bars);
  }

  setLoop(enabled: boolean): void {
    this.loopState.set(enabled);
  }

  /** Tell the scorer what the learner is playing on. */
  setInputProfile(profile: InputProfile): void {
    this.inputProfileState.set(profile);
  }

  /**
   * Tap one hand's rhythm instead of both.
   *
   * Ignored off a rhythm stage: elsewhere the hand comes from the stage, and silently
   * overriding it would put the learner in an exercise whose criterion assumes the other
   * one. The control bar moves between stages for that case instead.
   */
  setRhythmHand(mode: HandMode): void {
    if (!this.rhythmHandSelectable()) return;
    this.rhythmHandState.set(mode);
  }

  /** Set tempo as a percentage of the printed tempo. */
  setTempoPercent(percent: number): void {
    const roadmap = this.roadmapState();
    if (!roadmap) return;
    const clamped = Math.max(25, Math.min(150, percent));
    this.overrideTempo((roadmap.targetTempoBpm * clamped) / 100);
  }

  // ── Chunk navigation ───────────────────────────────────────────────────────

  /**
   * The practice units, in order.
   *
   * Exposed because the learner needs to know which exercise they are on, and to be
   * able to move between them. The roadmap could previously only be walked one stage
   * at a time, which meant a learner on chunk 1 of 6 had no way to look at chunk 4
   * short of clearing everything in between.
   */
  readonly chunks = computed<readonly RoadmapChunk[]>(
    () => this.roadmapState()?.chunks ?? [],
  );

  /** Zero-based position of the active chunk, or -1 before a roadmap loads. */
  readonly chunkIndex = computed(() => {
    const current = this.currentChunk();
    if (!current) return -1;
    return this.chunks().findIndex((chunk) => chunk.ordinal === current.ordinal);
  });

  readonly hasPreviousChunk = computed(() => this.chunkIndex() > 0);
  readonly hasNextChunk = computed(() => {
    const index = this.chunkIndex();
    return index >= 0 && index < this.chunks().length - 1;
  });

  /** Position of the current stage WITHIN its chunk, 1-based, for "step 2 of 5". */
  readonly stageInChunk = computed(() => {
    const current = this.currentStage();
    if (!current) return 0;
    const siblings = this.allStages().filter(
      (resolved) => resolved.chunk.ordinal === current.chunk.ordinal,
    );
    return siblings.findIndex((s) => s.globalIndex === current.globalIndex) + 1;
  });

  readonly stagesInChunk = computed(() => this.currentChunk()?.stages.length ?? 0);

  /**
   * Jump to the first stage of a chunk, by position in the roadmap.
   *
   * Deliberately the FIRST stage rather than the furthest one reached: the stages
   * within a chunk are a progression, and dropping a learner into the final tempo rung
   * of a chunk they have never played is not a shortcut, it is a wall.
   */
  goToChunkIndex(index: number): void {
    const chunks = this.chunks();
    if (index < 0 || index >= chunks.length) return;

    const ordinal = chunks[index].ordinal;
    const target = this.allStages().find((resolved) => resolved.chunk.ordinal === ordinal);
    if (target) this.goToStage(target.globalIndex);
  }

  nextChunk(): void {
    if (this.hasNextChunk()) this.goToChunkIndex(this.chunkIndex() + 1);
  }

  previousChunk(): void {
    if (this.hasPreviousChunk()) this.goToChunkIndex(this.chunkIndex() - 1);
  }

  /** Jump to the first stage of a phase. No-op when the phase has no stages. */
  goToPhase(phase: StagePhase): void {
    const index = this.phaseEntryPoints()[phase];
    if (index >= 0) this.goToStage(index);
  }

  // ── Session control ────────────────────────────────────────────────────────

  loadRoadmap(roadmap: Roadmap): void {
    this.roadmapState.set(roadmap);
    this.stageIndexState.set(0);
    this.resetAttempt();
    this.attemptCountState.set(0);
    this.consecutivePassesState.set(0);
    this.tempoOverrideState.set(null);
  }

  goToStage(index: number): void {
    const total = this.allStages().length;
    if (index < 0 || index >= total) return;

    this.stageIndexState.set(index);
    this.waitChunkCompleteState.set(false);
    this.rhythmHandState.set('BOTH');
    this.tempoOverrideState.set(null);
    this.consecutivePassesState.set(0);
    this.attemptCountState.set(0);
    this.resetAttempt();

    this.rewindToChunkStart();
  }

  /**
   * Put the cursor at the start of the current chunk and point the gate at it.
   *
   * The one way to place the cursor for practice, and the reason it is public: the
   * audio service also needs to rewind — a loop pass starts the chunk again — and it
   * used to do that by calling `cursor.jumpToMeasure` itself. That left the gate armed
   * on wherever the cursor had been a moment earlier, and on any stage whose first step
   * is a rest for the practising hand the two ended up on different steps entirely: the
   * screen highlighted nothing while the gate waited for notes from a step the learner
   * could no longer see. Nothing could satisfy it, so the cursor never moved again.
   *
   * Moving the cursor and arming the gate are one operation. Anything that can do the
   * first without the second is a way to reproduce that bug.
   */
  rewindToChunkStart(): void {
    // A rewind owes every step again, whichever way it was reached: Play, a loop pass, a
    // stage change, or stopping a demonstration. The gate is reset too, not just re-armed:
    // `arm` credits any note played in the last 150 ms to the step it lands on, so a key
    // pressed just before Play was satisfying the first step of an attempt not yet begun.
    this.scoredThisPass.clear();
    this.waitGate.reset();

    const chunk = this.currentChunk();
    if (chunk) this.cursor.jumpToMeasure(chunk.startMeasure);
    this.armWaitGate();
  }

  nextStage(): void {
    this.goToStage(this.stageIndexState() + 1);
  }

  previousStage(): void {
    this.goToStage(this.stageIndexState() - 1);
  }

  overrideTempo(bpm: number): void {
    this.tempoOverrideState.set(Math.max(20, Math.min(240, Math.round(bpm))));
  }

  clearTempoOverride(): void {
    this.tempoOverrideState.set(null);
  }

  // ── Attempt lifecycle ──────────────────────────────────────────────────────

  startAttempt(nowMs: number = performance.now()): void {
    this.resetAttempt();
    this.feedback.reset();
    this.attemptStartMs.set(nowMs);
    this.isPlayingState.set(true);
    this.waitChunkCompleteState.set(false);
    this.rewindToChunkStart();
  }

  /**
   * Walk away from the attempt without scoring it.
   *
   * This service is application scoped and outlives the practice screen, so leaving
   * mid-attempt used to strand `isPlaying` at true forever. The surface reopened
   * believing a run was in progress: Play replaced by a Stop for something that was not
   * running, and the hands, the tempo and both chunk arrows greyed out — every control
   * on the screen dead, with no way back short of a full page reload.
   *
   * Deliberately not {@link finishAttempt}. A learner who navigated away did not
   * complete a run, and recording a score plus a progress checkpoint for a run they
   * abandoned would put a result they never earned into their history.
   */
  abandonAttempt(): void {
    this.isPlayingState.set(false);
    this.waitChunkCompleteState.set(false);
    this.resetAttempt();
    this.feedback.reset();
    this.waitGate.reset();
  }

  /**
   * Record a played note and classify it.
   *
   * `expectedAtMs` is when the note was due; the caller derives it from the transport,
   * which owns wall-clock time. Passing it in keeps this service testable without a
   * running audio context.
   */
  recordNote(midi: number, atMs: number, expectedAtMs: number | null): NoteVerdict {
    // A press while the count-in still sounds is declined, visibly. Everything here is
    // measured against the chunk's first beat, seconds away — recording it would be
    // nonsense, and dropping it without a word reads as a broken instrument. The last
    // GOOD_WINDOW_MS before beat 1 falls through: anticipating the first beat is
    // playing, not jumping the gun, and claimHit still allows it only once.
    if (this.countInState.countingIn()) {
      const beatOneDeviation = expectedAtMs === null ? null : atMs - expectedAtMs;
      if (beatOneDeviation === null || beatOneDeviation < -GOOD_WINDOW_MS) {
        this.feedback.registerDiscard(midi, 'EARLY', beatOneDeviation, 'COUNT_IN');
        return 'EARLY';
      }
    }

    const expected = this.cursor.expectedPitches();
    const handFiltered = this.filterByHandMode(expected);

    let verdict: NoteVerdict;
    let deviation = 0;

    // A rhythm stage scores timing alone. The learner has been told any key counts, so
    // marking their key WRONG because it was not the notated pitch would contradict the
    // instruction on screen and teach them to distrust the feedback.
    if (this.practiceMode() === 'RHYTHM') {
      // No due beat means nothing to measure a tap against — the transport is not
      // laid out yet, or the chunk has run past its last step. Scoring it CORRECT by
      // default handed out a free 100% for mashing keys in that window.
      if (expectedAtMs === null) {
        this.feedback.registerDiscard(midi, 'EARLY', null, 'COUNT_IN');
        return 'EARLY';
      }

      deviation = atMs - expectedAtMs;
      const magnitude = Math.abs(deviation);
      verdict = magnitude <= this.perfectWindowMs()
        ? 'CORRECT'
        : deviation < 0 ? 'EARLY' : 'LATE';

      // Not a tap at this beat — see GOOD_WINDOW_MS. The verdict still goes back to the
      // caller, which has already sounded the key; it is only the record that declines it.
      if (magnitude > GOOD_WINDOW_MS) {
        this.feedback.registerDiscard(midi, verdict, deviation, 'OFF_BEAT');
        return verdict;
      }
      // One scored tap per beat. A second press on the same beat cannot add points or
      // extend a streak, however many times the key is pressed.
      if (!this.claimHit(String(expectedAtMs))) {
        this.feedback.registerDiscard(midi, verdict, deviation, 'DUPLICATE');
        return verdict;
      }

      this.pushPlayed({
        midi, atMs, verdict, deviationMs: deviation,
        measureIndex: this.cursor.currentMeasure(),
      });
      // No expected pitches on a rhythm stage: any key is the right key, so naming
      // one would contradict what the screen just told the learner.
      this.feedback.register(midi, verdict, [], deviation);
      // No cursor advance here: a rhythm stage runs a real transport, and that is
      // what moves the cursor. Advancing on the tap as well would step twice per beat.
      return verdict;
    }

    if (handFiltered.includes(midi)) {
      if (this.scoresTiming(expectedAtMs)) {
        deviation = atMs - (expectedAtMs as number);
        const magnitude = Math.abs(deviation);
        if (magnitude <= this.perfectWindowMs()) verdict = 'CORRECT';
        else verdict = deviation < 0 ? 'EARLY' : 'LATE';
      } else {
        // Wait-for-Me has no clock to be early or late against — that is the whole
        // promise of the mode. The right pitch is simply right, however long it took.
        verdict = 'CORRECT';
      }
    } else if (this.scoresTiming(expectedAtMs) && this.cursor.isPitchExpectedNearby(midi, 2)) {
      // Right note, wrong moment. Only meaningful where there IS a moment: in WAIT the
      // cursor is parked until the learner plays THIS note, so a note from two steps
      // ahead is not early, it is the wrong note.
      verdict = 'EARLY';
      deviation = -this.perfectWindowMs();
    } else if (this.isRolledChordNote(midi)) {
      // The next step's note, reached while finishing this one. A melody note over a
      // held chord is usually its own alignment step a few ticks later, so playing the
      // two together — which is how the music is written — put one of them here. It was
      // scored WRONG, and then demanded again a few milliseconds afterwards when its own
      // step armed: the same press punished and ignored at once, and a correctly played
      // bar reading 80%. The gate holds it and spends it on the step that wants it.
      verdict = 'CORRECT';
    } else {
      verdict = 'WRONG';
    }

    // Scored once per step and pitch. A repeat is not pushed into the record at all: as a
    // second CORRECT it lifted accuracy above 100%, and as anything else it would count a
    // press that is not a note of the score against the notes that are. The gate still
    // hears it below, so a note rolled early into the next step is carried as before.
    if (!this.isRepeatHit(midi, verdict, expectedAtMs)) {
      this.pushPlayed({
        midi,
        atMs,
        verdict,
        deviationMs: deviation,
        measureIndex: this.cursor.currentMeasure(),
      });

      // Raised here rather than in the three input handlers for the same reason
      // `advanceIfStepSatisfied` is: MIDI, QWERTY and the on-screen keyboard all funnel
      // through this method, and a copy in each is a copy that can be forgotten.
      this.feedback.register(
        midi,
        verdict,
        handFiltered,
        this.scoresTiming(expectedAtMs) ? deviation : null,
      );
    }

    this.advanceIfStepSatisfied(midi, atMs);
    return verdict;
  }

  /**
   * Has this pitch already been credited to the step it is being scored against?
   *
   * Wait-for-Me keeps the record itself: the gate's satisfied set is exactly "what this
   * step has already been given", rebuilt on every arm. FLOW has no gate, so the due
   * onset stands in for the step — unique per step, and what the timing was measured
   * against. With no onset there is no step to key on, and the note scores as before.
   */
  private isRepeatHit(
    midi: number,
    verdict: NoteVerdict,
    expectedAtMs: number | null,
  ): boolean {
    if (verdict === 'WRONG') return false;
    if (this.practiceMode() === 'WAIT') return this.waitGate.state().satisfied.includes(midi);
    if (expectedAtMs === null) return false;
    return !this.claimHit(`${expectedAtMs}:${midi}`);
  }

  /** Mark a hit as scored. False when it already was. */
  private claimHit(key: string): boolean {
    if (this.scoredThisPass.has(key)) return false;
    this.scoredThisPass.add(key);
    return true;
  }

  /**
   * Is this a note of the step immediately ahead, played as part of the current chord?
   *
   * Only one step of lookahead, and only where there is no clock. Two steps ahead is
   * playing ahead rather than playing together, and in FLOW the EARLY verdict above
   * already says the same thing with a measured deviation attached.
   *
   * Whether it is actually carried is the gate's decision and depends on
   * {@link CHORD_WINDOW_MS}; a learner slow enough to fall outside that window gets the
   * note back rather than having a step skipped for them.
   */
  private isRolledChordNote(midi: number): boolean {
    if (this.practiceMode() !== 'WAIT') return false;

    // Hand-filtered, because in a hands-separate stage the other hand's line is not part
    // of the exercise. A left-hand note played during a right-hand drill is not a rolled
    // chord; it is a note from music the learner was told to leave alone, and excusing it
    // would also walk the cursor forward on it.
    const mode = this.handMode();
    const hand: Hand | null = mode === 'BOTH' ? null : mode === 'RIGHT' ? 'RIGHT' : 'LEFT';

    return this.cursor.isPitchExpectedNearby(midi, CHORD_LOOKAHEAD_STEPS, hand);
  }

  /**
   * Is there a clock to be early or late against?
   *
   * Only FLOW stages run a transport. Everything else — Wait-for-Me above all — has no
   * moving time base, and scoring drift against one produced the bug this replaced:
   * `currentSeconds()` sat at 0 because the transport had never started, while the
   * expected onset came from the document's own timeline, so every correct note in
   * Wait-for-Me was several seconds "early", landed outside the GOOD window, and
   * dropped live accuracy — which counts only CORRECT — to zero.
   *
   * A null onset means the caller had no clock either, which is the same answer.
   */
  private scoresTiming(expectedAtMs: number | null): boolean {
    return expectedAtMs !== null && this.practiceMode() === 'FLOW';
  }

  /**
   * In WAIT mode, move the cursor on once the learner has played the whole step.
   *
   * Lives here rather than in the input handlers because every input path — MIDI, QWERTY
   * and the on-screen keyboard — already funnels through {@link recordNote}. Putting it
   * in the handlers instead would mean three copies, and the third one would be the one
   * that got forgotten.
   */
  private advanceIfStepSatisfied(midi: number, atMs: number): void {
    // FLOW and RHYTHM run a transport, and that is what moves the cursor — the rhythm
    // branch of `recordNote` returns before ever reaching here. Only Wait-for-Me advances
    // on the learner's own playing.
    if (this.practiceMode() !== 'WAIT') return;
    if (!this.waitGate.register(midi, atMs)) return;

    this.advanceStep(atMs);
  }

  /**
   * Move on, and keep moving while the step landed on has already been played.
   *
   * The loop is what makes the chord window mean anything. A learner who rolls a chord
   * across a step boundary has, by the time the first step opens, already played the
   * second — so the gate arms on it complete, and stopping there would leave the cursor
   * a step behind the music with nothing outstanding to move it.
   *
   * Bounded for the same reason {@link MAX_REST_SKIP} is: the window can only hold a
   * handful of notes, so a long run here means something is wrong and stopping beats a
   * frozen tab.
   */
  private advanceStep(atMs: number): void {
    // Captured before advancing: at the very end of the piece `next()` is a no-op, so
    // asking afterwards whether we ran out would always say no.
    const chunk = this.currentChunk();

    for (let carried = 0; carried < MAX_CHORD_CARRY; carried += 1) {
      const endOfPiece = this.cursor.isAtLastStep();

      this.cursor.next();
      this.armWaitGate(atMs);

      const pastChunkEnd =
        chunk !== null && this.cursor.currentMeasure() > chunk.endMeasure;

      if (endOfPiece || pastChunkEnd) {
        this.waitChunkCompleteState.set(true);
        return;
      }

      if (!this.waitGate.isComplete()) return;
    }
  }

  /** Point the gate at whatever the cursor is now waiting for. */
  private armWaitGate(atMs: number = performance.now()): void {
    this.waitGate.arm(this.handMode(), atMs);
    this.skipRestsForActiveHand();
  }

  /**
   * Walk past steps that ask nothing of the hand being practised.
   *
   * Practising the left hand over bars where the left hand rests used to hang forever:
   * the gate is armed with an empty pitch set, no key can ever satisfy it, and the
   * cursor never moves. Live accuracy reads 100% throughout, because with no notes
   * played there is nothing to be wrong — so it looks like it is working.
   *
   * Only WAIT needs this. FLOW and RHYTHM run a transport, and that already carries the
   * cursor through rests; stepping here as well would advance twice per beat.
   *
   * The bound is a safety net, not a policy: `cursor.next()` is a no-op at the last
   * step, so a piece that is rests to the end would otherwise spin.
   */
  private skipRestsForActiveHand(): void {
    if (this.practiceMode() !== 'WAIT') return;

    const chunk = this.currentChunk();
    let steps = 0;

    while (this.waitGate.isEmptyStep() && steps < MAX_REST_SKIP) {
      steps += 1;

      if (this.cursor.isAtLastStep()) {
        this.waitChunkCompleteState.set(true);
        return;
      }

      this.cursor.next();

      if (chunk !== null && this.cursor.currentMeasure() > chunk.endMeasure) {
        this.waitChunkCompleteState.set(true);
        return;
      }

      this.waitGate.arm(this.handMode(), performance.now());
    }
  }

  // ── Scoring ────────────────────────────────────────────────────────────────

  /** Notes the hand being practised owes over these steps. */
  expectedNotesInSteps(steps: readonly TimelineStep[]): number {
    return countExpectedNotes(steps, this.handMode(), this.practiceMode());
  }

  /**
   * How many notes the current chunk asks of the hand being practised.
   *
   * Zero is a real answer, not a broken one: a hands-separate stage over bars where
   * that hand rests expects nothing, and the scorer reads that as a perfect run. This
   * used to return a floor of 1, which turned an exercise the learner could not fail
   * into 0% and a RETRY.
   */
  expectedNotesForChunk(): number {
    const chunk = this.currentChunk();
    if (!chunk) return 0;
    return this.expectedNotesInSteps(
      this.cursor.stepsInRange(chunk.startMeasure, chunk.endMeasure),
    );
  }

  /**
   * The transport reached the end of the chunk and is about to start it again.
   *
   * Named for the end of a pass rather than the start of one, so that nobody wires it
   * into `startChunk` — which also runs the first pass, where nothing has been owed
   * yet. The pass just played is owed in full before the next one starts owing.
   */
  completeLoopPass(): void {
    if (!this.isPlayingState()) return;
    const owed = this.expectedNotesForChunk();
    this.expectedInCompletedPassesState.update((total) => total + owed);
    this.passesCompletedState.update((passes) => passes + 1);
    this.furthestMeasureThisPass = -1;
  }

  /**
   * Close the attempt, score it, and advance the mastery counters.
   *
   * The denominator is this service's to compute, not the caller's: it is the notes
   * owed over every pass the loop completed plus however far the current pass got, and
   * only the session knows how many passes there were. See {@link completeLoopPass}.
   */
  finishAttempt(nowMs: number = performance.now()): AttemptResult {
    const notes = this.playedState();
    const criterion = this.criterion();
    const notesExpected = this.notesExpectedSoFar();

    const correct = notes.filter((n) => n.verdict === 'CORRECT');
    const wrong = notes.filter((n) => n.verdict === 'WRONG');
    // On the right pitch, on time or not. What was asked for and never played is the
    // remainder — nothing records a miss as it happens, and nothing needs to.
    const onPitch = notes.filter(
      (n) => n.verdict === 'CORRECT' || n.verdict === 'EARLY' || n.verdict === 'LATE',
    );
    const notesMissed = Math.max(0, notesExpected - onPitch.length);

    // Nothing asked, nothing wrong. A chunk can legitimately expect no notes at all —
    // a left-hand stage over bars the left hand sits out — and the learner plays it
    // perfectly by playing nothing. Dividing by a floor of 1 instead scored that as
    // zero correct out of one imaginary note: 0%, a RETRY, and one rung from a
    // STEP_DOWN that would drop the tempo over a passage of rests.
    //
    // The clamp is a backstop, not the fix. A note recorded without an onset (see
    // `isRepeatHit`) is not keyed against its step, so a key held through the count-in
    // gap can still be credited twice; however that happens, nobody is shown 183%.
    const accuracy =
      notesExpected <= 0 ? 1 : Math.min(1, correct.length / notesExpected);

    const deviations = correct.map((n) => n.deviationMs);
    const mean =
      deviations.length === 0
        ? 0
        : deviations.reduce((sum, value) => sum + value, 0) / deviations.length;
    const rms =
      deviations.length === 0
        ? 0
        : Math.sqrt(
            deviations.reduce((sum, value) => sum + value * value, 0) / deviations.length,
          );

    const measureResults = this.tallyByMeasure(notes);

    let verdict: AttemptResult['verdict'] = 'RETRY';
    if (criterion) {
      const meetsAccuracy = accuracy >= criterion.minPitchAccuracy;
      const meetsTiming =
        criterion.maxTimingRmsMs === 0 || rms <= criterion.maxTimingRmsMs;
      const worstMeasure = Math.max(
        0,
        ...measureResults.map((m) => m.wrong + m.missed),
      );
      const meetsPerMeasure = worstMeasure <= criterion.maxErrorsPerMeasure;

      if (meetsAccuracy && meetsTiming && meetsPerMeasure) {
        verdict = 'PASS';
      } else if (accuracy < criterion.minPitchAccuracy * 0.7) {
        // Far off, not marginal: dropping the tempo helps more than another attempt.
        verdict = 'STEP_DOWN';
      }
    }

    const result: AttemptResult = {
      verdict,
      pitchAccuracy: Number(accuracy.toFixed(4)),
      notesExpected,
      notesCorrect: correct.length,
      notesWrong: wrong.length,
      notesMissed,
      timingMeanMs: Math.round(mean),
      timingRmsMs: Math.round(rms),
      rushBiasMs: Math.round(mean),
      measureResults,
      durationMs: Math.round(nowMs - this.attemptStartMs()),
      passesCompleted: this.passesCompletedState(),
    };

    this.isPlayingState.set(false);
    this.attemptCountState.update((count) => count + 1);
    this.consecutivePassesState.update((passes) =>
      verdict === 'PASS' ? passes + 1 : 0,
    );
    this.lastResultState.set(result);

    return result;
  }

  /** True when the stage's clean-run requirement has been met. */
  readonly stageCleared = computed(() => {
    const criterion = this.criterion();
    if (!criterion) return false;
    return this.consecutivePassesState() >= criterion.consecutiveCleanRuns;
  });

  private resetAttempt(): void {
    this.playedState.set([]);
    this.lastResultState.set(null);
    this.passesCompletedState.set(0);
    this.expectedInCompletedPassesState.set(0);
    this.furthestMeasureThisPass = -1;
  }

  /**
   * Everything the attempt has asked for so far.
   *
   * With no completed pass this is the whole chunk, as it always was: a learner who
   * stops halfway is not scored as if the rest were correct. With passes behind it, the
   * completed passes alone already amount to a whole chunk, so a Stop pressed the moment
   * a new pass began cannot read 0 / 0 and pass.
   */
  private notesExpectedSoFar(): number {
    if (this.passesCompletedState() === 0) return this.expectedNotesForChunk();
    return this.expectedInCompletedPassesState() + this.expectedNotesReachedThisPass();
  }

  /**
   * Notes the current pass has asked for so far.
   *
   * The transport is authoritative while it is still standing in the chunk. Once it has
   * been torn down — `PracticeAudioService.stop()` resets the cursor, and the view
   * scores before that for exactly this reason — fall back to the furthest bar the
   * learner's own notes reached: `currentMeasure` is what `recordNote` stamps on every
   * note, and the one position every caller can supply.
   */
  private expectedNotesReachedThisPass(): number {
    const chunk = this.currentChunk();
    if (!chunk) return 0;
    const steps = this.cursor.stepsInRange(chunk.startMeasure, chunk.endMeasure);

    const current = this.cursor.currentStep();
    if (
      current &&
      current.measure_index >= chunk.startMeasure &&
      current.measure_index <= chunk.endMeasure
    ) {
      return this.expectedNotesInSteps(steps.filter((step) => step.index <= current.index));
    }
    return this.expectedNotesInSteps(
      steps.filter((step) => step.measure_index <= this.furthestMeasureThisPass),
    );
  }

  /** The one way a note enters the record, so the pass high-water mark cannot be skipped. */
  private pushPlayed(note: PlayedNote): void {
    this.playedState.update((notes) => [...notes, note]);
    this.furthestMeasureThisPass = Math.max(this.furthestMeasureThisPass, note.measureIndex);
  }

  /**
   * In a hands-separate stage, the other hand's notes are not expected at all — so a
   * learner practising the right hand is never marked wrong for the left hand's silence.
   */
  private filterByHandMode(pitches: readonly number[]): number[] {
    const mode = this.handMode();
    if (mode === 'BOTH') return [...pitches];
    const hand: Hand = mode === 'RIGHT' ? 'RIGHT' : 'LEFT';
    return this.cursor.expectedPitchesForHand(hand);
  }

  private tallyByMeasure(notes: readonly PlayedNote[]): MeasureTally[] {
    const buckets = new Map<number, PlayedNote[]>();
    for (const note of notes) {
      const existing = buckets.get(note.measureIndex);
      if (existing) existing.push(note);
      else buckets.set(note.measureIndex, [note]);
    }

    return [...buckets.entries()]
      .sort(([a], [b]) => a - b)
      .map(([measureIndex, measureNotes]) => {
        const correct = measureNotes.filter((n) => n.verdict === 'CORRECT');
        const deviations = correct.map((n) => n.deviationMs);
        const rms =
          deviations.length === 0
            ? 0
            : Math.sqrt(
                deviations.reduce((sum, value) => sum + value * value, 0) /
                  deviations.length,
              );

        return {
          measureIndex,
          expected: measureNotes.length,
          correct: correct.length,
          wrong: measureNotes.filter((n) => n.verdict === 'WRONG').length,
          missed: measureNotes.filter((n) => n.verdict === 'MISSED').length,
          timingRmsMs: Math.round(rms),
        };
      });
  }
}

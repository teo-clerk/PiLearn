import { Injectable, computed, inject, signal } from '@angular/core';
import * as Tone from 'tone';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import type { Hand, TimelineStep } from '../../core/score/score-document.model';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { AlignmentCursorService } from './alignment-cursor.service';
import { CountInStateService } from './count-in-state.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * How long after the count-in's own end the wall-clock fallback clears the flag.
 *
 * The real transition is a transport event at beat 1; this only matters when the
 * transport never starts at all (a context stuck resuming, a start() that hung). Wide
 * enough that it can never race the genuine flip, short enough that the learner is
 * left with a live Stop button instead of a pinned "Counting in…".
 */
const COUNT_IN_WATCHDOG_MS = 2000;

/** A scheduled beat, emitted so the header's metronome indicator can flash in time. */
export interface BeatEvent {
  /** Monotonic counter — the header keys its pulse animation off this. */
  index: number;
  isDownbeat: boolean;
  atSeconds: number;
}

/**
 * Transport and metronome for the practice loop.
 *
 * Composes `PlayerAudioService` (Tone.js transport + SpessaSynth soundfont + metronome
 * click + count-in) rather than reimplementing it. That service is one of the genuinely
 * solid pieces of the legacy codebase; what it lacks is any notion of a *chunk*, which
 * is what this adds:
 *
 *   - playback bounded to the active chunk's measure range, not the whole piece
 *   - tempo taken from the active stage rather than the score's printed tempo
 *   - metronome and count-in driven by the measure's own time signature
 *   - looping within the chunk
 *   - an end-of-chunk callback so the attempt can be scored automatically
 */
@Injectable({ providedIn: 'root' })
export class PracticeAudioService {
  private readonly audio = inject(PlayerAudioService);
  private readonly session = inject(PracticeSessionService);
  private readonly cursor = inject(AlignmentCursorService);
  private readonly scoreDocument = inject(ScoreDocumentService);
  private readonly countInState = inject(CountInStateService);

  /**
   * Play the opposing hand during hands-separate stages.
   *
   * On by default: hearing the other hand is the point of hands-separate practice —
   * it keeps the learner in the harmonic and rhythmic context instead of drilling a
   * line in isolation.
   */
  private readonly guideTrackState = signal(true);
  /**
   * 0..1. Below the learner's own notes so theirs stay audible on top, but well clear
   * of inaudible — at 0.55 the opposing hand was being reported as silent, and a guide
   * track you cannot hear is the same as no guide track.
   */
  private readonly guideVolumeState = signal(0.75);

  /**
   * 0..1. Loud by default, because the complaint was never that the click was too
   * loud — it was that a soundfont percussion sample under a piano is inaudible, which
   * reads as a metronome that does not work. The learner can bring it down; they could
   * not previously bring it up.
   */
  private readonly metronomeVolumeState = signal(0.8);

  private readonly beatState = signal<BeatEvent | null>(null);
  private readonly isReadyState = signal(false);

  /**
   * Whether the engine is demonstrating the chunk rather than accompanying an attempt.
   *
   * Kept here rather than on the session because it is a property of the transport, not
   * of the learner's progress: nothing is scored, no attempt is open, and every input
   * path already declines to record while `PracticeSessionService.isPlaying` is false.
   */
  private readonly isListeningState = signal(false);

  /**
   * Whether the browser is still refusing to make sound.
   *
   * Polled rather than derived, because an AudioContext's state changes outside Angular
   * — the browser flips it on the first real gesture and tells nobody. A signal that
   * only updated when we happened to look would leave the "enable audio" banner up
   * after audio was already working.
   */
  private readonly audioBlockedState = signal(false);
  private detachStateListener?: () => void;

  readonly guideTrackEnabled = this.guideTrackState.asReadonly();
  readonly guideVolume = this.guideVolumeState.asReadonly();
  readonly metronomeVolume = this.metronomeVolumeState.asReadonly();
  readonly beat = this.beatState.asReadonly();
  readonly isReady = this.isReadyState.asReadonly();
  readonly isCountingIn = this.countInState.countingIn;
  readonly audioBlocked = this.audioBlockedState.asReadonly();
  readonly isListening = this.isListeningState.asReadonly();

  /** Monotonic beat counter for the header pulse. */
  readonly beatPulse = computed(() => this.beatState()?.index ?? 0);

  /**
   * Current transport position in seconds.
   *
   * This is the clock the learner is playing along to, and the only correct reference
   * for timing drift. Deriving it from the last beat instead would quantise every
   * deviation to a beat boundary and make sub-beat drift unmeasurable.
   */
  currentSeconds(): number {
    // Minus the lookahead, because the transport clock is not what the learner is
    // hearing. Tone reads its position at `context.currentTime + lookAhead` so it has
    // time to schedule ahead of the hardware, which is a tenth of a second by default —
    // so every press was stamped a tenth of a second after the sound it answered, and
    // arrived here as LATE. The metronome click is unaffected (it is scheduled at its
    // own exact audio time), which is why the two disagreed.
    return Math.max(0, this.audio.getCurrentTime() - this.lookAheadSec());
  }

  /**
   * How far the transport runs ahead of the sound.
   *
   * Read fresh rather than cached: the context can be replaced (the Firefox listener
   * shim rebuilds it) and a stale value would silently skew every timestamp.
   */
  private lookAheadSec(): number {
    return this.audio.lookAheadSeconds();
  }

  private beatCounter = 0;
  private guideNoteCount = 0;
  private onChunkEnd: (() => void) | null = null;

  /**
   * The mapping from the document's timeline to the transport's, for the chunk that is
   * currently scheduled.
   *
   * This service is the only thing that knows it: it chose the count-in length and the
   * tempo scale when it laid the chunk out. The input services used to rebuild the
   * expectation themselves from `step.start_sec` — raw document seconds, at the printed
   * tempo, with no count-in — and compare it against the transport clock. Two different
   * time bases, so every note was scored as wildly early even when perfectly placed.
   */
  private chunkStartSec = 0;
  private countInOffsetSec = 0;
  private transportScheduled = false;

  /**
   * Identifies the run of {@link startChunk} that is allowed to finish.
   *
   * `startChunk` awaits — for the soundfont, and again for the audio context to resume —
   * and everything after those awaits used to run no matter what happened during them.
   * Pressing Stop while the soundfont was still downloading therefore stopped nothing:
   * the click ran to completion, the button flipped back to Play, and then the pending
   * `startChunk` resumed and started the transport. The music began *after* Stop, with
   * no Stop button left on screen to press.
   *
   * {@link stop} bumps this; a run whose token no longer matches abandons quietly.
   */
  private startToken = 0;

  /**
   * Pending timer that clears the "counting in" flag.
   *
   * Held so a stop can cancel it. Otherwise it survives the stop and fires during the
   * *next* attempt, turning the indicator off while that count-in is still running.
   */
  private countInTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Load the soundfont.
   *
   * Idempotent and safe to call ahead of the first play; `PlayerAudioService` caches
   * the promise internally, so a second call awaits the first rather than re-fetching
   * several megabytes.
   */
  async prepare(): Promise<void> {
    if (this.isReadyState()) return;
    await this.audio.initSoundFont();
    this.isReadyState.set(true);
    this.refreshAudioBlocked();

    // The context exists only now, so this is the first moment a listener can attach.
    this.detachStateListener?.();
    this.detachStateListener = this.audio.onAudioStateChange(
      () => this.refreshAudioBlocked(),
    );
  }

  /**
   * Let the browser make sound. Must be called from inside a user gesture.
   *
   * Every transport entry point calls this, so a learner who presses Play never sees
   * the banner at all — it exists for the one who clicks a piano key first and would
   * otherwise meet a silent instrument.
   */
  async unlock(): Promise<void> {
    await this.audio.unlock();
    this.isReadyState.set(true);
    this.refreshAudioBlocked();
  }

  /**
   * When the cursor's current step is due, on the transport clock.
   *
   * The single source of truth for "when should this note be played", shared by QWERTY,
   * WebMIDI and the on-screen keyboard so all three are scored identically.
   *
   * Null whenever there is no transport running — Wait-for-Me, or before Play. Callers
   * pass the null straight through, and the session then scores pitch alone. Returning
   * a number here would be inventing a deadline that nothing is counting down.
   */
  expectedOnsetSeconds(): number | null {
    if (!this.transportScheduled) return null;
    // A demonstration is not an attempt. Handing out an onset here would let the input
    // services stamp deviations onto keys pressed while the learner listens.
    if (this.isListeningState()) return null;

    const step = this.dueStep();
    if (!step) return null;

    return this.countInOffsetSec + (step.start_sec - this.chunkStartSec) * this.tempoScale();
  }

  /**
   * The step the learner is actually due at.
   *
   * Usually the cursor's own step. In a stage that asks for one hand it is the next step
   * that hand appears in: steps are grouped by onset, so the cursor spends much of a
   * hands-separate drill parked on the other stave's notes, and timing the learner
   * against those marked them late for a note they had not been asked for. That is
   * exactly what a one-hand rhythm tap does for its whole length.
   */
  private dueStep(): TimelineStep | null {
    const current = this.cursor.currentStep();
    const mode = this.session.handMode();
    if (mode === 'BOTH' || !current) return current;

    const hand: Hand = mode === 'RIGHT' ? 'RIGHT' : 'LEFT';
    return this.cursor.stepAheadForHand(hand) ?? current;
  }

  /** Re-read the context state. Cheap, and the only way to notice an external change. */
  refreshAudioBlocked(): void {
    this.audioBlockedState.set(this.audio.isAudioBlocked());
  }

  /**
   * Start playing the active chunk.
   *
   * @param onEnd called when the chunk's last note has passed — the caller scores the
   *   attempt from it, or restarts when looping.
   */
  async startChunk(onEnd: () => void): Promise<void> {
    const chunk = this.session.currentChunk();
    if (!chunk) return;

    const token = ++this.startToken;

    // In WAIT mode there is no transport at all. The learner's own playing moves the
    // cursor (see WaitGateService), so scheduling a clock here would drag it away from
    // whatever note they are still hunting for — which is the exact opposite of what
    // the mode promises.
    if (this.session.practiceMode() === 'WAIT') {
      await this.prepare();
      if (token !== this.startToken) return;
      this.stopInternal();
      this.onChunkEnd = onEnd;
      // No cursor placement here. `PracticeSessionService.startAttempt` has already put
      // it at the chunk start and armed the gate to match, and this call — arriving a
      // microtask later, after the soundfont await — used to undo the half of that it
      // could reach, leaving the cursor and the gate on different steps.
      return;
    }

    await this.prepare();
    if (token !== this.startToken) return;
    this.stopInternal();
    this.onChunkEnd = onEnd;

    try {
      const bpm = this.session.targetTempoBpm();
      Tone.getTransport().bpm.value = bpm;

      const startStep = this.cursor.stepIndexForMeasure(chunk.startMeasure);
      const steps = this.cursor.stepsInRange(chunk.startMeasure, chunk.endMeasure);
      if (startStep < 0 || steps.length === 0) return;

      // The document's seconds are at the printed tempo. Practising at 60% means every
      // offset stretches by the inverse ratio — computing this once here keeps the
      // scaling out of every scheduling call below.
      const scale = this.tempoScale();
      const chunkStartSec = steps[0].start_sec;
      const lastStep = steps[steps.length - 1];
      const chunkEndSec =
        (lastStep.start_sec - chunkStartSec + this.stepDurationSec(lastStep)) * scale;

      const countInSec = await this.runCountIn(bpm);
      if (token !== this.startToken) return;

      // Remember the mapping so input handlers can ask when a step is due on THIS clock.
      this.chunkStartSec = chunkStartSec;
      this.countInOffsetSec = countInSec;
      this.transportScheduled = true;

      // Drive the cursor from the transport. Scheduling each step individually (rather
      // than polling) keeps the cursor locked to the audio clock, which is what the
      // learner actually hears.
      this.scheduleCursor(steps, chunkStartSec, countInSec, scale);

      // No rhythm-stage exception any more. `guideHands()` is empty whenever the learner
      // is playing both hands, which is every rhythm stage as generated — but a learner
      // who has chosen to tap ONE hand's rhythm now hears the other, which is the whole
      // reason to isolate a hand in the first place. Pitch is not scored here, so there is
      // nothing to give away.
      this.scheduleGuideTrack(chunk, chunkStartSec, countInSec, scale, this.guideHands());
      this.audio.setMetronomeVolume(this.metronomeVolumeState());
      this.startMetronome(bpm, countInSec);
      // Also offset: `scheduleEnd` silences the synth, and firing a lookahead early clips
      // the last note of every pass.
      this.audio.scheduleEnd(
        countInSec + chunkEndSec + this.lookAheadSec(),
        () => this.handleChunkEnd(),
      );

      // Through the session, so the wait gate follows the cursor. A loop pass re-enters
      // here without going through `startAttempt`, so this is a real rewind, not a
      // redundant one — but it has to move both, not just the cursor.
      this.session.rewindToChunkStart();
      await this.audio.start();

      this.undoIfSuperseded(token);
    } catch (error) {
      // A throw anywhere above must not leave half a chunk scheduled behind a live
      // count-in flag — unless a successor already owns the timeline, in which case
      // tearing it down here would stop the attempt the learner just started.
      if (token === this.startToken) this.stopInternal();
      throw error;
    }
  }

  /**
   * A stop that arrived while the context was resuming was already too late to be seen
   * by the token checks above: `PlayerAudioService.start()` had committed. Undo it.
   *
   * Only when nothing has been scheduled since. A Play that overtook this run shares its
   * in-flight `start()` promise — `PlayerAudioService` hands the same one to every caller
   * — so by the time this resumes, the successor may already have laid out its own chunk
   * and be waiting on the very transport start we are about to undo. This used to call
   * `stop()`, which bumped the token, emptied the timeline and reset the cursor of an
   * attempt it never knew about: a Stop button on screen and silence behind it.
   * `transportScheduled` is false exactly when the only thing running is our own
   * committed `transport.start()`, and a rewind is all that is needed to undo that.
   */
  private undoIfSuperseded(token: number): void {
    if (token === this.startToken || this.transportScheduled) return;
    this.audio.rewind();
  }

  /**
   * Sound a note the learner played, on any input.
   *
   * Called from every input path (MIDI, QWERTY, on-screen) so the instrument responds
   * identically however it is played. Without this the on-screen keyboard is silent,
   * which reads as broken rather than as "no audio for clicks".
   */
  playLearnerNote(midi: number, velocity = 88): void {
    if (!this.isReadyState()) return;

    // Pressing a key IS a user gesture, so this is a legitimate moment to unlock. A
    // learner who explores the keyboard before pressing Play should hear it.
    if (this.audioBlockedState()) {
      void this.unlock();
    }

    this.audio.playLearnerNote(midi, velocity);
  }

  /**
   * A short, quiet cue that the last note was wrong.
   *
   * Silently ignored before the soundfont has loaded: the alternative is unlocking
   * audio from a wrong note, which would let the very first thing a learner hears be
   * an error tone.
   */
  playErrorCue(): void {
    if (!this.isReadyState() || this.audioBlockedState()) return;
    this.audio.playErrorCue();
  }

  stopLearnerNote(midi: number): void {
    if (!this.isReadyState()) return;
    this.audio.stopLearnerNote(midi);
  }

  setGuideTrackEnabled(enabled: boolean): void {
    this.guideTrackState.set(enabled);
    // Silence anything already sounding, or a held chord rings on after the toggle.
    if (!enabled) this.audio.stopAllGuideNotes();
  }

  setGuideVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.guideVolumeState.set(clamped);
    this.audio.setGuideVolume(clamped);
  }

  /**
   * Metronome level, 0..1.
   *
   * Applied immediately rather than only at the next run: a learner reaching for this
   * slider is reacting to what they are hearing right now, and a level that took effect
   * on the next attempt would read as a control that does nothing.
   */
  setMetronomeVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.metronomeVolumeState.set(clamped);
    this.audio.setMetronomeVolume(clamped);
  }

  /**
   * Which hand the engine plays for the learner, or null for none.
   *
   * Hands-separate stages get the OPPOSING hand. A both-hands stage gets nothing
   * unless the guide track is explicitly enabled — playing the whole piece back over
   * a performance attempt would make the learner's own errors inaudible.
   */
  private guideHands(): readonly Hand[] {
    const mode = this.session.handMode();
    const opposing: readonly Hand[] =
      mode === 'RIGHT' ? ['LEFT'] : mode === 'LEFT' ? ['RIGHT'] : [];

    // A stage built around accompaniment turns the guide on regardless of the learner's
    // toggle: "Right hand with accompaniment" with the accompaniment silenced is not a
    // quieter version of the exercise, it is a different one.
    if (this.session.currentStage()?.stage.guideOpposingHand) return opposing;

    return this.guideTrackState() ? opposing : [];
  }

  pause(): void {
    this.audio.pause();
  }

  stop(): void {
    // Invalidate any `startChunk` still waiting on the soundfont or on the audio
    // context. Without this the stop is real but temporary: the pending run resumes
    // afterwards and starts the transport the learner just stopped.
    this.startToken += 1;
    this.stopInternal();
    this.audio.stop();
    this.cursor.reset();
  }

  /** Ratio between practice tempo and the score's printed tempo. */
  private tempoScale(): number {
    const printed = this.session.roadmap()?.targetTempoBpm ?? 0;
    const practice = this.session.targetTempoBpm();
    if (printed <= 0 || practice <= 0) return 1;
    return printed / practice;
  }

  private stepDurationSec(step: { duration_ticks: number }): number {
    const ppq = this.cursorPpq();
    const bpm = this.session.roadmap()?.targetTempoBpm ?? 120;
    if (ppq <= 0 || bpm <= 0) return 0.25;
    return (step.duration_ticks / ppq) * (60 / bpm);
  }

  private cursorPpq(): number {
    // The document is the authority on ticks-per-quarter. The fallback only guards a
    // divide-by-zero before the document has loaded.
    return this.scoreDocument.document()?.meta.ppq || 480;
  }

  /**
   * Play the count-in and return the offset the music should start at.
   *
   * Returns 0 when count-in is disabled, so callers need no special case.
   *
   * The "counting in" flag comes down with the sound, not with a clock: the flip is a
   * transport event at the count-in's last beat, deferred to `Tone.Draw` exactly like
   * the metronome pulse. That ties the transition to what the learner hears, and
   * `stopInternal`'s `clearSchedule` tears it down with everything else — a stop or a
   * loop restart at any point leaves no stale flip behind. The previous wall-clock
   * timer started when this method returned, seconds before the transport did, and a
   * loop re-entry cancelled it without resetting the flag, pinning "Counting in…"
   * forever.
   */
  private async runCountIn(bpm: number): Promise<number> {
    const bars = this.session.countInBars();
    if (bars === 0) return 0;

    const measure = this.activeMeasureSignature();
    // A degenerate tempo poisons every scheduled time downstream (NaN offsets that
    // Tone accepts silently and never fires). Falling back keeps the attempt alive.
    const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 60;

    this.countInState.setCountingIn(true);
    try {
      // `false`: the ongoing click belongs to startMetronome below, which reads THIS
      // surface's metronome toggle. Letting startCountIn schedule one too gave two
      // clicks out of phase, governed by unrelated legacy state.
      const offset = this.audio.startCountIn(
        bars,
        { timeSignature: [measure.numerator, measure.denominator] } as never,
        safeBpm,
        false,
      );

      const offsetSec =
        typeof offset === 'number' && Number.isFinite(offset) && offset > 0 ? offset : 0;
      if (offsetSec === 0) {
        // Nothing was scheduled, so nothing will ever clear the flag.
        this.countInState.setCountingIn(false);
        return 0;
      }

      this.audio.schedule((time: number) => {
        this.audio.scheduleDraw(() => {
          this.clearCountInTimer();
          this.countInState.setCountingIn(false);
        }, time);
      }, offsetSec);

      // Watchdog only: the transport flip above is the real transition. This fires
      // solely when the transport never ran at all (a context stuck resuming), so the
      // learner is left with a live Stop button instead of a pinned label. Held so a
      // stop can cancel it — an orphan would fire during the next attempt's count-in.
      this.clearCountInTimer();
      this.countInTimer = setTimeout(() => {
        this.countInTimer = null;
        this.countInState.setCountingIn(false);
      }, offsetSec * 1000 + COUNT_IN_WATCHDOG_MS);
      return offsetSec;
    } catch (error) {
      // Between "flag up" and "flip scheduled" nothing else can bring the flag down —
      // a throw in that window used to strand "Counting in…" on screen for good.
      this.countInState.setCountingIn(false);
      throw error;
    }
  }

  /**
   * Time signature of the chunk's first measure.
   *
   * Read from the ScoreDocument, not assumed: a 6/8 chunk counted in 4/4 gives the
   * learner the wrong count-in and a metronome on the wrong pulse. A degenerate
   * signature (0 or NaN from a bad OMR read) also falls back — a zero denominator
   * turns every count-in and metronome time into NaN, which Tone schedules silently
   * and never fires.
   */
  private activeMeasureSignature(): { numerator: number; denominator: number } {
    const fallback = { numerator: 4, denominator: 4 };
    const chunk = this.session.currentChunk();
    if (!chunk) return fallback;

    const measure = this.scoreDocument
      .measures()
      .find((m) => m.index === chunk.startMeasure);

    const signature = measure?.time_signature;
    if (
      !signature ||
      !Number.isFinite(signature.numerator) || signature.numerator <= 0 ||
      !Number.isFinite(signature.denominator) || signature.denominator <= 0
    ) {
      return fallback;
    }
    return signature;
  }

  /**
   * Schedule the opposing hand across the chunk.
   *
   * Note-on and note-off are scheduled as separate transport events rather than a
   * note-on plus a `setTimeout`: a timeout keeps running when the transport pauses,
   * which leaves the note sounding indefinitely.
   */
  private scheduleGuideTrack(
    chunk: { startMeasure: number; endMeasure: number },
    chunkStartSec: number,
    countInSec: number,
    scale: number,
    hands: readonly Hand[],
  ): void {
    if (hands.length === 0) return;

    this.audio.setGuideInstrument(0);
    this.audio.setGuideVolume(this.guideVolumeState());

    const measures = this.scoreDocument.measures();
    let scheduled = 0;

    for (const measure of measures) {
      if (measure.index < chunk.startMeasure || measure.index > chunk.endMeasure) continue;

      for (const voice of measure.voices) {
        for (const note of voice.notes) {
          if (!hands.includes(note.hand)) continue;

          const onAt = countInSec + (note.start_sec - chunkStartSec) * scale;
          const offAt = onAt + note.duration_sec * scale;
          if (onAt < 0) continue;

          // Grace notes carry a nominal duration from the parser; keep them short so
          // they read as ornaments rather than sustained notes.
          const velocity = note.is_grace ? 48 : 64;

          // Audible, not scheduled: SpessaSynth sounds a note the moment it is told to,
          // and a transport callback runs a lookahead before its own time — so the guide
          // track was arriving a tenth of a second ahead of the metronome it was
          // supposed to be in time with.
          this.scheduleAudible(() => this.audio.playGuideNote(note.midi, velocity), onAt);
          this.scheduleAudible(() => this.audio.stopGuideNote(note.midi), offAt);
          scheduled += 1;
        }
      }
    }

    this.guideNoteCount = scheduled;
  }

  /**
   * Click and pulse on every beat of the chunk.
   *
   * Scheduled on the Tone transport, not on `setInterval`. The interval version had
   * three faults that between them made the metronome feel broken:
   *
   *   - it ran on wall-clock time while the music ran on the audio clock, so the click
   *     drifted away from the notes over a long chunk, and further at fast tempos;
   *   - background tabs throttle timers to about one per second, which silently turned
   *     any tempo above 60 into a wrong one;
   *   - the count-in was handled by deferring `setInterval` behind a `setTimeout`. Stop
   *     during the count-in cleared a timer that did not exist yet, then the pending
   *     timeout fired and started an interval nothing held a handle to. It clicked over
   *     the next attempt, and a second orphan joined it each time.
   *
   * `transport.cancel()` in `stopInternal` tears this down with everything else, so a
   * stop at any point — including mid count-in — leaves nothing running.
   *
   * The click is fired from the audio callback for accuracy; the UI pulse is deferred
   * to `Tone.Draw` so signal writes never happen inside the audio callback.
   */
  private startMetronome(bpm: number, startOffsetSec: number): void {
    const beatSeconds = 60 / Math.max(1, bpm);
    const { numerator } = this.activeMeasureSignature();

    let beat = 0;
    this.audio.scheduleRepeat(
      (time: number) => {
        const index = beat;
        const isDownbeat = index % numerator === 0;
        beat += 1;

        if (this.session.metronomeEnabled()) {
          this.audio.playMetronomeClickAt(isDownbeat, time);
        }

        this.audio.scheduleDraw(() => {
          this.beatState.set({
            index: index + 1,
            isDownbeat,
            atSeconds: time,
          });
        }, time);
      },
      beatSeconds,
      startOffsetSec,
    );
  }

  /**
   * Schedule work whose effect is immediate, so that it lands with the sound.
   *
   * A Tone transport callback fires a lookahead BEFORE the `time` it was scheduled for,
   * on the assumption that it will use that `time` to schedule a Web Audio event. Two
   * things here do not: moving the cursor, and telling SpessaSynth to sound a note. Both
   * therefore happened a tenth of a second early — the cursor had usually left the
   * current step before that step was audible, so a note played on the beat was measured
   * against the NEXT step's onset and came back EARLY.
   */
  private scheduleAudible(callback: () => void, at: number): void {
    this.audio.schedule(callback, at + this.lookAheadSec());
  }

  /** Walk the cursor through a chunk's steps in time with the sound. */
  private scheduleCursor(
    steps: readonly TimelineStep[],
    chunkStartSec: number,
    countInSec: number,
    scale: number,
  ): void {
    for (const step of steps) {
      const at = countInSec + (step.start_sec - chunkStartSec) * scale;
      this.scheduleAudible(() => this.cursor.syncToTick(step.start_tick), at);
    }
  }

  /**
   * Play the chunk through as a demonstration — both hands, no grading.
   *
   * The learner asked to hear the exercise before attempting it, which was previously
   * only possible by playing it, which requires already being able to play it. Nothing is
   * scored: no attempt is opened, {@link expectedOnsetSeconds} returns null throughout, and
   * every input path already declines to record while the session is not playing. Keys
   * still sound, so a learner can follow along on the keyboard.
   *
   * Runs a transport even on a Wait-for-Me stage, which by design has none. That is where
   * this is most wanted: those are the stages a beginner meets first, and they are silent
   * until the learner works out the notes for themselves.
   */
  async startListening(onEnd: () => void): Promise<void> {
    const chunk = this.session.currentChunk();
    if (!chunk) return;

    const token = ++this.startToken;
    await this.prepare();
    if (token !== this.startToken) return;

    this.stopInternal();
    this.onChunkEnd = onEnd;

    const bpm = this.session.targetTempoBpm();
    Tone.getTransport().bpm.value = bpm;

    const steps = this.cursor.stepsInRange(chunk.startMeasure, chunk.endMeasure);
    if (steps.length === 0) return;

    const scale = this.tempoScale();
    const chunkStartSec = steps[0].start_sec;
    const lastStep = steps[steps.length - 1];
    const chunkEndSec =
      (lastStep.start_sec - chunkStartSec + this.stepDurationSec(lastStep)) * scale;

    this.chunkStartSec = chunkStartSec;
    this.countInOffsetSec = 0;
    this.transportScheduled = true;
    this.isListeningState.set(true);

    this.scheduleCursor(steps, chunkStartSec, 0, scale);
    // BOTH hands regardless of the stage: the point is to hear the music, and a
    // demonstration of half of it is not one.
    this.scheduleGuideTrack(chunk, chunkStartSec, 0, scale, ['LEFT', 'RIGHT']);

    this.audio.setMetronomeVolume(this.metronomeVolumeState());
    this.startMetronome(bpm, 0);
    this.audio.scheduleEnd(
      chunkEndSec + this.lookAheadSec(),
      () => this.handleListenEnd(),
    );

    this.session.rewindToChunkStart();
    await this.audio.start();

    this.undoIfSuperseded(token);
  }

  /**
   * The demonstration finished.
   *
   * Deliberately does not loop, whatever the loop toggle says. Loop is a drill setting —
   * it exists so a learner can keep playing a bar without pressing Play again — and a
   * demonstration that restarts forever has to be stopped by hand before they can start.
   */
  private handleListenEnd(): void {
    const callback = this.onChunkEnd;
    this.stopInternal();
    this.audio.stop();
    callback?.();
  }

  private handleChunkEnd(): void {
    const callback = this.onChunkEnd;
    this.stopInternal();

    if (this.session.loopEnabled()) {
      // Loop without scoring: the learner asked to keep drilling, and firing the
      // summary on every pass would make looping unusable. The pass that just ended is
      // still owed in full, so the summary at Stop divides by every pass played.
      this.session.completeLoopPass();
      void this.startChunk(callback ?? (() => undefined));
      return;
    }

    this.audio.stop();
    callback?.();
  }

  private stopInternal(): void {
    // Before anything else: notes scheduled before a loop jump have their note-offs
    // scheduled after it. Without this flush a held chord rings through the restart
    // and stacks on every pass until the synth runs out of voices.
    this.audio.stopAllGuideNotes();
    this.isListeningState.set(false);
    // Nothing is scheduled any more, so there is no onset to be measured against.
    this.transportScheduled = false;
    this.beatCounter = 0;
    this.audio.clearSchedule();
    // `clearSchedule` empties the timeline but leaves the clock running, and every event
    // above is placed relative to transport zero. Whatever was scheduled next therefore
    // landed at a time the transport had already passed: the cursor never left the first
    // step, the end callback never fired, and every press was measured against one fixed
    // onset while the clock climbed — LATE, for as long as the learner cared to press.
    // Only the repeating metronome survived, because Tone re-aligns a repeat to the
    // current tick, which made the surface look alive while nothing else was. A loop pass
    // was the common way in: it re-enters `startChunk` without going through `stop()`.
    this.audio.rewind();
    this.clearCountInTimer();
    this.countInState.setCountingIn(false);
  }

  private clearCountInTimer(): void {
    if (this.countInTimer === null) return;
    clearTimeout(this.countInTimer);
    this.countInTimer = null;
  }
}


import { Injectable, inject, OnDestroy, DestroyRef } from '@angular/core';
import * as Tone from "tone";
import { WorkletSynthesizer } from "spessasynth_lib";
import type { Note } from '@tonejs/midi/dist/Note';
import type * as Midi from '@tonejs/midi';
import { LiveStatus,  PlayerAssessService } from './player-assess.service';
import { PlayerStateService } from './player-state.service';
import { MidiServiceService } from '../../shared/services/midi-service.service';
import { TimeSignatureEvent } from '@tonejs/midi/dist/Header';

/**
 * Service responsable de la gestion de l'audio, des synthétiseurs et du scheduling des notes
 */
@Injectable({
  providedIn: 'root'
})
export class PlayerAudioService implements OnDestroy {

  spessasynth?: WorkletSynthesizer;
  pianoMLShouldPlay: boolean = false;
  private audioContext?: AudioContext;
  private initSoundFontPromise?: Promise<void>;
  private startPromise?: Promise<void>;
  private metronomTimeouts: Set<ReturnType<typeof setTimeout>> = new Set();
  /** Single output stage for everything the synth produces. */
  private masterGain?: GainNode;

  /** Unity. Named so the one place that sets the app's output level is findable. */
  private static readonly MASTER_GAIN = 1;

  // ── Metronome voice ────────────────────────────────────────────────────────
  // Synthesised here rather than played from the soundfont. The click used to be GM
  // percussion notes 33/34 on channel 9, which meant it did not exist until several
  // megabytes of GeneralUserGS had downloaded — so the first bars of the first attempt
  // of a session had no click at all — and when it did arrive those samples are quiet
  // enough against a piano that learners reported the metronome as simply not working.
  // Two oscillator pitches cost nothing, are ready on the first beat, and have a level
  // of their own that a slider can move.

  /** Beat one. A fifth above the others so the bar line is audible, not just louder. */
  private static readonly DOWNBEAT_PITCH = 'C5';
  private static readonly OFFBEAT_PITCH = 'G4';
  /** Long enough to read as a click, short enough not to blur into the next beat. */
  private static readonly CLICK_SECONDS = 0.03;
  /** Default level, 0..1. */
  private static readonly DEFAULT_METRONOME_VOLUME = 0.8;
  /**
   * Least gap between two clicks.
   *
   * `Tone.Synth` is monophonic and throws if a second attack is scheduled at or before
   * the previous one. A click is never meant to overlap itself, so nudging a duplicate
   * forward by a millisecond is inaudible and cheaper than a polyphonic voice.
   */
  private static readonly MIN_CLICK_GAP_SEC = 0.001;

  private metronomeSynth?: Tone.Synth;
  private metronomeGain?: Tone.Gain;
  private metronomeLevel = PlayerAudioService.DEFAULT_METRONOME_VOLUME;
  private lastClickAt = 0;
  private destroyRef = inject(DestroyRef);
  private soundFontAbortController?: AbortController;

  constructor(
    private assess: PlayerAssessService,
    private state: PlayerStateService,
    private midiService: MidiServiceService
  ) { }


  /**
   * Whether the browser is currently refusing to make sound.
   *
   * Autoplay policy suspends every AudioContext until the page has seen a real user
   * gesture. Until then the synth accepts notes and plays nothing — which reads as a
   * broken instrument, not as a permission prompt. The practice surface asks this so it
   * can say so out loud.
   *
   * Reports false before the context exists: nothing is blocked yet, it simply has not
   * been built, and warning about it would show the banner to everyone on page load.
   */
  isAudioBlocked(): boolean {
    // Both contexts, because they are not always the same one. Tone keeps its own until
    // `setContext` moves it onto ours, and a transport scheduled against a suspended
    // Tone context makes no sound however healthy the native one looks.
    if (this.audioContext?.state === 'suspended') return true;

    try {
      return Tone.getContext().state === 'suspended';
    } catch {
      // Tone has no context yet. Nothing is blocked; nothing has been built.
      return false;
    }
  }

  /**
   * Notify when the browser changes its mind about playing audio.
   *
   * The context can resume for reasons we never see — a click anywhere on the page, a
   * tab regaining focus. Without this the "enable audio" banner would stay up after
   * sound was already working, which is worse than never showing it.
   *
   * @returns a function that removes the listener.
   */
  onAudioStateChange(listener: () => void): () => void {
    const context = this.audioContext;
    if (!context) return () => undefined;

    context.addEventListener('statechange', listener);
    return () => context.removeEventListener('statechange', listener);
  }

  /**
   * Resume a suspended context. Must be called from within a user gesture.
   *
   * Order matters, and it used to be wrong: the soundfont was fetched first, and
   * awaiting several megabytes of network spends the user gesture, so the `Tone.start()`
   * that followed was no longer inside one and the browser could refuse it. The context
   * existed and was suspended, the transport therefore never advanced, and everything
   * driven by the transport — the metronome, the guide track — was silent while notes
   * played directly from an input handler were fine.
   *
   * Tone's context exists from module load, so it can be resumed immediately, before
   * anything is awaited.
   */
  async unlock(): Promise<void> {
    const context = this.ensureSharedContext();

    // Both resume calls are issued before the first `await`, so they run inside the call
    // stack of the gesture that triggered this. Firefox grants transient user activation
    // for the task the event was dispatched on and nothing after it: awaiting the native
    // resume first — which is what this used to do — meant `Tone.start()` ran a microtask
    // later, outside the activation, and could be refused with no error anyone saw.
    const resumed = context.state === 'suspended'
      ? context.resume()
      : Promise.resolve();
    const started = Tone.start();

    await resumed;
    await started;

    if (!this.spessasynth) {
      await this.initSoundFont();
    }
  }

  /**
   * One AudioContext for the whole app, shared with Tone.
   *
   * The synth and the transport used to run on separate contexts: `new AudioContext()`
   * here, and whatever Tone made for itself on import. That is why the metronome and
   * the guide track were silent while the learner's own notes played perfectly — notes
   * are sounded directly from an input handler on THIS context, which a click had
   * unlocked, whereas everything else is scheduled by a transport on a context that
   * had never been resumed and so never advanced. `isAudioBlocked()` inspected this
   * context and cheerfully reported that all was well.
   *
   * Tone is moved onto the synth's context rather than the reverse: Tone wraps its own
   * context in a ponyfill, and `new AudioWorkletNode(ponyfilledContext)` fails the
   * browser's native type check outright.
   */
  private ensureSharedContext(): AudioContext {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
      this.shimAudioListener(this.audioContext);
      Tone.setContext(new Tone.Context(this.audioContext));
    }
    return this.audioContext;
  }

  /**
   * Give Firefox's AudioListener the AudioParams Tone insists on.
   *
   * Tone initialises a `Listener` for every context it is handed, and that constructor
   * reads nine AudioParams off `rawContext.listener` — `positionX`, `forwardX`, `upX`
   * and the rest. Firefox implements none of them: its AudioListener still only has the
   * deprecated `setPosition()` / `setOrientation()` methods. Tone asserts, throws
   * "param must be an AudioParam", and `Tone.setContext` fails.
   *
   * Everything downstream then fails silently, which is why this was so hard to see from
   * the outside: the soundfont never loads, the transport never starts, `unlock()`
   * rejects so the "click to enable audio" button does nothing, and the native context
   * reports `running` throughout — so the app has no idea anything is wrong and the
   * learner gets a working-looking screen that makes no sound at all.
   *
   * The params are real ones, taken from gain nodes that are connected to nothing. Tone
   * writes zeroes into them at startup and neither we nor it ever reads them back: this
   * app has no 3D panning, and `Listener` is only constructed because Tone builds it for
   * every context whether or not anyone asked.
   */
  private shimAudioListener(context: AudioContext): void {
    const listener = context.listener as unknown as Record<string, unknown>;
    if (listener['positionX'] !== undefined) return;   // Chromium, Safari — nothing to do.

    const axes = [
      'positionX', 'positionY', 'positionZ',
      'forwardX', 'forwardY', 'forwardZ',
      'upX', 'upY', 'upZ',
    ];

    for (const axis of axes) {
      const spare = context.createGain();
      Object.defineProperty(listener, axis, {
        value: spare.gain,
        writable: false,
        configurable: true,
      });
    }
  }

  /**
   * Play a metronome click at a precise moment on the audio clock.
   *
   * `time` is passed straight to the voice rather than converted into a `setTimeout`.
   * That indirection existed because the soundfont could only ever sound a note *now*,
   * so a transport callback — which arrives early by its lookahead — had to be deferred
   * by the remaining wall time to land on the beat, and the click was then only ever as
   * accurate as a JS timer. An oscillator can be scheduled on the audio clock itself,
   * which is the same clock the notes are on.
   */
  playMetronomeClickAt(isStrong: boolean, time: number): void {
    this.soundMetronome(isStrong, time);
  }

  /**
   * Build the click voice, once, on the shared context.
   *
   * Deliberately lazy. Tone nodes bind to whatever context is current when they are
   * constructed, and `ensureSharedContext` is what moves Tone onto the synth's context
   * — a voice built before that would play into a context nothing ever resumes, which
   * is silence with no error to explain it.
   */
  private ensureMetronomeVoice(): Tone.Synth {
    this.ensureSharedContext();

    if (!this.metronomeSynth) {
      // Explicitly through a gain node to Tone's destination, so there is one findable
      // place that sets the click's level and one output stage shared with everything
      // else the transport plays.
      this.metronomeGain = new Tone.Gain(this.metronomeLevel).connect(Tone.getDestination());
      this.metronomeSynth = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.02 },
      }).connect(this.metronomeGain);
    }

    return this.metronomeSynth;
  }

  /** Sound one click, at `at` on the audio clock or immediately when it is omitted. */
  private soundMetronome(isStrong: boolean, at?: number): void {
    const voice = this.ensureMetronomeVoice();
    const startAt = Math.max(
      at ?? Tone.now(),
      this.lastClickAt + PlayerAudioService.MIN_CLICK_GAP_SEC,
    );
    this.lastClickAt = startAt;

    try {
      voice.triggerAttackRelease(
        isStrong ? PlayerAudioService.DOWNBEAT_PITCH : PlayerAudioService.OFFBEAT_PITCH,
        PlayerAudioService.CLICK_SECONDS,
        startAt,
        isStrong ? 1 : 0.7,
      );
    } catch (error: unknown) {
      // Caught because this runs inside a Tone transport callback: an exception here
      // would tear down the timeline and stop the music the click is counting. A
      // missing click is a far smaller failure than a stopped chunk, so it is reported
      // and the run continues.
      console.warn('Metronome click could not be scheduled', error);
    }

    this.mirrorClickToMidiOut(isStrong);
  }

  /**
   * Echo the click to a connected MIDI device.
   *
   * Separate from the audible click because it is a different output with a different
   * clock: a hardware device can only be told to play now, so this keeps the timer the
   * audio path no longer needs.
   */
  private mirrorClickToMidiOut(isStrong: boolean): void {
    const note = isStrong ? 34 : 33;   // 34 = Metronome Bell, 33 = Metronome Click
    this.midiService.pressDrum(note, isStrong ? 0.87 : 0.69);

    const timeoutId = setTimeout(() => {
      this.midiService.releaseDrum(note);
      this.metronomTimeouts.delete(timeoutId);
    }, 40);
    this.metronomTimeouts.add(timeoutId);
  }

  /**
   * Metronome level, 0..1.
   *
   * Ramped rather than set, because an instant gain change on a running node is an
   * audible step. 20ms is under the ear's resolution and well inside one click.
   */
  setMetronomeVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.metronomeLevel = clamped;
    this.metronomeGain?.gain.rampTo(clamped, 0.02);
  }

  getTransportSeconds(): number {
    return Tone.getTransport().seconds;
  }

  /**
   * Initialise le soundfont Spessasynth
   */
  async initSoundFont(): Promise<void> {
    if (this.initSoundFontPromise) {
      await this.initSoundFontPromise;
      return;
    }

    if (this.spessasynth != null) {
      console.warn('Spessasynth already initialized');
      return; // already initialized
    }

    this.initSoundFontPromise = (async () => {
      const context = this.ensureSharedContext();
      await context.audioWorklet.addModule("/assets/soundfonts/spessasynth_processor.min.js");
      this.spessasynth = new WorkletSynthesizer(context);

      // Everything audible passes one explicit output stage, and that stage is Tone's
      // destination — not `context.destination` directly. Both reach the same hardware,
      // but going through Tone means the soundfont (the learner's notes and the guide
      // track) and the synthesised metronome share one output, so a master level or a
      // mute applies to all of it rather than to whichever half was wired up second.
      this.masterGain = context.createGain();
      this.masterGain.gain.value = PlayerAudioService.MASTER_GAIN;
      this.spessasynth.connect(this.masterGain);
      Tone.connect(this.masterGain, Tone.getDestination());

      // Use AbortController to cancel fetch if service is destroyed
      this.soundFontAbortController = new AbortController();
      const response = await fetch("/assets/soundfonts/GeneralUserGS.sf3", {
        signal: this.soundFontAbortController.signal
      });
      const sfont = await response.arrayBuffer();
      await this.spessasynth.soundBankManager.addSoundBank(sfont, "main");
      await this.spessasynth.isReady;
      console.log('SoundFont initialized successfully');
    })();

    try {
      await this.initSoundFontPromise;
    } finally {
      this.initSoundFontPromise = undefined;
    }
  }



  /**
   * Schedule une note d'accompagnement
   */
  scheduleAccompanimentNote(
    channel: number,
    note: Note,
    startOffset: number,
    timeFactor: number,
    offset: number
  ): void {
    if (note.time < startOffset) return;
    if (note.midi === 0) return; // skip rest notes

    const noteStart = (note.time * timeFactor) - startOffset;
    const noteDuration = note.duration * timeFactor;
    const transport = Tone.getTransport();
    const roundedVelocity = Math.round(note.velocity * 84); // * 127 * 0.66 to reduce volume 

    // Note on
    transport.schedule(() => {
      this.spessasynth?.noteOn(channel, note.midi, roundedVelocity);
    }, noteStart + offset);

    // Note off
    transport.schedule(() => {
      this.spessasynth?.noteOff(channel, note.midi);
    }, noteStart + noteDuration + offset);
  }

  /**
   * Schedule toutes les notes d'une piste d'accompagnement
   */
  scheduleAccompanimentTrack(
    channel: number,
    track: Midi.Track,
    startTime: number,
    endCut: number,
    timeFactor: number,
    offset: number
  ): void {
    // Notes are time-ordered: skip early notes, then stop once we pass the end window.
    for (let i = 0; i < track.notes.length; i++) {
      const note = track.notes[i];
      const noteTime = note.time * timeFactor;
      if (noteTime < startTime) continue;
      if (noteTime >= endCut) break;
      this.scheduleAccompanimentNote(channel, note, startTime, timeFactor, offset);
    }
  }

  /**
   * Schedule toutes les pistes d'accompagnement
   */
  scheduleAccompanimentTracks(
    midi: Midi.Midi,
    startTime: number,
    endCut: number,
    timeFactor: number,
    offset: number
  ): void {

    for (const track of midi.tracks) {
      const channel = track.channel + 2; // avoid conflict with piano track (0 and 1)
      this.spessasynth?.programChange(channel, track.instrument.number);
      this.scheduleAccompanimentTrack(
        channel,
        track,
        startTime,
        endCut,
        timeFactor,
        offset
      );
    }
  }

  /**
   * Nettoie tous les événements schedulés
   */
  clearSchedule(): void {
    const transport = Tone.getTransport();
    const draw = Tone.getDraw();
    transport.cancel();
    draw.cancel();
  }

  /**
   * Démarre le transport
   */
  async start(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise;
      return;
    }

    this.pianoMLShouldPlay = this.midiService.pianoMLShouldPlay();

    this.startPromise = (async () => {
      if (!this.spessasynth) {
        await this.initSoundFont();
      }

      // Bounded: without a user activation the browser leaves resume() pending
      // forever, which pinned `startPromise` — and every start() for the life of the
      // page awaited a promise that would never settle. Proceeding after the timeout
      // starts the transport against a suspended context: silent, but recoverable by
      // the next gesture, unlike the deadlock.
      const resumeDeadline = new Promise<void>((resolve) => setTimeout(resolve, 3000));
      if (this.audioContext?.state === 'suspended') {
        await Promise.race([this.audioContext.resume(), resumeDeadline]);
      }

      await Promise.race([Tone.start(), resumeDeadline]);
      const transport = Tone.getTransport();
      if (transport.state !== 'started') {
        transport.start();
      }
    })();

    try {
      await this.startPromise;
    } finally {
      this.startPromise = undefined;
    }
  }

  /**
   * Met en pause le transport
   */
  pause(): void {
    this.spessasynth?.stopAll();
    Tone.getTransport().pause();
  }

  /**
   * Put the transport back at zero, stopped, and touch nothing else.
   *
   * Separate from {@link stop} because that also silences every learner note and clears
   * the metronome timers — right at the end of a run, wrong between two passes of a
   * loop, where a note held across the boundary would be cut. Not folded into
   * {@link start} because the desktop player resumes from a pause through `start()`
   * and has to keep its position.
   *
   * `transport.cancel()` alone is not this: it empties the timeline but leaves the clock
   * running, and everything the practice surface schedules is placed relative to zero.
   */
  rewind(): void {
    const transport = Tone.getTransport();
    transport.stop();
    transport.position = 0;
  }

  /**
   * Arrête et réinitialise le transport
   */
  stop(): void {
    this.stopAllGuideNotes();
    this.stopAllLearnerNotes();
    const draw = Tone.getDraw();
    this.rewind();
    this.clearSchedule();

    // Clear all metronome timeouts
    for (const timeoutId of this.metronomTimeouts) {
      clearTimeout(timeoutId);
    }
    this.metronomTimeouts.clear();

    // Cancel, never dispose. `Tone.getDraw()` is a per-context singleton shared with
    // every other service; disposing it here tore down the draw loop for the whole
    // application, so anything scheduled after the first stop() silently never ran.
    // ngOnDestroy below already carries this warning — stop() simply did not heed it.
    draw.cancel();
  }

  resetSession(): void {
    this.stop();
    this.pianoMLShouldPlay = false;
    for (const timeoutId of this.metronomTimeouts) {
      clearTimeout(timeoutId);
    }
    this.metronomTimeouts.clear();
    this.spessasynth?.stopAll();
  }

  /**
   * Schedule la fin de la lecture
   */
  scheduleEnd(endTime: number, onEndCallback: () => void): void {
    Tone.getTransport().schedule(() => {
      this.spessasynth?.stopAll();
      onEndCallback();
    }, endTime);
  }

  /**
   * Obtient le temps actuel du transport
   *
   * <p>Note that this runs {@link lookAheadSeconds} AHEAD of the sound: Tone reads the
   * transport position at `context.currentTime + lookAhead` so that it has time to
   * schedule. Anything comparing this against what the learner just heard has to take
   * that back off first.
   */
  getCurrentTime(): number {
    return Tone.getTransport().seconds;
  }

  /**
   * How far the transport clock runs ahead of the sound, in seconds.
   *
   * Tone schedules a lookahead — 0.1 s by default — so that a callback has time to place
   * a Web Audio event before it is due. Two consequences follow, and both were being
   * ignored:
   *
   *   - a transport callback fires a lookahead BEFORE its own `time`, so anything it does
   *     immediately (a soundfont note-on, moving the cursor) happens early;
   *   - `getCurrentTime()` is a lookahead AHEAD of the audio actually playing.
   *
   * Events given an explicit `time` — the metronome click, `Tone.Draw` — are unaffected,
   * which is why the click stayed in place while everything measured against it drifted.
   */
  lookAheadSeconds(): number {
    try {
      return Tone.getContext().lookAhead;
    } catch {
      // Before any context exists there is nothing to compensate for, and guessing a
      // value here would shift every timestamp by a tenth of a second for no reason.
      return 0;
    }
  }

  /**
   * Vérifie si le transport est en cours de lecture
   */
  isPlaying(): boolean {
    return Tone.getTransport().state === 'started';
  }

  /**
   * Schedule une callback à un temps donné
   */
  schedule(callback: (time: number) => void, time: number): void {
    Tone.getTransport().schedule(callback, time);
  }

  /**
   * Schedule a repeating callback on the transport.
   *
   * Preferred over `setInterval` for anything that must stay in time with the music:
   * the transport clock is the same one the notes are scheduled against, and it does
   * not get throttled when the tab loses focus. Cleared by `clearSchedule()` along
   * with every other transport event.
   *
   * @param interval seconds between fires
   * @param startTime seconds from the transport's zero
   */
  scheduleRepeat(
    callback: (time: number) => void,
    interval: number,
    startTime = 0,
  ): void {
    Tone.getTransport().scheduleRepeat(callback, interval, startTime);
  }

  /**
   * Schedule dans le contexte de dessin (pour les updates UI)
   */
  scheduleDraw(callback: () => void, time: number): void {
    Tone.getDraw().schedule(callback, time);
  }

  private isNotHandAwaited(hand: string, midiPitch: number) {
    return (((hand === 'rh' && this.state.playConfiguration.waitForRightHand)
      || (hand === 'lh' && this.state.playConfiguration.waitForLeftHand))
      && (midiPitch >= this.state.leftmostKey && midiPitch <= this.state.rightmostKey)
    );
  }

  /**
   * Schedule une note de main (gauche ou droite) avec tous ses événements
   */
  scheduleHandNote(
    hand: string,
    note: Note,
    startTime: number,
    timeFactor: number,
    offset: number,
    callbacks: {
      onNoteStart: (time: number, note: Note, liveStatus: LiveStatus) => void;
      onNoteEnd: (time: number, note: Note, liveStatus: LiveStatus) => void;
    }
  ): void {
    const noteTimeStart = (note.time * timeFactor) - startTime;
    const noteTimeEnd = noteTimeStart + (note.duration * timeFactor);
    const playConfig = this.state.playConfiguration;
    const isHandAwaited = (((hand === 'rh' && playConfig.waitForRightHand)
      || (hand === 'lh' && playConfig.waitForLeftHand))
      && (note.midi >= this.state.leftmostKey && note.midi <= this.state.rightmostKey)
    );

    // Calculate consistent timing: audio & UI both use offset when hand is not awaited
    const scheduleStartTime = !isHandAwaited ? noteTimeStart + offset : noteTimeStart;
    const scheduleEndTime = !isHandAwaited ? noteTimeEnd + offset : noteTimeEnd;
    
    // Cache transport & draw to avoid repeated accessor calls
    const transport = Tone.getTransport();
    const draw = Tone.getDraw();
    const roundedVelocity = Math.round(note.velocity * 127);

    // Schedule note start (UI updates, cursor advance, keyboard light on)
    transport.schedule((time: number) => {
      draw.schedule(() => {
        if (isHandAwaited) {
          const liveStatus = this.assess.learnExpectation(this.getCurrentTime(), noteTimeEnd, note, hand);
          callbacks.onNoteStart(time, note, liveStatus);
        } else {
          const liveStatus = this.assess.getExpectation();
          callbacks.onNoteStart(time, note, liveStatus);
        }
      }, time);
    }, scheduleStartTime);

    // Schedule piano audio start
    transport.schedule((time: number) => {
      if (!isHandAwaited) {
        this.midiService.pressOutput(note.midi, note.velocity);
        if (this.pianoMLShouldPlay) {
          this.spessasynth?.noteOn(0, note.midi, roundedVelocity);
        }
      } 
    }, scheduleStartTime);

    // Schedule note end (keyboard light off, piano audio stop)
    transport.schedule((time: number) => {
      if (!isHandAwaited) {
        this.midiService.releaseOutput(note.midi);
        if (this.pianoMLShouldPlay) {
          this.spessasynth?.noteOff(0, note.midi);
        }
      }

      draw.schedule(() => {
        const liveStatus = this.assess.getExpectation();
        callbacks.onNoteEnd(time, note, liveStatus);
      }, time);
    }, scheduleEndTime);

  }



  /**
   * Schedule toutes les notes d'une piste (main gauche ou droite)
   */
  scheduleHandTrack(
    hand: string,
    track: Midi.Track,
    startTime: number,
    endCut: number,
    offset: number,
    timeFactor: number,
    callbacks: {
      onNoteStart: (time: number, note: Note, liveStatus: LiveStatus) => void;
      onNoteEnd: (time: number, note: Note, liveStatus: LiveStatus) => void;
    }
  ): void {

    // Notes are time-ordered: skip early notes, then stop once we pass the end window.
    for (let i = 0; i < track.notes.length; i++) {
      const note = track.notes[i];
      const noteTime = note.time * timeFactor;
      if (noteTime < startTime) continue;
      if (noteTime >= endCut) break;
      this.scheduleHandNote(hand, note, startTime, timeFactor, offset, callbacks);
    }
  }


  // ── Guide-track channel ────────────────────────────────────────────────────
  // A dedicated MIDI channel for accompaniment, so the guide can be balanced and
  // silenced independently of the learner's own playback (channel 0) and the
  // metronome (channel 9, GM percussion).
  static readonly GUIDE_CHANNEL = 1;

  /**
   * Channel for notes the learner plays themselves.
   *
   * Separate from the guide (1) and the metronome (9) so all three can be balanced
   * independently — and so a guide flush at a loop boundary never cuts a note the
   * learner is still holding.
   */
  static readonly LEARNER_CHANNEL = 0;

  private learnerActiveNotes = new Set<number>();

  /** Sound a note the learner just played. Polyphonic — no implicit note-off. */
  playLearnerNote(midi: number, velocity = 88): void {
    this.spessasynth?.noteOn(
      PlayerAudioService.LEARNER_CHANNEL,
      midi,
      Math.max(1, Math.min(127, Math.round(velocity))),
    );
    this.learnerActiveNotes.add(midi);
  }

  stopLearnerNote(midi: number): void {
    this.spessasynth?.noteOff(PlayerAudioService.LEARNER_CHANNEL, midi);
    this.learnerActiveNotes.delete(midi);
  }

  stopAllLearnerNotes(): void {
    for (const midi of this.learnerActiveNotes) {
      this.spessasynth?.noteOff(PlayerAudioService.LEARNER_CHANNEL, midi);
    }
    this.learnerActiveNotes.clear();
  }


  private guideActiveNotes = new Set<number>();

  /** Sound one guide note immediately. Called from a transport callback. */
  playGuideNote(midi: number, velocity = 64): void {
    const channel = PlayerAudioService.GUIDE_CHANNEL;
    this.spessasynth?.noteOn(channel, midi, Math.max(1, Math.min(127, Math.round(velocity))));
    this.guideActiveNotes.add(midi);
  }

  /** Release one guide note. */
  stopGuideNote(midi: number): void {
    this.spessasynth?.noteOff(PlayerAudioService.GUIDE_CHANNEL, midi);
    this.guideActiveNotes.delete(midi);
  }

  /**
   * Release every sounding guide note.
   *
   * Essential at a loop boundary: notes scheduled before the jump have note-offs
   * scheduled after it, so without an explicit flush a held chord rings through the
   * restart and accumulates on every pass.
   */
  stopAllGuideNotes(): void {
    for (const midi of this.guideActiveNotes) {
      this.spessasynth?.noteOff(PlayerAudioService.GUIDE_CHANNEL, midi);
    }
    this.guideActiveNotes.clear();
  }

  /** Guide channel volume, 0..1. Uses CC7 (channel volume). */
  setGuideVolume(volume: number): void {
    const value = Math.max(0, Math.min(127, Math.round(volume * 127)));
    this.spessasynth?.controllerChange(PlayerAudioService.GUIDE_CHANNEL, 7, value);
  }

  /** Instrument for the guide channel. 0 = Acoustic Grand Piano. */
  setGuideInstrument(program = 0): void {
    this.spessasynth?.programChange(PlayerAudioService.GUIDE_CHANNEL, program);
  }

  /**
   * A metronome tick, now.
   *
   * The downbeat is both louder and a fifth higher than the offbeats, so a learner can
   * hear where the bar starts rather than only that something happened. It no longer
   * goes through the soundfont at all: the samples it used are quiet enough against a
   * piano to read as silence, and — more to the point — they do not exist until the
   * soundfont has finished downloading, which is exactly when a count-in needs them.
   */
  playMetronomeClick(isStrong: boolean): void {
    this.soundMetronome(isStrong);
  }


  /**
   * A short, quiet cue for a wrong note.
   *
   * Deliberately percussive rather than a pitched "wrong" chord: the learner is already
   * hearing the note they played, and layering a second pitch on top muddies what they
   * just did. A dry side-stick reads as "not that" without competing musically.
   *
   * Channel 9 is GM percussion, the same channel as the metronome, so it inherits a
   * drum kit that every soundfont provides.
   */
  playErrorCue(velocity = 28): void {
    const SIDE_STICK = 37;
    this.spessasynth?.noteOn(9, SIDE_STICK, velocity);
    const timeoutId = setTimeout(() => {
      this.spessasynth?.noteOff(9, SIDE_STICK);
      this.metronomTimeouts.delete(timeoutId);
    }, 60);
    this.metronomTimeouts.add(timeoutId);
  }

  /**
   * Décompte de mesure précis avant le départ, basé sur Tone.Transport
   */
  startCountIn(
    bar: number,
    timeSigEvent: TimeSignatureEvent,
    bpm: number,
    withOngoingMetronome = true,
  ): number {
    let offset = 0;
    const [numerator, denominator] = timeSigEvent?.timeSignature || [4, 4];

    const beatDurationMs = (60000 / bpm);
    const beatUnitFactor = 4 / denominator;
    const measureDurationSeconds = numerator * beatUnitFactor * beatDurationMs / 1000;

    let beatsPerBar = numerator;
    if (denominator > 8) {
      // Try to normalize meter to an equivalent x/4 pulse grid.
      // Example: 12/16 -> 3/4, 6/8 -> 3/4.
      const quarterBasedNumerator = (numerator * 4) / denominator;
      if (Number.isInteger(quarterBasedNumerator) && quarterBasedNumerator > 0) {
        beatsPerBar = quarterBasedNumerator;
      } else if ((denominator === 8 || denominator === 16) && numerator % 3 === 0) {
        // Fallback for compound meters that cannot be represented as an integer x/4.
        beatsPerBar = numerator / 3;
      }
    }

    const stepSeconds = measureDurationSeconds / beatsPerBar;

    // A degenerate step (zero/NaN bpm or time signature) makes every scheduled time
    // NaN — which Tone accepts silently and never fires, so the count-in "runs"
    // without a single click and without ever ending. Refuse to schedule instead.
    if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) return 0;

    // Cache transport to avoid repeated accessor calls in loop
    const transport = Tone.getTransport();

    const totalCountInBeats = beatsPerBar * bar;
    for (let i = 0; i < totalCountInBeats; i++) {
      offset = i * stepSeconds;

      // Scheduled at the callback's own time, not on arrival. The count-in is where
      // timing accuracy matters most — it is the pulse the learner takes their tempo
      // from — and firing on arrival put every beat of it a lookahead early.
      transport.scheduleOnce((time: number) => {
        this.playMetronomeClickAt(i % beatsPerBar === 0, time);
      }, i * stepSeconds);
    }

    offset = totalCountInBeats * stepSeconds;

    // The ongoing click after the count-in.
    //
    // `withOngoingMetronome` exists because the practice surface schedules its own,
    // driven by ITS metronome toggle. With both running the learner heard two clicks
    // slightly out of phase, or — when the legacy flag disagreed with the practice
    // toggle — none at all from the source they had just switched on. Ownership is now
    // explicit at the call site instead of being decided by unrelated legacy state.
    if (withOngoingMetronome && this.state.playConfiguration.useMetronome) {
      let beatInBar = 0;
      transport.scheduleRepeat((time: number) => {
        const currentBeat = beatInBar;
        beatInBar = (beatInBar + 1) % beatsPerBar;
        this.playMetronomeClickAt(currentBeat === 0, time);
      }, stepSeconds, offset);
    }
    return offset;
  }

  ngOnDestroy(): void {
    // Cancel any ongoing fetch requests
    if (this.soundFontAbortController) {
      this.soundFontAbortController.abort();
      this.soundFontAbortController = undefined;
    }

    // Clear all metronome timeouts
    for (const timeoutId of this.metronomTimeouts) {
      clearTimeout(timeoutId);
    }
    this.metronomTimeouts.clear();

    // The click voice holds an oscillator and a gain on the shared context; both stay
    // connected to the destination until disposed.
    this.metronomeSynth?.dispose();
    this.metronomeSynth = undefined;
    this.metronomeGain?.dispose();
    this.metronomeGain = undefined;

    // Stop transport and clear all schedules
    try {
      const transport = Tone.getTransport();
      if (transport.state === 'started' || transport.state === 'paused') {
        transport.stop();
        transport.position = 0;
      }
      this.clearSchedule();
      // Note: Do NOT call draw.dispose() as Tone.Draw is a global singleton
      // shared with other services. Only cancel pending draws.
      const draw = Tone.getDraw();
      draw.cancel();
    } catch (e) {
      // Tone may be disposed
    }

    // Dispose WorkletSynthesizer
    if (this.spessasynth) {
      this.spessasynth.stopAll();
      this.spessasynth = undefined;
    }

    // Close AudioContext
    if (this.audioContext) {
      if (this.audioContext.state !== 'closed') {
        this.audioContext.suspend().catch(() => {
          // Context already closed or suspended
        });
      }
      this.audioContext = undefined;
    }
  }

}

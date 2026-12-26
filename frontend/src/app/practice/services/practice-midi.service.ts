import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MidiServiceService } from '../../shared/services/midi-service.service';
import { midiToName } from '../components/virtual-keyboard/keyboard-geometry';
import { PracticeAudioService } from './practice-audio.service';
import { type NoteVerdict, PracticeSessionService } from './practice-session.service';

export interface LiveNoteEvent {
  midi: number;
  verdict: NoteVerdict;
  /** Signed ms against the expected onset. Negative is early. */
  deviationMs: number;
}

/**
 * Routes WebMIDI input into the practice assessment loop.
 *
 * Composes the existing `MidiServiceService` (device discovery, enable/disable,
 * note-on/off as a signal) and adds the piece it has no concept of: *when a note was
 * due*. Drift is measured against the current step's scheduled onset, taken from the
 * audio clock rather than `Date.now()` — the transport is what the learner is playing
 * along to, and wall-clock time drifts from it under load.
 */
@Injectable({ providedIn: 'root' })
export class PracticeMidiService {
  private readonly midi = inject(MidiServiceService);
  private readonly session = inject(PracticeSessionService);
  private readonly audio = inject(PracticeAudioService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly heldState = signal<readonly number[]>([]);
  private readonly lastEventState = signal<LiveNoteEvent | null>(null);
  private readonly isListeningState = signal(false);
  private readonly lastKeyNameState = signal<string | null>(null);
  private readonly lastKeyStampState = signal(0);

  /** Keys currently held down — bound straight to the virtual keyboard. */
  readonly heldNotes = this.heldState.asReadonly();
  readonly lastEvent = this.lastEventState.asReadonly();
  /** True while an attempt is being scored. Says nothing about hardware. */
  readonly isListening = this.isListeningState.asReadonly();

  /**
   * True when a MIDI instrument is plugged in.
   *
   * Derived from the browser's port list, not from `isListening`: the two used to be
   * one signal, so the "MIDI keyboard" option stayed greyed out with a piano attached
   * until Play was pressed — and then lit up with no piano at all.
   */
  readonly hasDevice = this.midi.hasConnectedInput;

  /** True when the visitor has blocked MIDI for this site. A cable will not fix it. */
  readonly isBlocked = computed(() => this.midi.midiAccessState() === 'denied');

  readonly accessState = this.midi.midiAccessState;
  /** Name of the instrument being listened to; null when none is connected. */
  readonly deviceName = this.midi.activeInputName;

  /**
   * The last key pressed on the hardware, in or out of an attempt, e.g. "C4".
   *
   * The learner's proof that the cable works: "press any key" needs an answer before
   * anything is being scored.
   */
  readonly lastKeyName = this.lastKeyNameState.asReadonly();
  /** Counts presses, so a repeat of the same key can still be shown as a new one. */
  readonly lastKeyStamp = this.lastKeyStampState.asReadonly();

  constructor() {
    // A subscription, not an `effect()` on the `midiEvent` signal. The effect version
    // scored every hit twice: `recordNote` reads the cursor and the wait gate, then
    // advances them, and an effect that changes a signal it read is re-run — with the
    // same note-on. It also collapsed a chord's burst of messages to the last one.
    // The stream delivers each event once, synchronously, outside any reactive context.
    this.midi.midiEvents$
      .pipe(takeUntilDestroyed())
      .subscribe((event) => this.handle(event.note, event.type, event.time));

    this.destroyRef.onDestroy(() => this.stop());

    // Ask for the hardware as soon as the practice surface exists. Nothing on this
    // route asked before, so the browser never enumerated the ports and a connected
    // piano was invisible by construction. The access object is kept by the shared
    // service, which keeps watching `statechange` for plug and unplug.
    void this.midi.ensureMidiAccess();
  }

  /** Resolves once the browser has answered the access request, whichever way. */
  ready(): Promise<void> {
    return this.midi.ensureMidiAccess().then(() => undefined);
  }

  start(): void {
    this.isListeningState.set(true);
    this.heldState.set([]);
    this.lastEventState.set(null);
  }

  stop(): void {
    this.isListeningState.set(false);
    this.heldState.set([]);
  }

  /**
   * Handle one note-on/note-off.
   *
   * `eventTimeMs` comes from the WebMIDI event where available. It is used only to
   * order events; the deviation itself is measured against the audio clock, because
   * WebMIDI timestamps and the Tone.js transport share no origin.
   */
  private handle(midi: number, type: 'down' | 'up', eventTimeMs: number): void {
    if (type === 'up') {
      this.heldState.update((notes) => notes.filter((note) => note !== midi));
      this.audio.stopLearnerNote(midi);
      return;
    }

    this.heldState.update((notes) =>
      notes.includes(midi) ? notes : [...notes, midi],
    );
    // Sound it regardless of whether an attempt is running: a keyboard that stays
    // silent outside a take feels broken.
    this.audio.playLearnerNote(midi);
    this.lastKeyNameState.set(midiToName(midi));
    this.lastKeyStampState.update((stamp) => stamp + 1);

    if (!this.session.isPlaying()) {
      // Free play outside an attempt: light the key, score nothing.
      return;
    }

    // The same two numbers the QWERTY and on-screen paths use, from the same clock, so
    // an attempt on hardware is directly comparable to one on the computer keyboard.
    const nowSec = this.audio.isReady() ? this.currentTransportSeconds() : null;
    const expectedSec = this.audio.expectedOnsetSeconds();

    const nowMs = nowSec !== null ? nowSec * 1000 : eventTimeMs;
    const expectedMs = expectedSec !== null && nowSec !== null ? expectedSec * 1000 : null;

    const verdict = this.session.recordNote(midi, nowMs, expectedMs);

    this.lastEventState.set({
      midi,
      verdict,
      deviationMs: expectedMs === null ? 0 : Math.round(nowMs - expectedMs),
    });
  }

  private currentTransportSeconds(): number {
    // Reading through the audio service keeps Tone.js out of this file, so the
    // transport can be swapped without touching input handling.
    return this.audio.currentSeconds();
  }

  // ── Device management (delegated) ─────────────────────────────────────────

  /** Instruments plugged in right now, for a device picker. */
  inputs(): readonly MIDIInput[] {
    return this.midi.connectedInputs();
  }

  /** Listen to this input only, and remember it. */
  enableInput(device: MIDIInput): void {
    this.midi.setInputDeviceEnabled(device, true);
  }

  disableInput(device: MIDIInput): void {
    this.midi.setInputDeviceEnabled(device, false);
  }

  isInputEnabled(device: MIDIInput): boolean {
    return this.midi.isInputMidiDeviceEnabled(device);
  }
}

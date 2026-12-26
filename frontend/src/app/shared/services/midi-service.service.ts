import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Subject } from 'rxjs';
import type { MidiEvent, MidiStateEvent } from '../model/webmidi';

/**
 * Where the browser stands on handing us the hardware.
 *
 * `denied` is kept apart from "no device" because from the outside they look the same
 * — a greyed-out MIDI option — and call for opposite fixes: one is a cable, the other
 * is a site setting.
 */
export type MidiAccessState = 'idle' | 'requesting' | 'granted' | 'denied' | 'unsupported';

@Injectable({
  providedIn: 'root'
})
export class MidiServiceService {
  private platformId = inject(PLATFORM_ID);
  private isBrowser: boolean;

  private readonly midiInputStorageKey = 'midiInputDevicesEnabled';
  private readonly midiOutputStorageKey = 'midiOutputDevicesEnabled';

  enabledInputDevices: Map<string, MIDIInput> = new Map()
  enabledOutputDevices: Map<string, MIDIOutput> = new Map()
  octave = 4
  noteChannel = 144;
  drumChannel = 153;
  pressedNotes = new Map<number, { time: number; vel: number }>()

  /**
   * The one `MIDIAccess` for the lifetime of the page.
   *
   * Requested once and kept. `statechange` only reaches an access object that is still
   * referenced; enumerating the ports and dropping it — the previous approach — is why
   * a keyboard plugged in after page load went unnoticed until a reload.
   */
  private access: MIDIAccess | null = null;
  private accessRequest: Promise<MIDIAccess | null> | null = null;
  private readonly accessState = signal<MidiAccessState>('idle');
  private readonly connectedInputsState = signal<readonly MIDIInput[]>([]);
  private readonly connectedOutputsState = signal<readonly MIDIOutput[]>([]);
  private readonly activeInputIdState = signal<string | null>(null);

  readonly midiAccessState = this.accessState.asReadonly();
  /**
   * Instruments currently plugged in.
   *
   * Connected ports minus ALSA's virtual "Midi Through" port, which is present on
   * every Linux box with `snd-seq-dummy` loaded and would otherwise report a keyboard
   * on machines that have none.
   */
  readonly connectedInputs = this.connectedInputsState.asReadonly();
  readonly connectedOutputs = this.connectedOutputsState.asReadonly();
  readonly hasConnectedInput = computed(() => this.connectedInputsState().length > 0);
  readonly activeInputName = computed<string | null>(() => {
    const inputs = this.connectedInputsState();
    if (inputs.length === 0) return null;
    const activeId = this.activeInputIdState();
    const chosen = (activeId ? inputs.find((p) => p.id === activeId) : null) ?? inputs[0];
    const label = (chosen.name || chosen.manufacturer || '').trim();
    return label || 'USB MIDI Keyboard';
  });

  // Signal pour émettre les événements MIDI
  public midiEvent = signal<MidiStateEvent | null>(null)

  /**
   * Every note-on and note-off, delivered synchronously and exactly once.
   *
   * The signal above is state — "the most recent event" — and a consumer that reacts
   * to it through `effect()` gets two things wrong for an event stream: a burst of
   * messages in one task collapses to the last one, and the effect re-runs with the
   * same event whenever any signal it read while handling it changes. Scoring read the
   * cursor and then advanced it, so every hit was scored twice. Use this for handling;
   * keep the signal for display.
   */
  private readonly midiEventStream = new Subject<MidiStateEvent>();
  readonly midiEvents$ = this.midiEventStream.asObservable();

  constructor() {
    this.isBrowser = isPlatformBrowser(this.platformId);
    this.onMidiMessage = this.onMidiMessage.bind(this);
  }

  /**
   * Midi out pressing note to connected output devices
   * @param note 
   * @param volume 
   */
  pressOutput(note: number, volume: number) {
    const velocity = volume * 127
    const data = [this.noteChannel, note, velocity]
    for (const output of this.enabledOutputDevices) {
      output[1]?.send(data)
    }
  }

  /**
   * Midi out releasing note to connected output devices
   * @param note 
   */
  releaseOutput(note: number) {
    for (const output of this.enabledOutputDevices) {
      const data = [this.noteChannel + 16, note, 127]
      output[1]?.send(data)
    }
  }


  pressDrum(note: number, volume: number) {
    const velocity = volume * 127
    const data = [this.drumChannel, note, velocity]
    for (const output of this.enabledOutputDevices) {
      output[1]?.send(data)
    }
  }

  /**
   * Midi out releasing note to connected output devices
   * @param note 
   */
  releaseDrum(note: number) {
    for (const output of this.enabledOutputDevices) {
      const data = [this.drumChannel + 16, note, 127]
      output[1]?.send(data)
    }
  }


  onMidiMessage(e: MIDIMessageEvent) {
    const msg: MidiEvent | null = parseMidiMessage(e)
    if (!msg) {
      return
    }

    const { note, velocity } = msg
    if (msg.type === 'on') {
      this.press(note, velocity)
    } else {
      this.release(note)
    }
  }


  /**
   * Midi in event (press) to Angular signal from connected input devices
   * @param note 
   * @param velocity 
   */
  press(note: number, velocity: number) {
    const time = Date.now()
    this.pressedNotes.set(note, { time, vel: velocity })
    const event: MidiStateEvent = { note, velocity, type: 'down', time };
    this.midiEventStream.next(event);
    this.midiEvent.set(event);
  }

  /**
   * Midi in event (release) to Angular signal from connected input devices
   * @param note 
   */
  release(note: number) {
    this.pressedNotes.delete(note)
    const event: MidiStateEvent = { note, type: 'up', time: Date.now() };
    this.midiEventStream.next(event);
    this.midiEvent.set(event);
  }

  // ── Discovery ──────────────────────────────────────────────────────────────

  /**
   * Request WebMIDI access once and keep watching it.
   *
   * Idempotent: every caller shares one request and one `MIDIAccess`. Resolves to
   * `null` — never rejects — when the browser has no WebMIDI, the visitor blocked it,
   * or we are rendering on the server; `midiAccessState` says which.
   */
  ensureMidiAccess(): Promise<MIDIAccess | null> {
    if (this.access) return Promise.resolve(this.access);
    if (this.accessRequest) return this.accessRequest;
    if (
      !this.isBrowser ||
      typeof navigator === 'undefined' ||
      typeof navigator.requestMIDIAccess !== 'function'
    ) {
      this.accessState.set('unsupported');
      return Promise.resolve(null);
    }
    this.accessState.set('requesting');
    this.accessRequest = this.requestAccess().finally(() => {
      this.accessRequest = null;
    });
    return this.accessRequest;
  }

  private async requestAccess(): Promise<MIDIAccess | null> {
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      this.access = access;
      access.addEventListener('statechange', this.onAccessStateChange);
      this.accessState.set('granted');
      this.syncPorts();
      return access;
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      const blocked = name === 'NotAllowedError' || name === 'SecurityError';
      this.accessState.set(blocked ? 'denied' : 'unsupported');
      console.error(
        blocked ? 'MIDI access was refused by the browser' : 'MIDI access failed',
        error,
      );
      return null;
    }
  }

  /** Legacy entry point for the desktop player; the practice surface calls `ensureMidiAccess`. */
  setupMidiDeviceListeners(): void {
    void this.ensureMidiAccess();
  }

  private readonly onAccessStateChange = (): void => {
    this.syncPorts();
  };

  /**
   * Bring our view of the ports, and which ones we listen to, in line with the browser's.
   *
   * Runs on grant and on every `statechange`, over every port rather than only the one
   * named in the event, so it is safe to call any number of times and never depends on
   * event ordering. Chromium keeps an unplugged port in the map as `disconnected`, so
   * presence in the map is not the test — `state` is.
   */
  private syncPorts(): void {
    const access = this.access;
    if (!access) return;

    const inputs = Array.from(access.inputs.values());
    const outputs = Array.from(access.outputs.values());
    const instruments = inputs.filter((port) => this.isInstrument(port));

    this.connectedInputsState.set(instruments);
    this.connectedOutputsState.set(outputs.filter((port) => this.isInstrument(port)));

    this.ensureDefaultSelections(instruments);

    const selectedInputIds = this.resolveSelectedInputIds(instruments, inputs);
    for (const input of inputs) {
      if (input.state === 'connected' && selectedInputIds.has(input.id)) {
        this.enableInputMidiDevice(input);
      } else {
        this.disableInputMidiDevice(input);
      }
    }

    for (const output of outputs) {
      if (output.state === 'connected' && this.isOutputDeviceSelected(output)) {
        this.enableOutputMidiDevice(output);
      } else {
        this.disableOutputMidiDevice(output);
      }
    }
    if (this.enabledOutputDevices.size === 0) {
      this.setOutputDeviceEnabled(null as unknown as MIDIOutput, true);
    }
  }

  private isInstrument(port: MIDIPort): boolean {
    return port.state === 'connected' && !this.isThroughPort(port.name);
  }

  /**
   * Which inputs to listen to.
   *
   * A remembered instrument wins while it is present. A remembered through port wins
   * only while no instrument is present: earlier builds persisted "Midi Through" as
   * the keyboard on any Linux load without a piano, and honouring that over a piano
   * plugged in later is exactly the silent keyboard this exists to prevent. With
   * nothing remembered, or the remembered device absent, fall back to the first real
   * instrument rather than to nothing.
   */
  private resolveSelectedInputIds(
    instruments: readonly MIDIInput[],
    all: readonly MIDIInput[],
  ): ReadonlySet<string> {
    const stored = this.getStoredDeviceSelection(this.midiInputStorageKey);
    if (stored) {
      const remembered = all.filter(
        (port) => port.state === 'connected' && stored.has(this.getDeviceKey(port)),
      );
      const rememberedInstruments = remembered.filter((port) => this.isInstrument(port));
      if (rememberedInstruments.length > 0) {
        return new Set(rememberedInstruments.map((port) => port.id));
      }
      if (remembered.length > 0 && instruments.length === 0) {
        return new Set(remembered.map((port) => port.id));
      }
    }
    const preferred = this.pickPreferredInput(instruments);
    return preferred ? new Set([preferred.id]) : new Set();
  }

  resetSessionOutputs(): void {
    // Ensure no stuck external notes remain between two score sessions.
    for (const note of this.pressedNotes.keys()) {
      this.releaseOutput(note);
      this.releaseDrum(note);
    }

    // Best-effort panic for devices that may have missed note-off events.
    for (let midiNote = 0; midiNote < 128; midiNote++) {
      this.releaseOutput(midiNote);
      this.releaseDrum(midiNote);
    }

    this.pressedNotes.clear();
    this.midiEvent.set(null);
  }

  enableInputMidiDevice(device: MIDIInput) {
    // The same port can come back as a fresh object with the same id after a
    // re-plug; a stale object in the map would never deliver another message.
    const current = this.enabledInputDevices.get(device.id);
    if (current === device) return;
    if (current) this.disableInputMidiDevice(current);

    device.open().catch((error) => {
      console.warn(`Could not open MIDI input ${device.name}:`, error);
    });
    device.addEventListener('midimessage', this.onMidiMessage)
    this.enabledInputDevices.set(device.id, device)
    this.activeInputIdState.set(device.id)
    console.log(`Enabled MIDI input device: ${device.manufacturer} ${device.name} ${device.version} `)
  }

  isInputMidiDeviceEnabled(device: MIDIInput) {
    return this.enabledInputDevices.has(device.id)
  }

  /** Whether we are listening to this port right now — what a device picker should show. */
  isInputDeviceSelected(device: MIDIInput) {
    return this.isInputMidiDeviceEnabled(device);
  }


  disableInputMidiDevice(deviceParam: MIDIInput) {

    const device = this.enabledInputDevices.get(deviceParam.id)
    if (!device) {
      return
    }
    device.removeEventListener('midimessage', this.onMidiMessage)
    device.close().catch((error) => {
      console.warn(`Could not close MIDI input ${device.name}:`, error);
    });
    this.enabledInputDevices.delete(device.id)
    if (this.activeInputIdState() === device.id) {
      const next = this.enabledInputDevices.keys().next().value ?? null;
      this.activeInputIdState.set(next);
    }
    if (this.enabledInputDevices.size === 0 && this.pressedNotes.size > 0) {
      for (const note of [...this.pressedNotes.keys()]) {
        this.release(note);
      }
    }
  }

  setInputDeviceEnabled(device: MIDIInput, enabled: boolean) {

    if (enabled) {
      this.updateStoredDeviceSelection(this.midiInputStorageKey, this.getDeviceKey(device), true, new Set([this.getDeviceKey(device)]));
      this.disableAllInputsExcept(device);
      this.enableInputMidiDevice(device);
    } else {
      this.updateStoredDeviceSelection(this.midiInputStorageKey, this.getDeviceKey(device), false, new Set());
      this.disableInputMidiDevice(device);
    }
  }

  enableOutputMidiDevice(device: MIDIOutput) {
    if (device === null) {
      return
    }
    // Same rule as inputs: a port can return as a new object under the old id.
    const current = this.enabledOutputDevices.get(device.id);
    if (current === device) return;
    if (current) this.disableOutputMidiDevice(current);

    device.open().catch((error) => {
      console.warn(`Could not open MIDI output ${device.name}:`, error);
    });
    this.enabledOutputDevices.set(device.id, device)
    console.log(`Enabled MIDI output device: ${device.manufacturer} ${device.name} ${device.version} `)
  }

  disableOutputMidiDevice(deviceParam: MIDIOutput) {
    if (deviceParam === null) {
      return
    }
    const device = this.enabledOutputDevices.get(deviceParam.id)
    if (!device) {
      return
    }
    device.close().catch((error) => {
      console.warn(`Could not close MIDI output ${device.name}:`, error);
    });
    this.enabledOutputDevices.delete(device.id)
  }

  isOutputDeviceSelected(device: MIDIOutput | null) {
    const selected = this.getStoredDeviceSelection(this.midiOutputStorageKey);
    if (device === null) {
      return true;
    }

    if (!selected) return true;
    return selected.has(this.getDeviceKey(device as MIDIOutput));
  }

  pianoMLShouldPlay() {
    const selected = this.getStoredDeviceSelection(this.midiOutputStorageKey) || new Set<string>();
    return selected.has('PIANOML');
  }


  setOutputDeviceEnabled(device: MIDIOutput, enabled: boolean) {

    if (enabled) {
      this.disableAllOutputsExcept(device);
      this.enableOutputMidiDevice(device);
      this.updateStoredDeviceSelection(this.midiOutputStorageKey, this.getDeviceKey(device), true, new Set([this.getDeviceKey(device)]));
    } else {
      this.disableOutputMidiDevice(device);
    }
  }

  private getDeviceKey(device: MIDIInput | MIDIOutput) {
    if (device === null) {
      return 'PIANOML'; // null device case
    }
    const manufacturer = (device.manufacturer ?? '').trim();
    const name = (device.name ?? '').trim();
    if (name || manufacturer) {
      return `${manufacturer}::${name}`.toLowerCase();
    }
    return device.id;
  }

  private getStoredDeviceSelection(storageKey: string): Set<string> | null {
    if (!this.isBrowser) return null;
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed);
      }
    } catch {
      return null;
    }
    return null;
  }

  private hasStoredDeviceSelection(storageKey: string) {
    if (!this.isBrowser) return false;
    return localStorage.getItem(storageKey) !== null;
  }

  private updateStoredDeviceSelection(storageKey: string, deviceKey: string, enabled: boolean, seed?: Set<string>) {

    const selected = seed ?? this.getStoredDeviceSelection(storageKey) ?? new Set<string>();

    if (enabled) {
      selected.add(deviceKey);
    } else {
      selected.delete(deviceKey);
    }
    localStorage.setItem(storageKey, JSON.stringify(Array.from(selected)));
  }

  private disableAllInputsExcept(selected: MIDIInput) {
    for (const device of this.enabledInputDevices.values()) {
      if (device.id !== selected.id) {
        this.disableInputMidiDevice(device);
      }
    }
  }

  private disableAllOutputsExcept(selected: MIDIOutput) {
    for (const device of this.enabledOutputDevices.values()) {
      if (selected == null || device.id !== selected.id) {
        this.disableOutputMidiDevice(device);
      }
    }
  }

  /**
   * Record a default the first time a real instrument shows up.
   *
   * Only a real instrument: persisting the through port as "the keyboard" is how a
   * machine that loaded the page once without a piano ended up never listening to the
   * piano it got later.
   */
  private ensureDefaultSelections(instruments: readonly MIDIInput[]): void {
    if (!this.hasStoredDeviceSelection(this.midiInputStorageKey)) {
      const preferredInput = this.pickPreferredInput(instruments);
      if (preferredInput) {
        localStorage.setItem(this.midiInputStorageKey, JSON.stringify([this.getDeviceKey(preferredInput)]));
      }
    }

    if (!this.hasStoredDeviceSelection(this.midiOutputStorageKey)) {
      localStorage.setItem(this.midiOutputStorageKey, JSON.stringify(["PIANOML"]));
    }
  }

  private pickPreferredInput(inputs: readonly MIDIInput[]): MIDIInput | null {
    return inputs.find((device) => this.isInstrument(device)) ?? null;
  }

  private isThroughPort(name?: string | null) {
    return (name ?? '').toLowerCase().includes('through') || (name ?? '').toLowerCase().includes('system');
  }


}


const NOTE_OFF = 0x8;
const NOTE_ON = 0x9;

/**
 * Note-on or note-off, or nothing.
 *
 * Only the two note commands are notes. Everything else with three bytes — the sustain
 * pedal (CC 64), pitch bend, polyphonic aftertouch — used to fall through as "off" for
 * whatever its second byte happened to be, so pressing the pedal while holding E4
 * silenced E4. A note-on with velocity 0 is a note-off: that is how Casio and many
 * others send a release, and the two must be indistinguishable downstream.
 */
function parseMidiMessage(event: MIDIMessageEvent): MidiEvent | null {
  const data = event.data
  if (data?.length !== 3) {
    return null
  }

  const command = data[0] >>> 4
  if (command !== NOTE_ON && command !== NOTE_OFF) {
    return null
  }

  const velocity = data[2]
  return {
    type: command === NOTE_ON && velocity > 0 ? 'on' : 'off',
    note: data[1],
    velocity,
    timeStamp: event.timeStamp,
  }
}

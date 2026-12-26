import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PracticeAudioService } from './practice-audio.service';
import { PracticeMidiService } from './practice-midi.service';
import { PracticeSessionService } from './practice-session.service';

/**
 * Seeing the piano.
 *
 * A Casio on a USB cable, enumerated by the OS and by ALSA, and the "MIDI keyboard"
 * option still greyed out. Nothing on the practice route ever asked the browser for
 * MIDI, and the flag behind the option meant "an attempt is running", not "a device
 * is connected". These pin the chain from `requestMIDIAccess` to a lit key against a
 * fake WebMIDI that behaves the way Chromium's ALSA backend does: ports arrive and
 * leave through `statechange`, an unplugged port stays in the map as `disconnected`,
 * and Linux always contributes a virtual "Midi Through" port that is not a keyboard.
 */

class FakePort extends EventTarget {
  state: 'connected' | 'disconnected' = 'connected';
  connection: 'open' | 'closed' | 'pending' = 'closed';
  readonly type = 'input';
  readonly version = '1.0';

  constructor(
    readonly id: string,
    readonly name: string,
    readonly manufacturer: string,
  ) {
    super();
  }

  open(): Promise<this> {
    this.connection = 'open';
    return Promise.resolve(this);
  }

  close(): Promise<this> {
    this.connection = 'closed';
    return Promise.resolve(this);
  }

  /** Deliver a raw 3-byte message the way the port would. */
  send(bytes: number[]): void {
    this.dispatchEvent(
      Object.assign(new Event('midimessage'), { data: new Uint8Array(bytes) }),
    );
  }
}

class FakeAccess extends EventTarget {
  readonly inputs = new Map<string, FakePort>();
  readonly outputs = new Map<string, never>();
  readonly sysexEnabled = false;

  plug(port: FakePort): void {
    port.state = 'connected';
    this.inputs.set(port.id, port);
    this.announce(port);
  }

  /** Chromium keeps the port in the map and flips its state; it does not remove it. */
  unplug(port: FakePort): void {
    port.state = 'disconnected';
    this.announce(port);
  }

  private announce(port: FakePort): void {
    this.dispatchEvent(Object.assign(new Event('statechange'), { port }));
  }
}

const INPUT_STORAGE_KEY = 'midiInputDevicesEnabled';
const OUTPUT_STORAGE_KEY = 'midiOutputDevicesEnabled';

const NOTE_ON_C4 = [0x90, 60, 100];
const NOTE_OFF_C4 = [0x80, 60, 0];

function casio(): FakePort {
  return new FakePort('casio-in-1', 'CASIO USB-MIDI MIDI 1', 'CASIO');
}

function throughPort(): FakePort {
  return new FakePort('through-0', 'Midi Through Port-0', '');
}

function asInput(port: FakePort): MIDIInput {
  return port as unknown as MIDIInput;
}

describe('PracticeMidiService device discovery', () => {
  let access: FakeAccess;
  let request: jasmine.Spy;

  const isPlaying = signal(false);
  const playLearnerNote = jasmine.createSpy('playLearnerNote');
  const stopLearnerNote = jasmine.createSpy('stopLearnerNote');

  beforeEach(() => {
    localStorage.removeItem(INPUT_STORAGE_KEY);
    localStorage.removeItem(OUTPUT_STORAGE_KEY);
    isPlaying.set(false);
    playLearnerNote.calls.reset();
    stopLearnerNote.calls.reset();

    access = new FakeAccess();
    if (!('requestMIDIAccess' in navigator)) {
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        value: () => Promise.reject(new Error('no WebMIDI here')),
        configurable: true,
        writable: true,
      });
    }
    request = spyOn(navigator, 'requestMIDIAccess').and.callFake(() =>
      Promise.resolve(access as unknown as MIDIAccess),
    );
    // The service announces each device it enables; that is noise here.
    spyOn(console, 'log');

    TestBed.configureTestingModule({
      providers: [
        {
          provide: PracticeSessionService,
          useValue: { isPlaying, recordNote: () => 'CORRECT' },
        },
        {
          provide: PracticeAudioService,
          useValue: {
            isReady: signal(false),
            expectedOnsetSeconds: () => null,
            currentSeconds: () => 0,
            playLearnerNote,
            stopLearnerNote,
          },
        },
      ],
    });
  });

  /** Construct the service and wait for the browser's answer. */
  async function boot(): Promise<PracticeMidiService> {
    const service = TestBed.inject(PracticeMidiService);
    await service.ready();
    return service;
  }

  it('asks the browser for MIDI as soon as the practice surface exists, without sysex', async () => {
    await boot();

    expect(request).toHaveBeenCalledOnceWith({ sysex: false });
  });

  it('sees a keyboard that was plugged in before the page loaded', async () => {
    const piano = casio();
    access.inputs.set(piano.id, piano);

    const service = await boot();

    expect(service.hasDevice()).toBeTrue();
    expect(service.inputs().map((port) => port.name)).toEqual(['CASIO USB-MIDI MIDI 1']);
    expect(service.isInputEnabled(asInput(piano))).toBeTrue();
  });

  /**
   * The regression. `hasDevice` used to be `isListening`, so the option lit up when
   * Play was pressed whether or not anything was connected, and not before.
   */
  it('reports no device while an attempt runs with nothing plugged in', async () => {
    const service = await boot();
    expect(service.hasDevice()).toBeFalse();

    service.start();

    expect(service.isListening()).toBeTrue();
    expect(service.hasDevice()).toBeFalse();
  });

  it('unlocks when the keyboard is switched on after load, without asking the browser again', async () => {
    const service = await boot();
    expect(service.hasDevice()).toBeFalse();

    access.plug(casio());

    expect(service.hasDevice()).toBeTrue();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('drops the device when it is unplugged and picks it up again when it returns', async () => {
    const piano = casio();
    access.inputs.set(piano.id, piano);
    const service = await boot();

    access.unplug(piano);
    expect(service.hasDevice()).toBeFalse();
    expect(service.isInputEnabled(asInput(piano))).toBeFalse();

    access.plug(piano);
    expect(service.hasDevice()).toBeTrue();
    expect(service.isInputEnabled(asInput(piano))).toBeTrue();
  });

  it('latches onto a hot-plugged keyboard and lights the keys it plays', async () => {
    const service = await boot();
    const piano = casio();
    access.plug(piano);

    piano.send(NOTE_ON_C4);
    TestBed.tick();
    expect(service.heldNotes()).toEqual([60]);
    expect(playLearnerNote).toHaveBeenCalledWith(60);

    piano.send(NOTE_OFF_C4);
    TestBed.tick();
    expect(service.heldNotes()).toEqual([]);
    expect(stopLearnerNote).toHaveBeenCalledWith(60);
  });

  it('stops hearing a keyboard once it is unplugged', async () => {
    const piano = casio();
    access.inputs.set(piano.id, piano);
    const service = await boot();

    access.unplug(piano);
    piano.send(NOTE_ON_C4);
    TestBed.tick();

    expect(service.heldNotes()).toEqual([]);
    expect(playLearnerNote).not.toHaveBeenCalled();
  });

  it('releases any held notes when a keyboard is unplugged mid-note', async () => {
    const piano = casio();
    access.inputs.set(piano.id, piano);
    const service = await boot();

    piano.send(NOTE_ON_C4);
    TestBed.tick();
    expect(service.heldNotes()).toEqual([60]);

    access.unplug(piano);
    TestBed.tick();

    expect(service.heldNotes()).toEqual([]);
    expect(stopLearnerNote).toHaveBeenCalledWith(60);
  });

  /**
   * `snd-seq-dummy` gives every Linux box a "Midi Through" port. Counting it as a
   * keyboard would light the option on machines with no piano — and remembering it
   * as the keyboard is how a piano plugged in later ended up ignored.
   */
  it("does not mistake ALSA's Midi Through port for a keyboard", async () => {
    const virtual = throughPort();
    access.inputs.set(virtual.id, virtual);

    const service = await boot();

    expect(service.hasDevice()).toBeFalse();
    expect(service.isInputEnabled(asInput(virtual))).toBeFalse();
    expect(localStorage.getItem(INPUT_STORAGE_KEY)).toBeNull();
  });

  it('prefers the piano that is here over a through port remembered from a piano-less day', async () => {
    // What earlier builds persisted on any Linux load without a keyboard attached.
    localStorage.setItem(INPUT_STORAGE_KEY, JSON.stringify(['::midi through port-0']));
    const virtual = throughPort();
    access.inputs.set(virtual.id, virtual);
    const service = await boot();

    const piano = casio();
    access.plug(piano);

    expect(service.hasDevice()).toBeTrue();
    expect(service.isInputEnabled(asInput(piano))).toBeTrue();
    expect(service.isInputEnabled(asInput(virtual))).toBeFalse();
  });

  it('listens to the keyboard the learner picked, and keeps that choice across a re-plug', async () => {
    const first = casio();
    const second = new FakePort('roland-in-1', 'Roland FP-30', 'Roland');
    access.inputs.set(first.id, first);
    access.inputs.set(second.id, second);
    const service = await boot();
    expect(service.isInputEnabled(asInput(first))).toBeTrue();
    expect(service.isInputEnabled(asInput(second))).toBeFalse();

    service.enableInput(asInput(second));
    expect(service.isInputEnabled(asInput(first))).toBeFalse();
    expect(service.isInputEnabled(asInput(second))).toBeTrue();

    access.unplug(second);
    access.plug(second);
    expect(service.isInputEnabled(asInput(second))).toBeTrue();
    expect(service.isInputEnabled(asInput(first))).toBeFalse();
  });

  /**
   * The spec allows a reconnected port to come back as a different object with the
   * same id, and nothing says a `disconnected` event must arrive first. Keying the
   * enabled map by id, not by object, is what keeps the old object from lingering
   * as a listener that never fires and the new one from never being opened.
   */
  it('follows a keyboard that returns as a new port object under the same id', async () => {
    const before = casio();
    access.inputs.set(before.id, before);
    const service = await boot();

    const after = casio();
    access.plug(after);

    after.send(NOTE_ON_C4);
    TestBed.tick();
    expect(service.heldNotes()).toEqual([60]);
    expect(service.isInputEnabled(asInput(after))).toBeTrue();

    // The stale object is no longer listened to.
    before.send([0x90, 62, 100]);
    TestBed.tick();
    expect(service.heldNotes()).toEqual([60]);
  });

  it('reports a blocked permission rather than pretending no device is connected', async () => {
    request.and.rejectWith(new DOMException('MIDI blocked by the user', 'NotAllowedError'));
    spyOn(console, 'error');

    const service = await boot();

    expect(service.isBlocked()).toBeTrue();
    expect(service.hasDevice()).toBeFalse();
  });

  // ── What the MIDI status pill reads ───────────────────────────────────────

  it('names the connected instrument, and forgets the name when it is unplugged', async () => {
    const piano = casio();
    access.inputs.set(piano.id, piano);
    const service = await boot();
    expect(service.deviceName()).toBe('CASIO USB-MIDI MIDI 1');

    access.unplug(piano);

    expect(service.deviceName()).toBeNull();
  });

  it('reports the access request while it is pending, then that it was granted', async () => {
    const service = TestBed.inject(PracticeMidiService);
    expect(service.accessState()).toBe('requesting');

    await service.ready();

    expect(service.accessState()).toBe('granted');
  });

  it('reports the access request while it is pending, then that it was refused', async () => {
    request.and.rejectWith(new DOMException('MIDI blocked by the user', 'NotAllowedError'));
    spyOn(console, 'error');
    const service = TestBed.inject(PracticeMidiService);
    expect(service.accessState()).toBe('requesting');

    await service.ready();

    expect(service.accessState()).toBe('denied');
  });

  it('names any key pressed outside an attempt, on a keyboard plugged in late', async () => {
    const service = await boot();
    expect(service.lastKeyName()).toBeNull();
    const piano = casio();
    access.plug(piano);

    piano.send(NOTE_ON_C4);

    expect(service.lastKeyName()).toBe('C4');
    expect(service.lastKeyStamp()).toBe(1);
  });

  it('counts each press of the same key, and no release', async () => {
    const piano = casio();
    access.inputs.set(piano.id, piano);
    const service = await boot();

    piano.send(NOTE_ON_C4);
    // Casio's release: a note-on with velocity 0.
    piano.send([0x90, 60, 0]);
    expect(service.lastKeyStamp()).toBe(1);
    expect(service.heldNotes()).toEqual([]);

    piano.send(NOTE_ON_C4);

    expect(service.lastKeyName()).toBe('C4');
    expect(service.lastKeyStamp()).toBe(2);
  });

  it('touches nothing on the server', async () => {
    TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });

    const service = await boot();

    expect(request).not.toHaveBeenCalled();
    expect(service.hasDevice()).toBeFalse();
    expect(service.isBlocked()).toBeFalse();
  });
});

/**
 * What one key does to the score.
 *
 * Live testing in Wait-for-Me: D5 pressed for step 1 scored CORRECT, the cursor moved
 * to step 2, and the same press was then scored again — WRONG, "expected D♯5" — with
 * accuracy at exactly 50%. The note-on was not sent twice. It was *dispatched* twice:
 * the routing ran inside an Angular `effect()`, `recordNote` reads the cursor and the
 * gate and then advances both, and an effect that changes a signal it has read is
 * re-run with the same last event. These specs hold a fake session that behaves the
 * same way — reads what is expected, writes it on a hit — and count the calls.
 */
describe('PracticeMidiService note routing', () => {
  let access: FakeAccess;
  let piano: FakePort;

  const isPlaying = signal(false);
  /** What the step wants; advanced on a hit, the way the real session does. */
  const expected = signal<readonly number[]>([]);
  const isReady = signal(true);

  let recordNote: jasmine.Spy;
  let playLearnerNote: jasmine.Spy;
  let stopLearnerNote: jasmine.Spy;

  const D5 = 74;
  const D_SHARP_5 = 75;
  const SUSTAIN_PEDAL = 64;

  function noteOn(midi: number, velocity = 100): void {
    piano.send([0x90, midi, velocity]);
    TestBed.tick();
  }

  function noteOff(midi: number): void {
    piano.send([0x80, midi, 64]);
    TestBed.tick();
  }

  beforeEach(() => {
    localStorage.removeItem(INPUT_STORAGE_KEY);
    localStorage.removeItem(OUTPUT_STORAGE_KEY);
    isPlaying.set(false);
    expected.set([]);
    isReady.set(true);

    recordNote = jasmine.createSpy('recordNote').and.callFake((midi: number) => {
      const wanted = expected();
      if (!wanted.includes(midi)) return 'WRONG';
      // The hit satisfied the step: the cursor moves on and wants the next pitch.
      expected.set(wanted.map((pitch) => pitch + 1));
      return 'CORRECT';
    });
    playLearnerNote = jasmine.createSpy('playLearnerNote');
    stopLearnerNote = jasmine.createSpy('stopLearnerNote');

    access = new FakeAccess();
    piano = casio();
    access.inputs.set(piano.id, piano);
    if (!('requestMIDIAccess' in navigator)) {
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        value: () => Promise.reject(new Error('no WebMIDI here')),
        configurable: true,
        writable: true,
      });
    }
    spyOn(navigator, 'requestMIDIAccess').and.callFake(() =>
      Promise.resolve(access as unknown as MIDIAccess),
    );
    spyOn(console, 'log');

    TestBed.configureTestingModule({
      providers: [
        { provide: PracticeSessionService, useValue: { isPlaying, recordNote } },
        {
          provide: PracticeAudioService,
          useValue: {
            isReady,
            expectedOnsetSeconds: () => null,
            currentSeconds: () => 1.25,
            playLearnerNote,
            stopLearnerNote,
          },
        },
      ],
    });
  });

  async function boot(): Promise<PracticeMidiService> {
    const service = TestBed.inject(PracticeMidiService);
    await service.ready();
    return service;
  }

  /** Casio's way of saying note-off: a note-on with velocity 0. */
  it('treats a velocity-0 note-on as a release: stops the sound, scores nothing', async () => {
    const service = await boot();
    isPlaying.set(true);
    expected.set([D5]);
    noteOn(D5);
    recordNote.calls.reset();

    piano.send([0x90, D5, 0]);
    TestBed.tick();

    expect(stopLearnerNote).toHaveBeenCalledOnceWith(D5);
    expect(recordNote).not.toHaveBeenCalled();
    expect(service.heldNotes()).toEqual([]);
  });

  it('treats a real note-off the same way', async () => {
    const service = await boot();
    isPlaying.set(true);
    expected.set([D5]);
    noteOn(D5);
    recordNote.calls.reset();

    noteOff(D5);

    expect(stopLearnerNote).toHaveBeenCalledOnceWith(D5);
    expect(recordNote).not.toHaveBeenCalled();
    expect(service.heldNotes()).toEqual([]);
  });

  it('scores a note-on with velocity exactly once, and sounds it', async () => {
    const service = await boot();
    isPlaying.set(true);
    expected.set([D5]);

    noteOn(D5);

    expect(playLearnerNote).toHaveBeenCalledOnceWith(D5);
    expect(recordNote).toHaveBeenCalledOnceWith(D5, 1250, null);
    expect(service.heldNotes()).toEqual([D5]);
    expect(service.lastEvent()?.verdict).toBe('CORRECT');
  });

  /**
   * The bug. Step 1 wants D5; the hit moves the cursor to D♯5. The same press must not
   * be scored again against the step it just completed.
   */
  it('does not score the same press again after it advances the cursor', async () => {
    const service = await boot();
    isPlaying.set(true);
    expected.set([D5]);

    noteOn(D5);
    noteOff(D5);

    expect(recordNote).toHaveBeenCalledOnceWith(D5, 1250, null);
    expect(expected()).toEqual([D_SHARP_5]);
    expect(service.lastEvent()).toEqual({ midi: D5, verdict: 'CORRECT', deviationMs: 0 });
  });

  /**
   * A chord arrives as consecutive messages in the same task. Every one of them is a
   * note the learner played; a dispatcher that only sees the latest value loses two.
   */
  it('scores every note of a chord that arrives in one burst', async () => {
    await boot();
    isPlaying.set(true);
    expected.set([60, 64, 67]);

    piano.send([0x90, 60, 100]);
    piano.send([0x90, 64, 100]);
    piano.send([0x90, 67, 100]);
    TestBed.tick();

    expect(recordNote.calls.allArgs().map((args) => args[0])).toEqual([60, 64, 67]);
  });

  /**
   * The attempt ends with the last key still down, and the next one starts. The stale
   * note-on must not be replayed into step 1 of the new attempt.
   */
  it('does not replay the last note-on when an attempt stops and another starts', async () => {
    await boot();
    isPlaying.set(true);
    expected.set([D5]);
    noteOn(D5);
    recordNote.calls.reset();

    isPlaying.set(false);
    TestBed.tick();
    expected.set([D5]);
    isPlaying.set(true);
    TestBed.tick();

    expect(recordNote).not.toHaveBeenCalled();
  });

  /**
   * The sustain pedal is CC 64 on the same channel. Read as a note message its data
   * byte is E4, and pressing the pedal while holding E4 silenced the note.
   */
  it('ignores messages that are not note-on or note-off', async () => {
    const service = await boot();
    isPlaying.set(true);
    expected.set([SUSTAIN_PEDAL]);
    noteOn(SUSTAIN_PEDAL);
    recordNote.calls.reset();

    piano.send([0xb0, SUSTAIN_PEDAL, 127]);
    piano.send([0xe0, 0, 64]);
    TestBed.tick();

    expect(stopLearnerNote).not.toHaveBeenCalled();
    expect(recordNote).not.toHaveBeenCalled();
    expect(service.heldNotes()).toEqual([SUSTAIN_PEDAL]);
  });
});

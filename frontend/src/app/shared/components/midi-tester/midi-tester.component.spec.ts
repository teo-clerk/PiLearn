import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MidiTesterComponent } from './midi-tester.component';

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
    this.dispatchEvent(Object.assign(new Event('statechange'), { port }));
  }

  unplug(port: FakePort): void {
    port.state = 'disconnected';
    this.dispatchEvent(Object.assign(new Event('statechange'), { port }));
  }
}

describe('MidiTesterComponent', () => {
  let access: FakeAccess;
  let requestSpy: jasmine.Spy;

  beforeEach(() => {
    localStorage.removeItem('midiInputDevicesEnabled');
    localStorage.removeItem('midiOutputDevicesEnabled');
    access = new FakeAccess();

    if (!('requestMIDIAccess' in navigator)) {
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        value: () => Promise.resolve(access),
        configurable: true,
        writable: true,
      });
    }
    requestSpy = spyOn(navigator, 'requestMIDIAccess').and.callFake(() =>
      Promise.resolve(access as unknown as MIDIAccess),
    );
    spyOn(console, 'log');
  });

  async function mount(): Promise<ComponentFixture<MidiTesterComponent>> {
    TestBed.configureTestingModule({ imports: [MidiTesterComponent] });
    const fixture = TestBed.createComponent(MidiTesterComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it('shows device name on hot-plug and lights up the played MIDI note', async () => {
    const fixture = await mount();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('No USB MIDI device');

    const piano = new FakePort('yamaha-1', 'Yamaha P-125', 'Yamaha');
    access.plug(piano);
    fixture.detectChanges();

    expect(el.textContent).toContain('Connected · Yamaha P-125');

    piano.send([0x90, 60, 100]);
    fixture.detectChanges();

    expect(fixture.componentInstance.lastNoteName()).toBe('C4');
    expect(el.querySelectorAll('.mkey--lit').length).toBeGreaterThan(0);

    access.unplug(piano);
    fixture.detectChanges();
    expect(el.textContent).toContain('No USB MIDI device');
  });

  it('shows localhost Chrome permission guidance when MIDI access is denied', async () => {
    requestSpy.and.rejectWith(new DOMException('Denied', 'NotAllowedError'));
    spyOn(console, 'error');

    const fixture = await mount();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain('MIDI permission blocked');
    expect(el.textContent).toContain('localhost');
    expect(el.textContent).toContain('MIDI devices');
  });
});

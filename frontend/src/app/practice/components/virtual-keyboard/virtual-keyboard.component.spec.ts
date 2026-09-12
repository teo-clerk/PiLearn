import { ComponentFixture, TestBed } from '@angular/core/testing';
import { VirtualKeyboardComponent, type KeyPressEvent } from './virtual-keyboard.component';

/**
 * Pointer bookkeeping on the on-screen piano.
 *
 * A glissando — dragging across the keys — used to sound every key it crossed and
 * release none of them: `pointerenter` fired `keyDown` and nothing fired `keyUp`. A
 * single drag across two octaves left two dozen keys lit yellow and two dozen notes
 * ringing, with no way to stop them short of reloading. What is asserted here is the
 * invariant that was missing: every note this component starts, it also ends.
 */
describe('VirtualKeyboardComponent pointers', () => {
  let fixture: ComponentFixture<VirtualKeyboardComponent>;
  let keyboard: VirtualKeyboardComponent;

  let down: KeyPressEvent[];
  let up: KeyPressEvent[];
  let releasedAll: number;

  /** Three adjacent white keys near the middle of the board. */
  function keyAt(midi: number) {
    const key = keyboard.layout().keys.find((candidate) => candidate.midi === midi);
    if (!key) throw new Error(`no key for midi ${midi}`);
    return key;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [VirtualKeyboardComponent] });
    fixture = TestBed.createComponent(VirtualKeyboardComponent);
    keyboard = fixture.componentInstance;

    down = [];
    up = [];
    releasedAll = 0;
    keyboard.keyDown.subscribe((e) => down.push(e));
    keyboard.keyUp.subscribe((e) => up.push(e));
    keyboard.releaseAll.subscribe(() => (releasedAll += 1));

    fixture.detectChanges();
  });

  it('sounds a key on press and releases it on release', () => {
    keyboard.onPointerDown(new Event('pointerdown'), keyAt(60));
    keyboard.onPointerUp(keyAt(60));

    expect(down.map((e) => e.midi)).toEqual([60]);
    expect(up.map((e) => e.midi)).toEqual([60]);
  });

  /** The glissando regression. */
  it('releases each key as the pointer leaves it during a drag', () => {
    keyboard.onPointerDown(new Event('pointerdown'), keyAt(60));
    keyboard.onPointerLeave(keyAt(60));
    keyboard.onPointerEnter(keyAt(62));
    keyboard.onPointerLeave(keyAt(62));
    keyboard.onPointerEnter(keyAt(64));
    keyboard.onPointerUp(keyAt(64));

    expect(down.map((e) => e.midi)).toEqual([60, 62, 64]);
    expect(up.map((e) => e.midi)).toEqual([60, 62, 64]);
  });

  /** A drag that ends over the score, or outside the window entirely. */
  it('releases every held key when the pointer is lifted anywhere', () => {
    keyboard.onPointerDown(new Event('pointerdown'), keyAt(60));
    keyboard.onPointerEnter(keyAt(62));
    keyboard.onPointerEnter(keyAt(64));
    expect(down.length).toBe(3);

    keyboard.onWindowPointerUp();

    expect(up.map((e) => e.midi).sort()).toEqual([60, 62, 64]);
    expect(releasedAll).toBe(1);
  });

  it('leaves nothing held after the pointer is lifted', () => {
    keyboard.onPointerDown(new Event('pointerdown'), keyAt(60));
    keyboard.onPointerEnter(keyAt(62));
    keyboard.onWindowPointerUp();

    up.length = 0;
    keyboard.onWindowPointerUp();

    expect(up).toEqual([]);
  });

  /** Re-entering a key mid-glissando must not stutter the note. */
  it('does not re-trigger a key that is already sounding', () => {
    keyboard.onPointerDown(new Event('pointerdown'), keyAt(60));
    keyboard.onPointerEnter(keyAt(60));

    expect(down.length).toBe(1);
  });

  it('ignores pointer movement when no button is held', () => {
    keyboard.onPointerEnter(keyAt(60));
    keyboard.onPointerLeave(keyAt(60));

    expect(down).toEqual([]);
    expect(up).toEqual([]);
  });
});

/**
 * What a key's colour means, and which meaning wins.
 *
 * The starting position sits at the bottom of the ladder: it is advice for before the
 * run, and the moment the run wants a key — or the learner presses one, or a verdict
 * lands — that must be what the learner sees.
 */
describe('VirtualKeyboardComponent key states', () => {
  let fixture: ComponentFixture<VirtualKeyboardComponent>;
  let keyboard: VirtualKeyboardComponent;

  function set(name: string, value: readonly number[]): void {
    fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [VirtualKeyboardComponent] });
    fixture = TestBed.createComponent(VirtualKeyboardComponent);
    keyboard = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('shows the keys under the starting position as home', () => {
    set('homeNotes', [60, 62]);

    expect(keyboard.stateFor(60)).toBe('home');
    expect(keyboard.stateFor(62)).toBe('home');
    expect(keyboard.stateFor(64)).toBe('idle');
  });

  it('lets the note to play now outrank the starting position', () => {
    set('homeNotes', [60]);
    set('expectedNotes', [60]);

    expect(keyboard.stateFor(60)).toBe('expected');
  });

  it('never lets the starting position outrank a press or a verdict', () => {
    set('homeNotes', [60, 62, 64]);
    set('activeMidiNotes', [60]);
    set('correctNotes', [62]);
    set('errorNotes', [64]);

    expect(keyboard.stateFor(60)).toBe('active');
    expect(keyboard.stateFor(62)).toBe('correct');
    expect(keyboard.stateFor(64)).toBe('error');
  });

  it('names the starting position to assistive technology', () => {
    set('homeNotes', [60]);
    const key = keyboard.layout().keys.find((candidate) => candidate.midi === 60);
    if (!key) throw new Error('no key for C4');

    expect(keyboard.labelFor(key)).toBe('C4, starting position');
  });

  it('paints the starting position with its own class', () => {
    set('homeNotes', [60]);

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll('rect.key--home').length).toBe(1);
  });
});

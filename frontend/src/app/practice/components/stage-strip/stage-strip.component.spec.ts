import { ComponentFixture, TestBed } from '@angular/core/testing';
import { StageStripComponent } from './stage-strip.component';

/**
 * The strip under the control bar: what this stage asks, and what is happening now.
 *
 * FLOW stages used to show their label and nothing else, because the only other line
 * was the mode hint and FLOW has none. The goal is its own line, shown whether or not
 * there is a hint.
 */
describe('StageStripComponent', () => {
  let fixture: ComponentFixture<StageStripComponent>;

  function set(name: string, value: string | boolean): void {
    fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  function text(selector: string): string | null {
    const host = fixture.nativeElement as HTMLElement;
    return host.querySelector(selector)?.textContent?.trim() ?? null;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [StageStripComponent] });
    fixture = TestBed.createComponent(StageStripComponent);
    fixture.detectChanges();
  });

  it('shows the goal on its own, with no hint to accompany it', () => {
    set('label', 'Right hand with accompaniment');
    set('goal', 'Play the right hand in time; the app plays the left.');

    expect(text('.stage-strip__goal')).toBe('Play the right hand in time; the app plays the left.');
    expect(text('.stage-strip__hint')).toBeNull();
  });

  it('shows the goal and the hint together', () => {
    set('goal', 'Play both hands together; the app waits for each note.');
    set('hint', 'Start on D5 · right hand covers D5–A5');

    expect(text('.stage-strip__goal')).toContain('waits for each note');
    expect(text('.stage-strip__hint')).toBe('Start on D5 · right hand covers D5–A5');
  });

  it('renders nothing with nothing to say', () => {
    expect(text('.stage-strip')).toBeNull();
  });
});

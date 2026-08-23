import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PracticeAudioService } from '../../services/practice-audio.service';
import { PracticeSessionService } from '../../services/practice-session.service';
import { PracticeControlBarComponent } from './practice-control-bar.component';

/**
 * The metronome volume slider.
 *
 * The click had a toggle and nothing else, and a learner who could hear it but only
 * just — the common report — had exactly two settings available to them. This asserts
 * the control exists in the bar, reads the current level, and writes back through the
 * audio service rather than holding a level of its own that nothing plays.
 */
describe('PracticeControlBarComponent metronome volume', () => {
  let fixture: ComponentFixture<PracticeControlBarComponent>;
  let audio: PracticeAudioService;

  function slider(): HTMLInputElement {
    const host = fixture.nativeElement as HTMLElement;
    const element = host.querySelector<HTMLInputElement>('input.metronome-volume');
    if (!element) throw new Error('no metronome volume slider in the control bar');
    return element;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [PracticeControlBarComponent],
      providers: [provideRouter([])],
    });

    fixture = TestBed.createComponent(PracticeControlBarComponent);
    audio = TestBed.inject(PracticeAudioService);
    fixture.detectChanges();
  });

  it('shows the current level as a percentage of full', () => {
    expect(slider().value).toBe('80');
  });

  it('sets the level the transport will use when dragged', () => {
    const input = slider();
    input.value = '35';
    input.dispatchEvent(new Event('input'));

    expect(audio.metronomeVolume()).toBe(0.35);
  });

  it('follows the level when it is changed from elsewhere', () => {
    audio.setMetronomeVolume(0.5);
    fixture.detectChanges();

    expect(slider().value).toBe('50');
  });

  /**
   * Disabled, not hidden. Removing it would reflow the row on every toggle, and a
   * learner who has just switched the click on should find the level where it was.
   */
  it('is inert while the metronome is switched off', () => {
    TestBed.inject(PracticeSessionService).setMetronome(false);
    fixture.detectChanges();

    expect(slider().disabled).toBeTrue();
  });
});

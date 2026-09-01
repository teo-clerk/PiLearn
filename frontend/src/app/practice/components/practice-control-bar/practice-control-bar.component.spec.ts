import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { Roadmap, RoadmapStage } from '../../../core/score/score-document.model';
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

/**
 * The accuracy readout.
 *
 * It used to read 100% while every tap was being declined (an average of nothing was
 * reported as perfect) and 0% forever once a single early tap landed. It now shows "—"
 * until something is scored, and bands a rhythm stage by timing quality — the pitch
 * thresholds painted a passing rhythm run "poor", since a rhythm stage's pass
 * criterion ignores pitch entirely.
 */
describe('PracticeControlBarComponent accuracy readout', () => {
  let fixture: ComponentFixture<PracticeControlBarComponent>;
  let session: PracticeSessionService;

  function readout(): HTMLElement {
    const host = fixture.nativeElement as HTMLElement;
    const element = host.querySelector<HTMLElement>('.readouts .readout[data-band]');
    if (!element) throw new Error('no accuracy readout in the control bar');
    return element;
  }

  function loadRhythm(): void {
    const stage = {
      handMode: 'BOTH', tempoBpm: 60, mode: 'RHYTHM', label: 'Tap the rhythm — any key',
      showNoteNames: false, guideOpposingHand: false, estimatedMinutes: 5,
      criterion: {
        minPitchAccuracy: 0, maxTimingRmsMs: 250, consecutiveCleanRuns: 1,
        maxErrorsPerMeasure: 99,
      },
    } as unknown as RoadmapStage;

    session.loadRoadmap({
      scoreId: 's', revision: 1, title: 'T', composer: 'C', measureCount: 2,
      targetTempoBpm: 60, globalGrade: 3, totalStages: 1, estimatedMinutes: 5,
      estimatedWeeks: 1, requiresReview: false, reviewStatus: 'NONE',
      chunks: [{
        ordinal: 0, startMeasure: 0, endMeasure: 1, measureCount: 2,
        difficulty: 3, label: 'Bars 1-2', startTempoBpm: 60, stages: [stage],
      }],
    } as Roadmap);
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [PracticeControlBarComponent],
      providers: [provideRouter([])],
    });

    fixture = TestBed.createComponent(PracticeControlBarComponent);
    session = TestBed.inject(PracticeSessionService);
    fixture.detectChanges();
  });

  it('reads "—" in a neutral band until something is scored', () => {
    loadRhythm();
    session.startAttempt(0);
    fixture.detectChanges();

    expect(readout().textContent).toContain('—');
    expect(readout().getAttribute('data-band')).toBe('idle');
  });

  it('shows a live percentage once a tap scores', () => {
    loadRhythm();
    session.startAttempt(0);
    session.recordNote(60, 1000, 1000);
    fixture.detectChanges();

    expect(readout().textContent).toContain('100%');
    expect(readout().getAttribute('data-band')).toBe('good');
  });

  it('bands a rhythm run by timing quality, with half credit for early and late', () => {
    loadRhythm();
    session.startAttempt(0);
    session.recordNote(60, 1000, 1000);
    // 400ms early: EARLY, recorded, worth half.
    session.recordNote(60, 1600, 2000);
    fixture.detectChanges();

    // (1 + 0.5) / 2 = 75% — fair on the rhythm bands, where the pitch thresholds
    // would have painted it poor.
    expect(readout().textContent).toContain('75%');
    expect(readout().getAttribute('data-band')).toBe('fair');
  });
});

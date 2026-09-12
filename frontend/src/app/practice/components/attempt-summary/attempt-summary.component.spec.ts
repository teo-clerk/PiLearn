import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { AttemptResult } from '../../services/practice-session.service';
import { AttemptSummaryComponent } from './attempt-summary.component';

/**
 * What the summary tells the learner about the run they just played.
 *
 * The modal once read "Clean run" above "Where it went wrong: Bar 1 – 1 error", with
 * ACCURACY 183%. The mastery criterion tolerates a slip or two per bar, so the pass was
 * legitimate; the words and the number were not. These pin the words to the record and
 * the number to a ceiling.
 */
describe('AttemptSummaryComponent', () => {
  let fixture: ComponentFixture<AttemptSummaryComponent>;

  function result(overrides: Partial<AttemptResult> = {}): AttemptResult {
    return {
      verdict: 'PASS', pitchAccuracy: 1, notesExpected: 6, notesCorrect: 6,
      notesWrong: 0, notesMissed: 0, timingMeanMs: 0, timingRmsMs: 0, rushBiasMs: 0,
      measureResults: [], durationMs: 1000, passesCompleted: 0,
      ...overrides,
    };
  }

  function oneWrongIn(measureIndex: number): AttemptResult['measureResults'] {
    return [{ measureIndex, expected: 1, correct: 0, wrong: 1, missed: 0, timingRmsMs: 0 }];
  }

  function render(value: AttemptResult, measureNumbers?: ReadonlyMap<number, string>): void {
    fixture.componentRef.setInput('result', value);
    if (measureNumbers) fixture.componentRef.setInput('measureNumbers', measureNumbers);
    fixture.detectChanges();
  }

  function text(selector: string): string {
    const host = fixture.nativeElement as HTMLElement;
    return host.querySelector(selector)?.textContent?.trim() ?? '';
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AttemptSummaryComponent] });
    fixture = TestBed.createComponent(AttemptSummaryComponent);
  });

  it('calls a pass with nothing wrong and nothing unplayed a clean run', () => {
    render(result());

    expect(text('.summary__title')).toBe('Clean run');
  });

  it('does not call a pass clean when a note went wrong', () => {
    render(result({ notesWrong: 1, measureResults: oneWrongIn(0) }));

    expect(text('.summary__title')).toBe('Passed, with a slip');
    expect(text('.summary__advice')).toContain('Bar 1');
  });

  it('does not call a pass clean when notes went unplayed', () => {
    render(result({ notesCorrect: 4, notesMissed: 2 }));

    expect(text('.summary__title')).toBe('Passed, with slips');
    expect(text('.summary__advice')).toContain('2 notes went unplayed');
  });

  it('never shows more than 100%', () => {
    render(result({ pitchAccuracy: 1.83, notesCorrect: 11 }));

    expect(text('.stats .stat:first-child dd')).toBe('100%');
  });

  it('names a bar by its printed number when it has one', () => {
    render(
      result({ notesWrong: 1, measureResults: oneWrongIn(11) }),
      new Map([[11, '12a']]),
    );

    expect(text('.weak li span')).toBe('Bar 12a');
  });

  it('falls back to the bar position when no printed number is known', () => {
    render(result({ notesWrong: 1, measureResults: oneWrongIn(11) }));

    expect(text('.weak li span')).toBe('Bar 12');
  });

  it('drops a tally that has no bar to blame', () => {
    render(result({ notesWrong: 1, measureResults: oneWrongIn(-1) }));

    expect((fixture.nativeElement as HTMLElement).querySelector('.weak')).toBeNull();
  });

  it('says how many passes the loop ran, and only when it ran', () => {
    render(result({ passesCompleted: 2 }));
    expect(text('.stat__note')).toBe('over 3 passes');

    render(result({ passesCompleted: 0 }));
    expect((fixture.nativeElement as HTMLElement).querySelector('.stat__note')).toBeNull();
  });
});

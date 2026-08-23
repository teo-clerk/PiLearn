import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { DemoScoreService } from '../../../core/score/demo-score.service';
import { ScoreUploadService, type UploadProgress } from '../../services/score-upload.service';
import { ImportHomeComponent } from './import-home.component';

/**
 * The handoff from the landing page.
 *
 * Dropping a PDF on the home page routed here with the file attached to the navigation
 * — and this screen never looked at it. What the visitor got was the idle dropzone
 * again, so the only way forward was to find the same file a second time. They had
 * already told us which file they wanted; asking twice is asking once too many.
 */
describe('ImportHomeComponent receiving a dropped file', () => {
  let fixture: ComponentFixture<ImportHomeComponent>;
  let upload: jasmine.Spy;

  const file = new File(['%PDF-1.4'], 'prelude.pdf', { type: 'application/pdf' });

  /** Stand in for the navigation that brought us here, carrying `state`. */
  function arrive(state: Record<string, unknown> | undefined): void {
    TestBed.configureTestingModule({
      imports: [ImportHomeComponent],
      providers: [
        {
          provide: Router,
          useValue: {
            getCurrentNavigation: () => (state ? { extras: { state } } : null),
            navigate: () => Promise.resolve(true),
          },
        },
        { provide: ScoreUploadService, useValue: { upload } },
        { provide: DemoScoreService, useValue: { catalog: () => of([]) } },
      ],
    });

    fixture = TestBed.createComponent(ImportHomeComponent);
    fixture.detectChanges();
  }

  beforeEach(() => {
    upload = jasmine.createSpy('upload').and.returnValue(
      of<UploadProgress>({
        stage: 'RECOGNISE',
        progress: 0.4,
        message: 'Reading the notation…',
        simulated: false,
      }),
    );
  });

  it('uploads the file it was handed, without asking for it again', () => {
    arrive({ droppedFile: file });

    expect(upload).toHaveBeenCalledWith(file);
  });

  it('opens straight into the progress view rather than the dropzone', () => {
    arrive({ droppedFile: file });

    const host = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance.isProcessing()).toBeTrue();
    expect(host.querySelector('.stepper')).not.toBeNull();
    expect(host.querySelector('.dropzone')).toBeNull();
  });

  it('names the file it is working on', () => {
    arrive({ droppedFile: file });

    expect(fixture.componentInstance.fileName()).toBe('prelude.pdf');
  });

  /**
   * The same validation the dropzone applies. A file that arrives by navigation has
   * been through the hero's checks, but this route is reachable with any state at all
   * and an unsupported file must not reach the upload endpoint on the strength of
   * having been announced rather than chosen.
   */
  it('rejects an unsupported file instead of uploading it', () => {
    arrive({ droppedFile: new File(['x'], 'notes.txt', { type: 'text/plain' }) });

    expect(upload).not.toHaveBeenCalled();
    expect(fixture.componentInstance.validationError()).toContain('notes.txt');
  });

  it('shows the dropzone as usual when nothing was handed over', () => {
    arrive(undefined);

    const host = fixture.nativeElement as HTMLElement;
    expect(upload).not.toHaveBeenCalled();
    expect(host.querySelector('.dropzone')).not.toBeNull();
  });

  /** Navigation state can hold anything; only a File is a file. */
  it('ignores state that is not a file', () => {
    arrive({ droppedFile: 'prelude.pdf' });

    expect(upload).not.toHaveBeenCalled();
    expect(fixture.componentInstance.isProcessing()).toBeFalse();
  });

  /**
   * The path that actually runs in the app. `withViewTransitions()` defers route
   * activation into the transition callback, so by the time this component is built the
   * navigation has finished and `getCurrentNavigation()` is null — while `history.state`
   * still holds the File. Reading only the documented source left the screen looking
   * exactly as broken as it did before the fix.
   */
  describe('when the navigation has already finished', () => {
    afterEach(() => {
      history.replaceState({}, '');
    });

    it('still finds the file in the history entry', () => {
      history.replaceState({ droppedFile: file }, '');

      arrive(undefined);

      expect(upload).toHaveBeenCalledWith(file);
    });

    /** Consumed once, or a reload re-uploads the same score. */
    it('takes the file out of the history entry as it uses it', () => {
      history.replaceState({ droppedFile: file, navigationId: 7 }, '');

      arrive(undefined);

      expect(history.state.droppedFile).toBeUndefined();
      expect(history.state.navigationId).toBe(7);
    });
  });
});

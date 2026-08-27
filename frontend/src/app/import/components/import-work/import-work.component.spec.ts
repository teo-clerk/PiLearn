import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';
import { ImportWorkComponent } from './import-work.component';

describe('ImportWorkComponent', () => {
  let component: ImportWorkComponent;
  let fixture: ComponentFixture<ImportWorkComponent>;
  let mockActivatedRoute: any;

  beforeEach(async () => {
    mockActivatedRoute = {
      params: of({ mbid: 'test-mbid-123' })
    };

    await TestBed.configureTestingModule({
      imports: [ImportWorkComponent],
      providers: [
        { provide: ActivatedRoute, useValue: mockActivatedRoute }
      ]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ImportWorkComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should set mbid from route params', () => {
    expect(component.mbid).toBe('test-mbid-123');
  });

  // The template has never rendered the mbid — it is an input to the import, not
  // something the learner is shown. What it does render is the prompt to pick a file.
  it('should prompt for a file to import', () => {
    const compiled: HTMLElement = fixture.nativeElement;
    expect(compiled.querySelector('.page-title')?.textContent).toContain('Import Music Work');
    expect(compiled.textContent).toContain('Please select a file to import');
  });
});

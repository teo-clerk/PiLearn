import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { LegalDocumentService, type LegalSlug } from '../../services/legal-document.service';
import { LegalPageComponent } from './legal-page.component';

/**
 * The three legal documents.
 *
 * They replace a notice that had been carried over from PianoML: French, addressed to a
 * different operator at a different domain, and describing the sale of piano courses
 * that PiLearn does not sell. What is asserted here is that each route renders its own
 * document — one component serving three paths is the kind of thing that quietly serves
 * the same page three times — and that the promise the privacy policy exists to make is
 * actually on the page.
 */
describe('LegalPageComponent', () => {
  let fixture: ComponentFixture<LegalPageComponent>;
  let render: jasmine.Spy;

  function show(slug: LegalSlug, markup = `<h1>${slug}</h1>`): HTMLElement {
    render.and.returnValue(of(markup));

    TestBed.configureTestingModule({
      imports: [LegalPageComponent],
      providers: [
        provideRouter([]),
        { provide: LegalDocumentService, useValue: { render } },
      ],
    });

    fixture = TestBed.createComponent(LegalPageComponent);
    fixture.componentRef.setInput('document', slug);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => {
    render = jasmine.createSpy('render');
  });

  it('renders the document the route asked for', () => {
    const host = show('privacy');

    expect(render).toHaveBeenCalledWith('privacy');
    expect(host.querySelector('.legal__doc')?.innerHTML).toContain('privacy');
  });

  it('serves a different document per route', () => {
    show('terms');

    expect(render).toHaveBeenCalledWith('terms');
    expect(render).not.toHaveBeenCalledWith('privacy');
  });

  it('titles the page for the document it is showing', () => {
    show('terms');

    expect(document.title).toBe('Terms of service — PiLearn');
  });

  it('marks the current document in the sibling links', () => {
    const host = show('legal');

    const active = host.querySelector('.legal__tab--active');
    expect(active?.textContent?.trim()).toBe('Legal notice');
    expect(active?.getAttribute('aria-current')).toBe('page');
  });
});

/**
 * The one commitment the brief named explicitly. Asserted against the shipped file
 * rather than a fixture: a promise about uploaded music that only exists in a test is
 * not a promise to anyone.
 */
describe('the shipped privacy policy', () => {
  it('states that uploaded sheet music is never published without consent', async () => {
    const response = await fetch('/assets/legal/privacy.md');
    expect(response.ok).toBeTrue();

    // Line breaks are a wrapping decision; the sentence is the commitment.
    const source = (await response.text()).replace(/\s+/g, ' ');

    expect(source).toContain(
      'Sheet music you upload remains your private property and is never published ' +
        'without your explicit consent.',
    );
  });
});

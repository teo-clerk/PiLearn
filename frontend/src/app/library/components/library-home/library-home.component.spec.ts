import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BeaconService } from 'ng-beacon';
import { LibraryHomeComponent } from './library-home.component';

describe('LibraryHomeComponent', () => {
  let component: LibraryHomeComponent;
  let fixture: ComponentFixture<LibraryHomeComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LibraryHomeComponent],
      providers: [
        // The home page is a shell around `BrowseComponent` and `QuickActionsComponent`,
        // so it needs everything they need: the browse grid loads scores over HTTP, its
        // links need a router, and its guided tour talks to ng-beacon. The route is the
        // real root route rather than a stub — `BrowseComponent` reads `snapshot.url`
        // as well as `params`, and a stub that offers one and not the other throws.
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: BeaconService,
          useValue: {
            start: () => undefined,
            finished: () => false,
            dismissed: () => false,
            currentStep: () => null,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LibraryHomeComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should display import link', () => {
    const compiled: HTMLElement = fixture.nativeElement;
    const importLink = compiled.querySelector('a[routerLink="/import/link"]');
    expect(importLink).toBeTruthy();
    // The quick-actions button reads simply "Import"; the longer copy this once asserted
    // was removed when the actions were compressed into a toolbar.
    expect(importLink?.textContent).toContain('Import');
  });

  it('should have correct routing for import link', () => {
    const compiled: HTMLElement = fixture.nativeElement;
    const importLink = compiled.querySelector('a[routerLink="/import/link"]');
    expect(importLink?.getAttribute('routerLink')).toBe('/import/link');
  });
});

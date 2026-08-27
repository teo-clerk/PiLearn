import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { provideRouter } from '@angular/router';
import { LinkComponent } from './link.component';
import { MusicbrainzService } from '../../../shared/services/musicbrainz.service';

describe('LinkComponent', () => {
  let component: LinkComponent;
  let fixture: ComponentFixture<LinkComponent>;

  beforeEach(async () => {
    const musicbrainzSpy = jasmine.createSpyObj<MusicbrainzService>('MusicbrainzService', [
      'searchWorks',
      'searchWorksByArtistAndTitle',
      'searchArtistsByName',
      'getSongsOnly',
      'sortByRelevance',
      'getComposers',
      'getLyricists',
      'getRecordings',
      'getPrimaryLanguage',
    ]);

    await TestBed.configureTestingModule({
      imports: [LinkComponent, FormsModule],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        // A real router, not a spy: the template carries a `routerLink`, and the
        // directive behind it resolves `ActivatedRoute` and subscribes to router events —
        // neither of which a bare `navigate` spy can offer.
        provideRouter([]),
        { provide: MusicbrainzService, useValue: musicbrainzSpy },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LinkComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // `artistQuery` / `titleQuery` were renamed to `artistSearchQuery` / `workTitle`
  // and this spec was never updated, so it stopped compiling — which took the whole
  // karma suite with it, since every spec is built together.
  it('should initialize with default values', () => {
    expect(component.searchQuery).toBe('');
    expect(component.artistSearchQuery).toBe('');
    expect(component.workTitle).toBe('');
    expect(component.loading).toBeFalse();
    expect(component.showSongsOnly).toBeTrue();
  });

  it('should clear search', () => {
    component.searchQuery = 'test';
    component.response = { created: '', count: 0, offset: 0, works: [] };
    component.error = 'some error';
    component.hasSearched = true;

    component.clearSearch();

    expect(component.searchQuery).toBe('');
    expect(component.response).toBeNull();
    expect(component.error).toBeNull();
    expect(component.hasSearched).toBeFalse();
  });
});

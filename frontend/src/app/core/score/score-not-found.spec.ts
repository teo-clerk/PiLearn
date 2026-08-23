import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { environment } from '../../../environments/environment';
import { ScoreDocumentService, ScoreNotFoundError } from './score-document.service';

/**
 * A score the backend no longer has.
 *
 * The library is served from the backend but held in memory for the browser session, so
 * anything deleted underneath it — a wiped development database, a score removed from
 * another tab — stays on the shelf until the page is reloaded. Opening one of those took
 * the learner to the practice surface, which asked for a document, got a 404, and stopped
 * on an error panel with no way out but the back button.
 *
 * The status has to survive the fetch for any of that to be fixable. It used to be
 * flattened into an English sentence by the time it left this service, so the only way to
 * tell "this score is gone" from "the server is broken" was to match on prose.
 */
describe('ScoreDocumentService on a score that no longer exists', () => {
  let service: ScoreDocumentService;
  let http: HttpTestingController;

  const scoreId = '11111111-2222-3333-4444-555555555555';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ScoreDocumentService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function failDocument(status: number): void {
    http
      .expectOne(`${environment.api}/api/v1/scores/${scoreId}/document`)
      .flush({}, { status, statusText: status === 404 ? 'Not Found' : 'Server Error' });
  }

  it('reports a 404 as a score that is gone, not as a sentence about one', (done) => {
    service.getDocument(scoreId).subscribe({
      error: (error: unknown) => {
        expect(error instanceof ScoreNotFoundError).toBeTrue();
        expect((error as ScoreNotFoundError).scoreId).toBe(scoreId);
        done();
      },
    });

    failDocument(404);
  });

  /** A broken server is not a missing score, and must not delete anything. */
  it('leaves a 500 as an ordinary failure', (done) => {
    service.getDocument(scoreId).subscribe({
      error: (error: unknown) => {
        expect(error instanceof ScoreNotFoundError).toBeFalse();
        expect(error instanceof Error).toBeTrue();
        done();
      },
    });

    failDocument(500);
  });

  it('still says something a person can read', (done) => {
    service.getDocument(scoreId).subscribe({
      error: (error: unknown) => {
        expect((error as Error).message).toContain('Score not found');
        done();
      },
    });

    failDocument(404);
  });

  /**
   * The cache is keyed by score id and holds the failed observable. Without eviction the
   * cleanup below would still be reading a 404 from memory after the library had moved
   * on, and a re-upload under the same id would never load.
   */
  it('does not keep serving the failure from cache', (done) => {
    service.getDocument(scoreId).subscribe({ error: () => undefined });
    failDocument(404);

    // A second call must reach the network again rather than replay the cached error.
    service.getDocument(scoreId).subscribe({ error: () => done() });
    failDocument(404);
  });
});

import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { GuestSessionService } from '../../core/session/guest-session.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { MyScoresService } from './my-scores.service';

/**
 * The learner's own scores.
 *
 * What is pinned here is mostly about honesty toward the learner: an empty library and a
 * failed request must not look the same, and a checkpoint that fails to save must not
 * interrupt practice.
 */
describe('MyScoresService', () => {
  let service: MyScoresService;
  let http: HttpTestingController;
  let session: GuestSessionService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [MyScoresService, provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(MyScoresService);
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(GuestSessionService);
    session.sessionId.set(null);
  });

  afterEach(() => http.verify());

  it('identifies an anonymous visitor by their session', () => {
    session.sessionId.set('guest_abc123def456ghi');

    service.load();

    // Without this the backend cannot tell which guest is asking, and every anonymous
    // visitor would be handed the same (or an empty) library.
    const request = http.expectOne((req) =>
      req.urlWithParams.includes('guestSessionId=guest_abc123def456ghi'),
    );
    request.flush([]);
  });

  it('asks without a session when there is nothing to identify', () => {
    service.load();

    const request = http.expectOne((req) => !req.urlWithParams.includes('guestSessionId'));
    request.flush([]);
  });

  it('reports an empty library as empty, not as an error', () => {
    service.load();
    http.expectOne(() => true).flush([]);

    // A first-time visitor genuinely has nothing. Showing an error would make the page
    // look broken rather than new.
    expect(service.isEmpty()).toBeTrue();
    expect(service.error()).toBeNull();
  });

  it('distinguishes an unreachable server from an empty library', () => {
    service.load();
    http.expectOne(() => true).error(new ProgressEvent('network'), { status: 0 });

    // These call for completely different next actions from the learner, so they must
    // never render the same.
    expect(service.error()).toContain('Could not reach the server');
    expect(service.isEmpty()).toBeFalse();
  });

  it('separates unfinished pieces from mastered ones', () => {
    service.load();
    http.expectOne(() => true).flush([
      entry({ scoreId: 'a', progress: 0.5, mastered: false }),
      entry({ scoreId: 'b', progress: 1, mastered: true }),
      entry({ scoreId: 'c', progress: 0, mastered: false }),
    ]);

    expect(service.inProgress().map((e) => e.scoreId)).toEqual(['a']);
    expect(service.mastered().map((e) => e.scoreId)).toEqual(['b']);
  });

  it('sends the guest session with a progress checkpoint', () => {
    session.sessionId.set('guest_abc123def456ghi');

    service.recordProgress('score-1', { stageIndex: 3, tempoPercent: 75 });

    const request = http.expectOne((req) =>
      req.url.endsWith('/api/v1/scores/score-1/progress'),
    );
    expect(request.request.body.guestSessionId).toBe('guest_abc123def456ghi');
    expect(request.request.body.stageIndex).toBe(3);
    request.flush(null);
  });

  it('swallows a failed checkpoint rather than interrupting practice', () => {
    service.recordProgress('score-1', { stageIndex: 3 });

    // The learner loses their place, not their work, and the next checkpoint carries
    // the same information. Throwing here would surface an error mid-piece.
    expect(() =>
      http
        .expectOne((req) => req.url.endsWith('/api/v1/scores/score-1/progress'))
        .error(new ProgressEvent('fail')),
    ).not.toThrow();
  });

  /**
   * Deleting a score.
   *
   * The list is fetched once and held for the browser session, and the document, index
   * and MusicXML are cached by score id on top of that. A delete that only reached the
   * server would leave a card pointing at nothing and a cache that still answers for it,
   * so what these pin down is that the client catches up — and, just as importantly,
   * that it does not catch up when the score is still there.
   */
  describe('deleteScore', () => {
    /** Load one score into the list so there is something to remove. */
    function loadOneScore(scoreId: string, title = 'Piece'): void {
      service.load();
      http
        .expectOne((req) => req.url.endsWith('/api/v1/scores/library'))
        .flush([entry({ scoreId, title })]);
    }

    it('asks the v1 endpoint to delete, and drops the row when it does', () => {
      loadOneScore('score-1');

      service.deleteScore('score-1').subscribe();

      const request = http.expectOne((req) => req.url.endsWith('/api/v1/scores/score-1'));
      expect(request.request.method).toBe('DELETE');
      request.flush(null, { status: 204, statusText: 'No Content' });

      expect(service.entries().length).toBe(0);
    });

    it('drops the cached document as well as the row', () => {
      const documents = TestBed.inject(ScoreDocumentService);
      const invalidate = spyOn(documents, 'invalidate');
      loadOneScore('score-1');

      service.deleteScore('score-1').subscribe();
      http
        .expectOne((req) => req.url.endsWith('/api/v1/scores/score-1'))
        .flush(null, { status: 204, statusText: 'No Content' });

      // Without this a score re-uploaded under the same id would render the engraving of
      // the one that was deleted.
      expect(invalidate).toHaveBeenCalledWith('score-1');
    });

    /**
     * Already gone is the state the learner asked for. Reporting a failure would leave
     * the card on screen and invite them to retry something that has happened.
     */
    it('treats a 404 as the score already being gone', () => {
      loadOneScore('score-1');
      let failed = false;

      service.deleteScore('score-1').subscribe({ error: () => (failed = true) });
      http
        .expectOne((req) => req.url.endsWith('/api/v1/scores/score-1'))
        .flush(null, { status: 404, statusText: 'Not Found' });

      expect(failed).toBeFalse();
      expect(service.entries().length).toBe(0);
    });

    /**
     * The one case that must not be swallowed. A 403 is what the backend answers for
     * somebody else's score — it still exists, and removing the row would tell the
     * learner it had been deleted when nothing was.
     */
    it('keeps the score when the server refuses', () => {
      loadOneScore('score-1');
      const refused: number[] = [];

      service.deleteScore('score-1').subscribe({
        error: (error: HttpErrorResponse) => refused.push(error.status),
      });
      http
        .expectOne((req) => req.url.endsWith('/api/v1/scores/score-1'))
        .flush(null, { status: 403, statusText: 'Forbidden' });

      expect(refused).toEqual([403]);
      expect(service.entries().length).toBe(1);
    });

    it('keeps the score when the server fails', () => {
      loadOneScore('score-1');
      let failed = false;

      service.deleteScore('score-1').subscribe({ error: () => (failed = true) });
      http
        .expectOne((req) => req.url.endsWith('/api/v1/scores/score-1'))
        .flush(null, { status: 500, statusText: 'Server Error' });

      expect(failed).toBeTrue();
      expect(service.entries().length).toBe(1);
    });
  });

  /**
   * The notice is what the learner reads after something has already happened — a score
   * deleted, or one that turned out to be gone. It replaces rather than queues, because
   * two stacked messages about two different scores are worse than the latest alone.
   */
  describe('notice', () => {
    it('starts with nothing to say', () => {
      expect(service.notice()).toBeNull();
    });

    it('shows the most recent message only', () => {
      service.announce('first');
      service.announce('second');

      expect(service.notice()).toBe('second');
      service.dismissNotice();
    });

    it('can be dismissed', () => {
      service.announce('something happened');
      service.dismissNotice();

      expect(service.notice()).toBeNull();
    });

    it('expires on its own', fakeAsync(() => {
      service.announce('something happened');

      tick(6_000);

      expect(service.notice()).toBeNull();
    }));
  });
});

/** A library entry with only the fields a test cares about spelled out. */
function entry(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    scoreId: 'x',
    title: 'Piece',
    composer: 'Composer',
    status: 'READY',
    difficulty: null,
    difficultyLabel: null,
    measureCount: 16,
    progress: 0,
    stagesCompleted: 0,
    totalStages: 8,
    stageIndex: 0,
    chunkOrdinal: 0,
    tempoPercent: 100,
    masteryScore: null,
    mastered: false,
    lastPracticedAt: null,
    uploadedAt: null,
    stageSummary: 'Not started',
    ...overrides,
  };
}

import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, catchError, map, of, tap, throwError } from 'rxjs';
import { SKIP_AUTH_REDIRECT } from '../../account/interceptors/auth.interceptor';
import { GuestSessionService } from '../../core/session/guest-session.service';
import { ScoreDocumentService } from '../../core/score/score-document.service';
import { environment } from '../../../environments/environment';

/**
 * How long a notice stays up.
 *
 * Long enough to read a sentence after a page change has just pulled the eye elsewhere,
 * short enough not to sit over the library. Dismissable either way.
 */
const NOTICE_MS = 6_000;

/** Ingestion state, in the same words the upload screen uses. */
export type LibraryStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'READY'
  | 'REVIEW_REQUIRED'
  | 'FAILED';

/** Mirrors `LibraryEntry` on the backend. */
export interface LibraryEntry {
  scoreId: string;
  title: string;
  composer: string;
  status: LibraryStatus;
  difficulty: number | null;
  difficultyLabel: string | null;
  measureCount: number | null;
  /** 0..1 across the whole roadmap. */
  progress: number;
  stagesCompleted: number;
  totalStages: number;
  /** Where "Resume practice" should reopen. */
  stageIndex: number;
  chunkOrdinal: number;
  tempoPercent: number;
  masteryScore: number | null;
  mastered: boolean;
  lastPracticedAt: string | null;
  uploadedAt: string | null;
  stageSummary: string;
}

/**
 * The learner's own scores.
 *
 * Guest-aware: the session id identifies an anonymous visitor's library, and without one
 * the backend correctly returns nothing. An empty library and a failed request are shown
 * differently, because "you have not uploaded anything yet" and "we could not reach the
 * server" call for completely different next actions from the learner.
 */
@Injectable({ providedIn: 'root' })
export class MyScoresService {
  private readonly http = inject(HttpClient);
  private readonly guestSession = inject(GuestSessionService);
  private readonly documents = inject(ScoreDocumentService);
  private readonly baseUrl = environment.api;

  private readonly entriesState = signal<readonly LibraryEntry[]>([]);
  private readonly loadingState = signal(false);
  private readonly errorState = signal<string | null>(null);
  private readonly loadedState = signal(false);
  private readonly noticeState = signal<string | null>(null);

  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  readonly entries = this.entriesState.asReadonly();
  readonly isLoading = this.loadingState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly loaded = this.loadedState.asReadonly();

  /**
   * A sentence to show the learner once, about something that already happened.
   *
   * Deliberately not {@link error}, which describes the state of the list itself and
   * comes with a "Try again". A notice is the outcome of an action — a score deleted, a
   * score that turned out to be gone — and there is nothing to retry.
   */
  readonly notice = this.noticeState.asReadonly();

  readonly isEmpty = computed(
    () => this.loadedState() && this.entriesState().length === 0 && !this.errorState(),
  );

  readonly inProgress = computed(() =>
    this.entriesState().filter((entry) => entry.progress > 0 && !entry.mastered),
  );

  readonly mastered = computed(() =>
    this.entriesState().filter((entry) => entry.mastered),
  );

  load(): void {
    this.loadingState.set(true);
    this.errorState.set(null);

    const sessionId = this.guestSession.sessionId();
    const url = sessionId
      ? `${this.baseUrl}/api/v1/scores/library?guestSessionId=${encodeURIComponent(sessionId)}`
      : `${this.baseUrl}/api/v1/scores/library`;

    this.http
      .get<LibraryEntry[]>(url)
      .pipe(
        tap((entries) => {
          this.entriesState.set(entries);
          this.loadedState.set(true);
        }),
        catchError((error: unknown) => {
          this.entriesState.set([]);
          this.loadedState.set(true);
          this.errorState.set(
            error instanceof HttpErrorResponse && error.status === 0
              ? 'Could not reach the server. Your scores are safe — try again in a moment.'
              : 'Your library could not be loaded.',
          );
          return of([] as LibraryEntry[]);
        }),
      )
      .subscribe({ complete: () => this.loadingState.set(false) });
  }

  /**
   * Drop a score the backend no longer has.
   *
   * This list is fetched once and then held for the browser session, so anything deleted
   * underneath it stays on the shelf: a wiped development database, a score removed in
   * another tab, an expired guest session. The learner clicks it, the practice surface
   * gets a 404, and without this the same dead entry is still there when they come back
   * — inviting the same click again.
   *
   * Local only, and deliberately so. The row is already gone on the server; this is the
   * client catching up with it, not asking for anything to be deleted.
   */
  forget(scoreId: string): void {
    this.entriesState.update((entries) =>
      entries.filter((entry) => entry.scoreId !== scoreId),
    );
    // The document, alignment index and MusicXML for this score are cached by id for the
    // browser session. Left behind, a score re-uploaded under the same id would serve the
    // old engraving, and a deleted one would keep answering from memory after the row it
    // came from was gone.
    this.documents.invalidate(scoreId);
  }

  /**
   * Delete a score for good, then drop every trace of it the client is still holding.
   *
   * A 404 is treated as success. It means the score was already gone — deleted in
   * another tab, or from a database that has since been wiped — and the learner asked
   * for exactly the state they are now in. Reporting a failure would leave the row on
   * screen and invite them to try again at something that has already happened.
   *
   * Everything else propagates. A 403 in particular must not be swallowed: it is what
   * the backend answers for a score belonging to someone else, and quietly removing the
   * row would tell the learner their score was deleted when it was not.
   */
  deleteScore(scoreId: string): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/api/v1/scores/${scoreId}`).pipe(
      catchError((error: unknown) => {
        if (error instanceof HttpErrorResponse && error.status === 404) {
          return of(void 0);
        }
        return throwError(() => error);
      }),
      tap(() => this.forget(scoreId)),
      map(() => void 0),
    );
  }

  /**
   * Say something to the learner on the library screen.
   *
   * Auto-expires, because by the time it is shown the thing it describes is already
   * done; it is confirmation, not a decision. Callers may also dismiss it, and a second
   * notice replaces the first rather than queueing — two stacked messages about two
   * different scores would be worse than the most recent one alone.
   */
  announce(message: string): void {
    this.clearNoticeTimer();
    this.noticeState.set(message);
    this.noticeTimer = setTimeout(() => {
      this.noticeState.set(null);
      this.noticeTimer = null;
    }, NOTICE_MS);
  }

  dismissNotice(): void {
    this.clearNoticeTimer();
    this.noticeState.set(null);
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  /** Save where the learner got to. Fire-and-forget: never block practice on it. */
  recordProgress(
    scoreId: string,
    checkpoint: {
      stageIndex?: number;
      chunkOrdinal?: number;
      stagesCompleted?: number;
      totalStages?: number;
      tempoPercent?: number;
      masteryScore?: number;
    },
  ): void {
    this.http
      .post<void>(
        `${this.baseUrl}/api/v1/scores/${scoreId}/progress`,
        { ...checkpoint, guestSessionId: this.guestSession.sessionId() },
        // Swallowing the error here was not enough on its own: the auth interceptor
        // runs first, and on a 403 — which is what the backend correctly answers when
        // the score belongs to another browser's guest session — it cleared the
        // session and routed to the login page, throwing the learner off the practice
        // surface between one bar and the next.
        { context: new HttpContext().set(SKIP_AUTH_REDIRECT, true) },
      )
      .pipe(
        // A checkpoint that fails to save is not worth interrupting a practice session
        // for. The learner loses their place, not their work, and the next checkpoint
        // will carry the same information.
        catchError(() => of(void 0)),
      )
      .subscribe();
  }
}

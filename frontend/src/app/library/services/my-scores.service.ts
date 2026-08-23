import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { catchError, of, tap } from 'rxjs';
import { SKIP_AUTH_REDIRECT } from '../../account/interceptors/auth.interceptor';
import { GuestSessionService } from '../../core/session/guest-session.service';
import { environment } from '../../../environments/environment';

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
  private readonly baseUrl = environment.api;

  private readonly entriesState = signal<readonly LibraryEntry[]>([]);
  private readonly loadingState = signal(false);
  private readonly errorState = signal<string | null>(null);
  private readonly loadedState = signal(false);

  readonly entries = this.entriesState.asReadonly();
  readonly isLoading = this.loadingState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly loaded = this.loadedState.asReadonly();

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
